import type { SupabaseClient } from "@supabase/supabase-js";
import { associateWisproClient } from "@/app/crm/_lib/wispro-associate";
import type { WisproSearchResult } from "@/app/crm/_lib/types";
import { WisproApiError } from "@/app/api/crm/_lib/wispro-api";
import { identifySaeClientByCedula } from "@/lib/sae/identify";
import { readSaePaymentSnapshot } from "@/lib/sae/contract";
import {
  applyCrmPaymentExtraction,
  intakeCrmReceipt,
} from "@/app/api/crm/_lib/crm-payments";
import { normalizeReceptorBank } from "@/app/crm/_lib/payments";
import { ensureConversationLabel } from "@/app/api/crm/_lib/conversation-labels";
import {
  withClosedOfficeNotice,
  type OfficeHoursSnapshot,
} from "@/app/crm/_lib/office-hours";
import {
  DolarVzlaError,
  enrichDebtWithBcv,
  formatBcvRate,
  getBcvRate,
} from "@/app/api/crm/_lib/dolarvzla-rate";
import {
  ESCALATE_HUMAN_TOOL,
  FINALIZE_MY_TICKET_TOOL,
  GET_BCV_RATE_TOOL,
  GET_CLIENT_TICKET_TOOL,
  GET_MY_TICKET_DETAIL_TOOL,
  GET_TECHNICIAN_ASSIGNED_TICKETS_TOOL,
  LINK_WISPRO_TOOL,
  LIST_MY_PENDING_TICKETS_TOOL,
  LOOKUP_WISPRO_TOOL,
  SUBMIT_PAYMENT_RECEIPT_TOOL,
  escalateHumanArgsSchema,
  finalizeMyTicketArgsSchema,
  getClientTicketArgsSchema,
  getMyTicketDetailArgsSchema,
  getTechnicianAssignedTicketsArgsSchema,
  linkWisproArgsSchema,
  listMyPendingTicketsArgsSchema,
  lookupWisproArgsSchema,
  submitPaymentReceiptArgsSchema,
} from "./ai-tools";
import {
  listOpenCasosForConversation,
} from "@/lib/crm-wispro-casos";
import { matchWisproEmployee, type MatchedWisproEmployee } from "@/lib/match-wispro-employee";
import {
  deliverMonitoredTechnicianTickets,
  deliverSupervisorTeamTickets,
  deliverTechnicianPendingTickets,
  deliverTechnicianTicketDetail,
  listAndMatchTechnicianWork,
} from "@/lib/technician-tickets";
import {
  FinalizeCasoError,
  finalizeCrmWisproCaso,
} from "@/lib/finalize-crm-caso";
import { finalizeInstallationOrder } from "@/lib/crm-installation-orders";
import { recordTechnicianEvent } from "@/lib/crm-technicians";
import {
  isUnsafeCustomerReply,
  SAFE_INTERNAL_LEAK_CUSTOMER_REPLY,
  toCustomerVisibleReply,
} from "./reply-sanitizer";
import { auditToolInvocation } from "./tool-audit";

export type AgentRunContext = {
  supabase: SupabaseClient;
  conversationId: number;
  clientId: number | null;
  customerPhone: string | null;
  whatsappId: string | null;
  waName: string | null;
  runId: string;
  triggerMessageId: number | null;
  paymentRequestedByAgentId?: number | null;
  replyMode?: "full" | "after_hours_payments" | "forced" | "skip";
  allowedToolNames?: string[] | null;
  officeHours?: OfficeHoursSnapshot | null;
  wisproEmployee: MatchedWisproEmployee | null;
  lastLookupByWisproId: Map<string, WisproSearchResult>;
  lastLookupCedula: string | null;
  linkedWisproId: string | null;
  linkedCedula: string | null;
  linkedClientName: string | null;
  linkedDebtUsd: number | null;
  escalated: boolean;
  escalateReason: string | null;
  escalateMessage: string | null;
  directReply: string | null;
  suppressReply: boolean;
  onBeforeLongRunningWork?: () => void;
};

export type ToolHandlerResult = {
  name: string;
  ok: boolean;
  response: Record<string, unknown>;
  stopAgent?: boolean;
  shouldHandoff?: boolean;
  handoffMessage?: string;
  handoffReason?: string;
  directReply?: string;
};

const forClient = (ctx: AgentRunContext, message: string) =>
  withClosedOfficeNotice(message, ctx.officeHours);

type PendingReceipt = {
  amount: string | null;
  transaction_code: string | null;
  bank: string | null;
  account_last_digits?: string | null;
  comment?: string | null;
};

const parseBolivaresAmount = (value: string | number | null | undefined) => {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  let raw = value.trim();
  if (!raw) return null;

  if (raw.includes(",") && raw.includes(".")) {
    raw = raw.replace(/\./g, "").replace(",", ".");
  } else if (raw.includes(",")) {
    raw = raw.replace(",", ".");
  }

  raw = raw.replace(/[^\d.]/g, "");
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;

  return Math.round((parsed + Number.EPSILON) * 100) / 100;
};

const convertBsToUsd = (amountBs: number, rate: number) =>
  Math.round(((amountBs / rate) + Number.EPSILON) * 100) / 100;

const normalizePhone = (value: string | null | undefined) =>
  String(value || "").replace(/\D/g, "");

const summarizeMatch = async (result: WisproSearchResult) => {
  const debtUsd = Number(result.invoicing.debt) || 0;
  const fx = await enrichDebtWithBcv(debtUsd);

  return {
    wispro_id: result.customer.id,
    name: result.customer.name,
    cedula: result.customer.national_identification_number,
    zone: result.customer.zone_name ?? null,
    city: result.customer.city ?? null,
    phone_mobile: result.customer.phone_mobile ?? null,
    account_status: result.invoicing.accountStatus,
    service_suspended: Boolean(result.invoicing.serviceSuspended),
    contract_state: result.invoicing.contractState ?? null,
    debt: debtUsd,
    has_debt: result.invoicing.hasDebt,
    debt_usd: fx.debt_usd,
    debt_usd_formatted: fx.debt_usd_formatted,
    debt_bs: fx.debt_bs,
    debt_bs_formatted: fx.debt_bs_formatted,
    bcv_rate: fx.ok ? fx.bcv_rate : null,
    bcv_rate_display: fx.ok ? fx.bcv_rate_display : null,
    bcv_usd: fx.ok ? fx.bcv_usd : null,
    bcv_eur: fx.ok ? fx.bcv_eur : null,
    bcv_as_of: fx.ok ? fx.bcv_as_of : null,
    bcv_source: fx.ok ? fx.bcv_source : null,
    bcv_error: fx.ok ? null : fx.bcv_error,
    currency_hint: fx.ok
      ? "Copia debt_bs_formatted, debt_usd_formatted y bcv_rate_display. No multipliques."
      : fx.hint,
  };
};

const resolvePhoneId = (ctx: AgentRunContext) => {
  const candidates = [ctx.customerPhone, ctx.whatsappId]
    .map((value) => normalizePhone(value))
    .filter((value) => value.length >= 8 && value.length <= 15);
  return candidates[0] || null;
};

const PAYMENT_REGISTERED_MESSAGE =
  "Registramos tu comprobante de pago. Un asesor lo validará en breve.";

const PAYMENT_ADVISOR_REVIEW_MESSAGE =
  "Recibimos tu comprobante y tu cédula. Un asesor los verificará en breve.";

const findReceiptMessage = async (ctx: AgentRunContext) => {
  if (ctx.triggerMessageId) {
    const { data } = await ctx.supabase
      .from("messages")
    .select("id, metadata, media_type, media_url")
    .eq("id", ctx.triggerMessageId)
      .maybeSingle();
    if (data) return data;
  }

  const { data: latestImage } = await ctx.supabase
    .from("messages")
    .select("id, metadata, media_type, media_url")
    .eq("conversation_id", ctx.conversationId)
    .eq("type", "in")
    .eq("media_type", "image")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  return latestImage;
};

const readPendingReceipt = (
  metadata: Record<string, unknown>,
): PendingReceipt | null => {
  const pending = metadata.pending_receipt;
  if (!pending || typeof pending !== "object") return null;
  const record = pending as Record<string, unknown>;
  const amount = record.amount ? String(record.amount).trim() : null;
  const transactionCode = record.transaction_code
    ? String(record.transaction_code).trim()
    : null;
  const bank = record.bank ? String(record.bank).trim() : null;
  const accountLastDigits = record.account_last_digits
    ? String(record.account_last_digits).replace(/\D/g, "").slice(-4)
    : null;
  if (!amount && !transactionCode && !bank) return null;
  return {
    amount,
    transaction_code: transactionCode,
    bank,
    account_last_digits: accountLastDigits || null,
    comment:
      typeof record.comment === "string" ? record.comment : null,
  };
};

const persistReceiptToCrm = async (
  ctx: AgentRunContext,
  input: {
    receiptMessage?: {
      id?: number | null;
      media_url?: string | null;
    } | null;
    clientName?: string | null;
    cedula?: string | null;
    amount?: string | number | null;
    bank?: string | null;
    transactionCode?: string | null;
    comment?: string | null;
    wisproClientId?: string | null;
    phoneId?: string | null;
    status?: "RECIBIDO" | "EN_PROCESO";
    extraMetadata?: Record<string, unknown>;
  },
) => {
  const messageId = input.receiptMessage?.id ?? ctx.triggerMessageId;
  if (!messageId) return { ok: false, payment: null, duplicate: false };

  const cedula = input.cedula || ctx.linkedCedula;
  const wisproClientId =
    input.wisproClientId === undefined
      ? ctx.linkedWisproId
      : input.wisproClientId;
  const clientName = input.clientName || ctx.linkedClientName || ctx.waName;

  if (!cedula) {
    return { ok: false, payment: null, duplicate: false };
  }

  await intakeCrmReceipt(ctx.supabase, {
    clientId: ctx.clientId,
    conversationId: ctx.conversationId,
    messageId,
    submittedByAgentId: ctx.paymentRequestedByAgentId ?? null,
    clientName,
    cedula,
    wisproClientId,
    phoneId: input.phoneId || ctx.whatsappId || ctx.customerPhone,
    receiptMediaUrl:
      typeof input.receiptMessage?.media_url === "string"
        ? input.receiptMessage.media_url
        : null,
    source: ctx.paymentRequestedByAgentId ? "advisor" : "ai",
    receiptMetadata: {
      requested_manually: Boolean(ctx.paymentRequestedByAgentId),
      requested_by_agent_id: ctx.paymentRequestedByAgentId ?? null,
      requested_from_message_id: messageId,
    },
  });

  return applyCrmPaymentExtraction(ctx.supabase, {
    clientId: ctx.clientId,
    conversationId: ctx.conversationId,
    messageId,
    submittedByAgentId: ctx.paymentRequestedByAgentId ?? null,
    wisproClientId,
    clientName,
    cedula,
    phoneId: input.phoneId || ctx.whatsappId || ctx.customerPhone,
    amount: input.amount,
    bank: input.bank,
    transactionCode: input.transactionCode,
    comment: input.comment,
    status: input.status,
    source: ctx.paymentRequestedByAgentId ? "advisor" : "ai",
    receiptMediaUrl:
      typeof input.receiptMessage?.media_url === "string"
        ? input.receiptMessage.media_url
        : null,
    receiptMetadata: input.extraMetadata,
  });
};

const markHandoff = (
  ctx: AgentRunContext,
  reason: string,
  message: string,
) => {
  ctx.escalated = true;
  ctx.escalateReason = reason;
  ctx.escalateMessage = message;
};

const applyPaymentVerificationLabel = async (ctx: AgentRunContext) => {
  const result = await ensureConversationLabel(
    ctx.supabase,
    ctx.conversationId,
    "verificar_pago",
  );
  return result;
};

const looksLikeSupportReason = (reason: string) => {
  const normalized = reason
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  return (
    normalized.includes("soporte") ||
    normalized.includes("tecnico") ||
    normalized.includes("falla") ||
    normalized.includes("lentitud") ||
    normalized.includes("intermiten") ||
    normalized.includes("sin servicio") ||
    normalized.includes("clave") ||
    normalized.includes("password") ||
    normalized.includes("wifi") ||
    normalized.includes("router") ||
    normalized.includes("luz roja")
  );
};

const resolveQuoteDebtUsd = (ctx: AgentRunContext): number | null => {
  const linked = ctx.linkedWisproId
    ? ctx.lastLookupByWisproId.get(ctx.linkedWisproId)
    : null;
  const single =
    ctx.lastLookupByWisproId.size === 1
      ? [...ctx.lastLookupByWisproId.values()][0]
      : null;
  const fromLookup = Number((linked ?? single)?.invoicing.debt);
  if (Number.isFinite(fromLookup) && fromLookup > 0) return fromLookup;
  if (ctx.linkedDebtUsd != null && Number.isFinite(ctx.linkedDebtUsd)) {
    return ctx.linkedDebtUsd;
  }
  return null;
};

const handleGetBcvRate = async (
  ctx: AgentRunContext,
): Promise<ToolHandlerResult> => {
  try {
    const rate = await getBcvRate();
    const debtUsd = resolveQuoteDebtUsd(ctx);
    const quote = debtUsd != null ? await enrichDebtWithBcv(debtUsd) : null;
    const rateDisplay = formatBcvRate(rate.rate);
    const sayExactly =
      quote?.ok && quote.debt_usd_formatted && quote.debt_bs_formatted
        ? `Tasa BCV del día: ${rateDisplay}. Saldo ${quote.debt_usd_formatted} = ${quote.debt_bs_formatted}.`
        : `Tasa BCV del día: ${rateDisplay}.`;

    return {
      name: GET_BCV_RATE_TOOL,
      ok: true,
      response: {
        ok: true,
        bcv_rate: rate.rate,
        bcv_usd: rate.usd,
        bcv_eur: rate.eur,
        bcv_as_of: rate.asOf,
        bcv_source: rate.source,
        bcv_cached: rate.cached,
        bcv_change_percentage_usd: rate.changePercentageUsd,
        bcv_rate_display: rateDisplay,
        debt_usd: quote?.ok ? quote.debt_usd : null,
        debt_usd_formatted: quote?.ok ? quote.debt_usd_formatted : null,
        debt_bs_formatted: quote?.ok ? quote.debt_bs_formatted : null,
        say_exactly: sayExactly,
        hint: "Copia say_exactly o debt_bs_formatted. No multipliques ni reformatees la tasa.",
      },
    };
  } catch (error) {
    const message =
      error instanceof DolarVzlaError
        ? error.message
        : error instanceof Error
          ? error.message
          : "No se pudo obtener la tasa BCV";

    return {
      name: GET_BCV_RATE_TOOL,
      ok: false,
      response: {
        ok: false,
        error: message,
        hint: "Di que no pudiste consultar la tasa del día. No inventes un valor.",
      },
    };
  }
};

const tryAssociateLookupMatch = async (
  ctx: AgentRunContext,
  match: WisproSearchResult,
): Promise<{
  linked: boolean;
  skippedReason: string | null;
  error: string | null;
  clientId: number | null;
  wisproId: string | null;
  name: string | null;
  zone: string | null;
  account: string | null;
}> => {
  try {
    const { data: conversation, error: conversationError } = await ctx.supabase
      .from("conversations")
      .select("id, client_id, customer_phone, status")
      .eq("id", ctx.conversationId)
      .maybeSingle();

    if (conversationError) throw conversationError;

    if (!conversation) {
      return {
        linked: false,
        skippedReason: "conversation_not_found",
        error: "Conversación no encontrada",
        clientId: null,
        wisproId: null,
        name: null,
        zone: null,
        account: null,
      };
    }

    if (conversation.status === "resuelto") {
      return {
        linked: false,
        skippedReason: "conversation_resolved",
        error: null,
        clientId: null,
        wisproId: null,
        name: null,
        zone: null,
        account: null,
      };
    }

    const client = await associateWisproClient(ctx.supabase, {
      conversationId: ctx.conversationId,
      customer: match.customer,
      invoicing: match.invoicing,
      existingClientId: conversation.client_id ?? ctx.clientId,
      conversationPhone:
        conversation.customer_phone ?? ctx.customerPhone ?? ctx.whatsappId,
      whatsappId:
        ctx.whatsappId ||
        conversation.customer_phone ||
        ctx.customerPhone,
      waName: ctx.waName,
    });

    ctx.clientId = client.id;
    ctx.linkedWisproId = client.wispro_id ?? match.customer.id;
    ctx.linkedClientName = client.name;
    ctx.linkedCedula =
      match.customer.national_identification_number || ctx.linkedCedula;

    console.log("[AI_TOOL] wispro_auto_link_ok", {
      conversationId: ctx.conversationId,
      runId: ctx.runId,
      clientId: client.id,
      wisproId: client.wispro_id ?? match.customer.id,
      humanModeAllowed: true,
    });

    return {
      linked: true,
      skippedReason: null,
      error: null,
      clientId: client.id,
      wisproId: client.wispro_id ?? match.customer.id,
      name: client.name,
      zone: client.zone,
      account: client.account,
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "No se pudo vincular Wispro";

    console.warn("[AI_TOOL] wispro_auto_link_soft_failed", {
      conversationId: ctx.conversationId,
      runId: ctx.runId,
      wisproId: match.customer.id,
      error: message,
    });

    return {
      linked: false,
      skippedReason: "associate_failed",
      error: message,
      clientId: null,
      wisproId: match.customer.id,
      name: null,
      zone: null,
      account: null,
    };
  }
};

const buildLookupHint = (input: {
  count: number;
  linked: boolean;
  serviceSuspended: boolean;
  linkError: string | null;
}) => {
  if (input.count === 0) {
    return "No se encontró abonado. Pide verificar la cédula o RIF.";
  }

  if (input.count > 1) {
    return "Varios matches. Confirma nombre/zona y llama link_wispro_client con el wispro_id elegido antes del pago.";
  }

  if (!input.linked) {
    return input.linkError
      ? `Lookup ok pero ESTE chat NO quedó vinculado (${input.linkError}). NO digas que ya identificaste la cuenta. Llama lookup_wispro_by_cedula otra vez. Si vuelve a fallar, informa el saldo y escalate_to_human porque la ficha del CRM no persistió.`
      : "Un solo match. El sistema debió vincular este chat. Si linked=false, llama lookup_wispro_by_cedula otra vez; no asumas que la ficha ya está en el CRM.";
  }

  if (input.serviceSuspended) {
    return "Cliente vinculado. Servicio suspendido (service_suspended=true). Informa saldo, incentiva el pago y di que al registrar el comprobante se activa de forma inmediata. No menciones promesas internas.";
  }

  return "Cliente vinculado automáticamente. Informa saldo con debt_usd_formatted y debt_bs_formatted. Si hay comprobante pendiente, llama submit_payment_receipt.";
};

const handleLookup = async (
  ctx: AgentRunContext,
  rawArgs: unknown,
): Promise<ToolHandlerResult> => {
  const parsed = lookupWisproArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return {
      name: LOOKUP_WISPRO_TOOL,
      ok: false,
      response: {
        ok: false,
        error: parsed.error.issues[0]?.message || "Documento inválido",
      },
    };
  }

  try {
    if (ctx.wisproEmployee) {
      return {
        name: LOOKUP_WISPRO_TOOL,
        ok: true,
        response: {
          ok: true,
          role: "tecnico_wispro",
          cedula: parsed.data.cedula,
          employee: ctx.wisproEmployee.name,
          hint: "Este WhatsApp es de un técnico. Llama list_my_pending_tickets. No vincules un abonado.",
        },
      };
    }

    const identified = await identifySaeClientByCedula({
      supabase: ctx.supabase,
      cedula: parsed.data.cedula,
      conversationId: ctx.conversationId,
      conversationPhone: ctx.customerPhone,
      whatsappId: ctx.whatsappId,
    });

    if (!identified.ok || !identified.linked) {
      return {
        name: LOOKUP_WISPRO_TOOL,
        ok: false,
        response: {
          ok: false,
          cedula: identified.cedula,
          count: 0,
          linked: false,
          error: identified.message,
          hint: "Esa cédula no está en SAE. Si ya tienes el comprobante (monto, banco y referencia), llama submit_payment_receipt con la cédula: el sistema entrega el caso a un asesor. No digas que el pago quedó registrado. Si no hay comprobante, pide verificar la cédula.",
        },
      };
    }

    ctx.clientId = identified.clientId;
    ctx.linkedCedula = identified.cedula;
    ctx.linkedClientName = identified.name;
    ctx.linkedDebtUsd = identified.debt;

    return {
      name: LOOKUP_WISPRO_TOOL,
      ok: true,
      response: {
        ok: true,
        cedula: identified.cedula,
        count: 1,
        linked: true,
        created: identified.created,
        client_id: identified.clientId,
        name: identified.name,
        account_status: identified.account,
        service_status: identified.status,
        zone: identified.zone,
        contracts: identified.contracts,
        debt: identified.debt,
        has_debt: identified.hasDebt,
        hint: identified.created
          ? "Cliente creado en el CRM y asociado a este chat. Confirma el nombre y el estado. Si hay comprobante, llama submit_payment_receipt."
          : "Cliente ya existente asociado a este chat. No crees otro. Confirma el nombre y el estado. Si hay comprobante, llama submit_payment_receipt.",
      },
    };

  } catch (error) {
    const message =
      error instanceof WisproApiError
        ? error.message
        : error instanceof Error
          ? error.message
          : "Error al consultar Wispro";

    return {
      name: LOOKUP_WISPRO_TOOL,
      ok: false,
      response: {
        ok: false,
        error: message,
        hint: "Pide reintentar la cédula o, si insiste, escalate_to_human.",
      },
    };
  }
};

const handleLink = async (
  ctx: AgentRunContext,
  rawArgs: unknown,
): Promise<ToolHandlerResult> => {
  const parsed = linkWisproArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return {
      name: LINK_WISPRO_TOOL,
      ok: false,
      response: {
        ok: false,
        error: parsed.error.issues[0]?.message || "wispro_id inválido",
      },
    };
  }

  return {
    name: LINK_WISPRO_TOOL,
    ok: false,
    response: {
      ok: false,
      error: "Wispro ya no está conectado. No vincules un abonado allí.",
    },
  };

};


const handleSubmitPaymentReceipt = async (
  ctx: AgentRunContext,
  rawArgs: unknown,
): Promise<ToolHandlerResult> => {
  const parsed = submitPaymentReceiptArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return {
      name: SUBMIT_PAYMENT_RECEIPT_TOOL,
      ok: false,
      response: {
        ok: false,
        error: parsed.error.issues[0]?.message || "Datos del comprobante inválidos",
        hint: "Pide monto, referencia y banco si no son legibles. No hagas handoff todavía.",
      },
    };
  }

  const receiptMessage = await findReceiptMessage(ctx);
  const existingMetadata =
    receiptMessage?.metadata && typeof receiptMessage.metadata === "object"
      ? ({ ...(receiptMessage.metadata as Record<string, unknown>) } as Record<
          string,
          unknown
        >)
      : {};

  const pending = readPendingReceipt(existingMetadata);
  const amount = parsed.data.amount ?? pending?.amount ?? null;
  const transactionCode =
    parsed.data.transaction_code ?? pending?.transaction_code ?? null;
  const rawBank = (parsed.data.bank || pending?.bank || "").trim() || null;
  const bank = normalizeReceptorBank(rawBank) || rawBank;
  const accountLastDigits =
    String(parsed.data.account_last_digits || pending?.account_last_digits || "")
      .replace(/\D/g, "")
      .slice(-4) || null;
  const comment = parsed.data.comment ?? pending?.comment ?? null;

  if (existingMetadata.payment_submitted === true) {
    const message = forClient(
      ctx,
      "Tu comprobante ya fue registrado. Un asesor lo verificará en breve.",
    );
    const label = await applyPaymentVerificationLabel(ctx);
    markHandoff(ctx, "payment_already_submitted", message);
    return {
      name: SUBMIT_PAYMENT_RECEIPT_TOOL,
      ok: true,
      response: {
        ok: true,
        alreadyProcessed: true,
        message_id: receiptMessage?.id ?? null,
        should_handoff: true,
        label_applied: label.applied,
        label_id: label.labelId,
        hint: message,
      },
      stopAgent: true,
      shouldHandoff: true,
      handoffMessage: message,
      handoffReason: "payment_already_submitted",
    };
  }

  const savePendingReceipt = async (nextPending: PendingReceipt) => {
    if (!receiptMessage?.id) return false;

    const { error: pendingError } = await ctx.supabase
      .from("messages")
      .update({
        metadata: {
          ...existingMetadata,
          pending_receipt: nextPending,
          pending_receipt_at: new Date().toISOString(),
        },
      })
      .eq("id", receiptMessage.id);

    if (pendingError) {
      console.warn("[AI_AGENT] pending_receipt_save_failed", {
        messageId: receiptMessage.id,
        error: pendingError.message,
      });
      return false;
    }

    existingMetadata.pending_receipt = nextPending;
    return true;
  };

  // Incomplete extraction: only stash on message metadata — never write crm_payments / POST.
  if (!amount || !transactionCode || !bank) {
    const pendingSaved = await savePendingReceipt({
      amount,
      transaction_code: transactionCode,
      bank,
      account_last_digits: accountLastDigits,
      comment,
    });
    return {
      name: SUBMIT_PAYMENT_RECEIPT_TOOL,
      ok: false,
      response: {
        ok: false,
        error: "Faltan amount, transaction_code o bank",
        hint: "Extrae los datos del comprobante o pídelos. No hagas handoff.",
        crm_payment_saved: false,
        pending_receipt_saved: pendingSaved,
      },
    };
  }

  // Stash complete extraction for a later turn (e.g. after cedula) without CRM insert yet.
  await savePendingReceipt({
    amount,
    transaction_code: transactionCode,
    bank,
    account_last_digits: accountLastDigits,
    comment,
  });

  const amountBs = parseBolivaresAmount(amount);
  if (!amountBs) {
    return {
      name: SUBMIT_PAYMENT_RECEIPT_TOOL,
      ok: false,
      response: {
        ok: false,
        error: "Monto inválido en bolívares",
        hint: "Verifica que el monto del comprobante sea legible y reintenta. No hagas handoff.",
        crm_payment_saved: false,
      },
    };
  }

  const cedula = String(
    parsed.data.cedula || ctx.linkedCedula || ctx.lastLookupCedula || "",
  ).replace(/\D/g, "");
  if (!/^[0-9]{5,20}$/.test(cedula)) {
    return {
      name: SUBMIT_PAYMENT_RECEIPT_TOOL,
      ok: false,
      response: {
        ok: false,
        error: "Falta cédula",
        hint: "Pide la cédula (solo números). No hagas handoff y no menciones Wispro.",
        needs_cedula: true,
        crm_payment_saved: false,
        pending_receipt_saved: Boolean(receiptMessage?.id),
      },
    };
  }

  const handoffReview = async (
    reason: string,
    message: string,
    extra?: Record<string, unknown>,
  ): Promise<ToolHandlerResult> => {
    const label = await applyPaymentVerificationLabel(ctx);
    markHandoff(ctx, reason, message);
    if (receiptMessage?.id) {
      const { error: reviewError } = await ctx.supabase
        .from("messages")
        .update({
          metadata: {
            ...existingMetadata,
            payment_review_reason: reason,
            payment_review_cedula: cedula,
            ...extra,
          },
        })
        .eq("id", receiptMessage.id);
      if (reviewError) {
        console.warn("[AI_PAYMENT] review_metadata_failed", {
          messageId: receiptMessage.id,
          error: reviewError.message,
        });
      }
    }
    return {
      name: SUBMIT_PAYMENT_RECEIPT_TOOL,
      ok: true,
      response: {
        ok: true,
        should_handoff: true,
        registered_in_sae: false,
        crm_payment_saved: Boolean(extra?.crm_payment_id),
        label_applied: label.applied,
        label_id: label.labelId,
        message_id: receiptMessage?.id ?? null,
        cedula,
        hint: `${message} No agregues otro mensaje ni digas que Wispro intervino.`,
      },
      stopAgent: true,
      shouldHandoff: true,
      handoffMessage: message,
      handoffReason: reason,
    };
  };

  let identified;
  try {
    identified = await identifySaeClientByCedula({
      supabase: ctx.supabase,
      cedula,
      conversationId: ctx.conversationId,
      conversationPhone: ctx.customerPhone,
      whatsappId: ctx.whatsappId,
    });
  } catch (error) {
    console.warn("[AI_PAYMENT] sae_identify_failed", {
      conversationId: ctx.conversationId,
      error: error instanceof Error ? error.message : "unknown_error",
    });
    return handoffReview(
      "payment_sae_unavailable",
      PAYMENT_ADVISOR_REVIEW_MESSAGE,
    );
  }

  if (!identified.ok || !identified.linked || !identified.clientId) {
    return handoffReview(
      "payment_sae_client_not_found",
      PAYMENT_ADVISOR_REVIEW_MESSAGE,
      { sae_identify_message: identified.message },
    );
  }

  ctx.clientId = identified.clientId;
  ctx.linkedCedula = identified.cedula || cedula;
  ctx.linkedClientName = identified.name;

  let bcvRate: number | null = null;
  let bcvAsOf: string | null = null;
  let amountUsd: number | null = null;
  try {
    const rate = await getBcvRate();
    bcvRate = rate.rate;
    bcvAsOf = rate.asOf;
    const converted = convertBsToUsd(amountBs, rate.rate);
    amountUsd = Number.isFinite(converted) && converted > 0 ? converted : null;
  } catch (error) {
    console.warn("[AI_PAYMENT] bcv_rate_unavailable", {
      error: error instanceof DolarVzlaError || error instanceof Error
        ? error.message
        : "unknown_error",
    });
  }

  const phoneId = resolvePhoneId(ctx);
  const crmAmount = String(amountUsd ?? amountBs);
  const persisted = await persistReceiptToCrm(ctx, {
    receiptMessage,
    clientName: identified.name,
    cedula,
    amount: crmAmount,
    bank,
    transactionCode,
    comment,
    wisproClientId: null,
    phoneId,
    status: "EN_PROCESO",
    extraMetadata: {
      extracted_at: new Date().toISOString(),
      extraction_incomplete: false,
      amount_bs: amountBs,
      amount_usd: amountUsd,
      bcv_rate: bcvRate,
      bcv_as_of: bcvAsOf,
      account_last_digits: accountLastDigits,
      sae_source: "ai",
    },
  });

  if (persisted.duplicate) {
    return handoffReview(
      "payment_already_submitted",
      "Tu comprobante ya fue registrado. Un asesor lo verificará en breve.",
    );
  }

  if (!persisted.ok || !persisted.payment) {
    return handoffReview(
      "payment_crm_save_failed",
      PAYMENT_ADVISOR_REVIEW_MESSAGE,
    );
  }

  const saeSnapshot = readSaePaymentSnapshot(persisted.payment.receipt_metadata);
  // El bot solo registra en CRM; la conciliación SAE la hace el asesor desde la tabla.
  const clientMessage = PAYMENT_REGISTERED_MESSAGE;

  if (receiptMessage?.id) {
    existingMetadata.payment_submitted = true;
    existingMetadata.crm_payment_id = persisted.payment.id;
    existingMetadata.pending_receipt = null;
  }

  return handoffReview(
    "payment_registered_crm",
    clientMessage,
    {
      payment_submitted: true,
      payment_submitted_at: new Date().toISOString(),
      payment_submitted_run_id: ctx.runId,
      payment_amount_bs: amountBs,
      payment_amount_usd: amountUsd,
      crm_payment_id: persisted.payment.id,
      sae_stage: saeSnapshot.stage,
      sae_registered: false,
      pending_receipt: null,
    },
  );
};

const handleEscalate = async (
  ctx: AgentRunContext,
  rawArgs: unknown,
): Promise<ToolHandlerResult> => {
  const parsed = escalateHumanArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return {
      name: ESCALATE_HUMAN_TOOL,
      ok: false,
      response: {
        ok: false,
        error: parsed.error.issues[0]?.message || "Argumentos inválidos",
      },
    };
  }

  const candidateMessage =
    parsed.data.message?.trim() ||
    "Un asesor de nuestro equipo continuará contigo en breve.";
  const visible = toCustomerVisibleReply(candidateMessage);
  const message =
    visible.reason === "payment_receipt_ack"
      ? visible.message
      : forClient(
          ctx,
          visible.replaced
            ? visible.message
            : isUnsafeCustomerReply(candidateMessage)
              ? SAFE_INTERNAL_LEAK_CUSTOMER_REPLY
              : candidateMessage,
        );

  const isSupport =
    parsed.data.category === "support" ||
    looksLikeSupportReason(parsed.data.reason);

  let labelApplied = false;
  let labelId: number | null = null;
  if (isSupport) {
    const label = await ensureConversationLabel(
      ctx.supabase,
      ctx.conversationId,
      "soporte",
    );
    labelApplied = label.applied;
    labelId = label.labelId;
  }

  const handoffReason = isSupport
    ? `support:${parsed.data.reason}`
    : parsed.data.reason;

  markHandoff(ctx, handoffReason, message);

  return {
    name: ESCALATE_HUMAN_TOOL,
    ok: true,
    response: {
      ok: true,
      escalated: true,
      reason: parsed.data.reason,
      category: isSupport ? "support" : "general",
      label_applied: labelApplied,
      label_id: labelId,
      message_queued: message,
    },
    stopAgent: true,
    shouldHandoff: true,
    handoffMessage: message,
    handoffReason,
  };
};

const handleListMyPendingTickets = async (
  ctx: AgentRunContext,
  rawArgs: unknown,
): Promise<ToolHandlerResult> => {
  const parsed = listMyPendingTicketsArgsSchema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return {
      name: LIST_MY_PENDING_TICKETS_TOOL,
      ok: false,
      response: { ok: false, error: parsed.error.issues[0]?.message || "args inválidos" },
    };
  }

  const employee =
    ctx.wisproEmployee ||
    (await matchWisproEmployee(ctx.supabase, {
      phone: ctx.customerPhone,
      document: parsed.data.cedula || ctx.lastLookupCedula,
    }));
  if (!employee) {
    return {
      name: LIST_MY_PENDING_TICKETS_TOOL,
      ok: true,
      directReply:
        "No pude identificarte como técnico. Enviá tu cédula (solo números) o pedí que carguen tu WhatsApp o documento en la ficha de empleado.",
      stopAgent: true,
      response: {
        ok: true,
        identified: false,
        count: 0,
      },
    };
  }

  const to = ctx.customerPhone || ctx.whatsappId;
  if (!to) {
    return {
      name: LIST_MY_PENDING_TICKETS_TOOL,
      ok: false,
      response: { ok: false, error: "No hay teléfono de WhatsApp para enviar el reporte." },
    };
  }

  ctx.onBeforeLongRunningWork?.();
  const delivery = await deliverTechnicianPendingTickets({
    supabase: ctx.supabase,
    conversationId: ctx.conversationId,
    to,
    employee,
    inboundText: parsed.data.cedula ? `cedula ${parsed.data.cedula}` : "pendientes",
    storedOffset: parsed.data.offset || 0,
    scope: parsed.data.scope,
    temporal: parsed.data.temporal,
    queueKind: parsed.data.queue,
  });

  if (delivery.ok && !delivery.message.trim()) {
    ctx.suppressReply = true;
  }

  return {
    name: LIST_MY_PENDING_TICKETS_TOOL,
    ok: delivery.ok,
    stopAgent: true,
    directReply: delivery.message.trim() || undefined,
    response: {
      ok: delivery.ok,
      identified: delivery.identified,
      employee: employee.name,
      count: delivery.count,
      delivered: delivery.delivered,
      remaining: delivery.remaining,
      hint: delivery.ok
        ? "El listado ya se envió por WhatsApp. No escribas nada más al técnico."
        : undefined,
    },
  };
};

const resolveTechnicianEmployee = async (
  ctx: AgentRunContext,
  cedula?: string | null,
) =>
  ctx.wisproEmployee ||
  (await matchWisproEmployee(ctx.supabase, {
    phone: ctx.customerPhone,
    document: cedula || ctx.lastLookupCedula,
  }));

const handleGetMyTicketDetail = async (
  ctx: AgentRunContext,
  rawArgs: unknown,
): Promise<ToolHandlerResult> => {
  const parsed = getMyTicketDetailArgsSchema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return {
      name: GET_MY_TICKET_DETAIL_TOOL,
      ok: false,
      response: { ok: false, error: parsed.error.issues[0]?.message || "args inválidos" },
    };
  }

  const employee = await resolveTechnicianEmployee(ctx, parsed.data.cedula);
  if (!employee) {
    return {
      name: GET_MY_TICKET_DETAIL_TOOL,
      ok: true,
      directReply:
        "No pude identificarte como técnico. Enviá tu cédula (solo números) o pedí que carguen tu WhatsApp o documento en la ficha de empleado.",
      stopAgent: true,
      response: {
        ok: true,
        identified: false,
        count: 0,
      },
    };
  }

  const to = ctx.customerPhone || ctx.whatsappId;
  if (!to) {
    return {
      name: GET_MY_TICKET_DETAIL_TOOL,
      ok: false,
      response: { ok: false, error: "No hay teléfono de WhatsApp para enviar la ficha." },
    };
  }

  ctx.onBeforeLongRunningWork?.();
  const delivery = await deliverTechnicianTicketDetail({
    supabase: ctx.supabase,
    conversationId: ctx.conversationId,
    to,
    employee,
    inboundText: parsed.data.client_name
      ? parsed.data.client_name
      : parsed.data.public_id != null
        ? `#${parsed.data.public_id}`
        : parsed.data.list_index != null
          ? String(parsed.data.list_index)
          : "detalle",
    publicId: parsed.data.public_id,
    clientName: parsed.data.client_name,
    listIndex: parsed.data.list_index,
  });

  if (delivery.ok && !delivery.message.trim()) {
    ctx.suppressReply = true;
  }

  return {
    name: GET_MY_TICKET_DETAIL_TOOL,
    ok: delivery.ok,
    stopAgent: true,
    directReply: delivery.message.trim() || undefined,
    response: {
      ok: delivery.ok,
      identified: delivery.identified,
      employee: employee.name,
      count: delivery.count,
      delivered: delivery.delivered,
      remaining: delivery.remaining,
      hint: delivery.ok
        ? delivery.delivered > 0
          ? "La ficha ya se envió por WhatsApp. No escribas nada más al técnico."
          : delivery.message
        : undefined,
    },
  };
};

const handleGetClientTicket = async (
  ctx: AgentRunContext,
  rawArgs: unknown,
): Promise<ToolHandlerResult> => {
  const parsed = getClientTicketArgsSchema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return {
      name: GET_CLIENT_TICKET_TOOL,
      ok: false,
      response: { ok: false, error: parsed.error.issues[0]?.message || "args inválidos" },
    };
  }

  if (ctx.wisproEmployee) {
    return {
      name: GET_CLIENT_TICKET_TOOL,
      ok: false,
      response: {
        ok: false,
        error: "Este WhatsApp es de un técnico. Usa list_my_pending_tickets o get_my_ticket_detail.",
      },
    };
  }

  try {
    const casos = await listOpenCasosForConversation(ctx.supabase, {
      conversationId: ctx.conversationId,
      crmClientId: ctx.clientId,
      wisproClientId: ctx.linkedWisproId,
    });
    const ticket = casos[0] || null;

    return {
      name: GET_CLIENT_TICKET_TOOL,
      ok: true,
      response: {
        ok: true,
        found: Boolean(ticket),
        count: casos.length,
        ticket: ticket
          ? {
              public_id: ticket.wisproPublicId,
              title: ticket.title,
              status: ticket.status,
              window_start: ticket.windowStart,
              window_end: ticket.windowEnd,
              technician_assigned: Boolean(ticket.employeeId),
            }
          : null,
        hint: ticket
          ? "Informa el número de ticket y el estado. No envíes Maps ni la foto."
          : "No hay ticket abierto en este chat. No inventes un número.",
      },
    };
  } catch (error) {
    return {
      name: GET_CLIENT_TICKET_TOOL,
      ok: false,
      response: {
        ok: false,
        error:
          error instanceof Error
            ? error.message
            : "No se pudo leer el ticket del cliente",
      },
    };
  }
};

const handleFinalizeMyTicket = async (
  ctx: AgentRunContext,
  rawArgs: unknown,
): Promise<ToolHandlerResult> => {
  const parsed = finalizeMyTicketArgsSchema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return {
      name: FINALIZE_MY_TICKET_TOOL,
      ok: false,
      response: {
        ok: false,
        error: parsed.error.issues[0]?.message || "args inválidos",
      },
    };
  }

  const employee =
    ctx.wisproEmployee ||
    (await matchWisproEmployee(ctx.supabase, {
      phone: ctx.customerPhone,
    }));
  if (!employee) {
    return {
      name: FINALIZE_MY_TICKET_TOOL,
      ok: false,
      response: {
        ok: false,
        error: "Este WhatsApp no está identificado como técnico.",
        hint: "Pide que escriba desde su número registrado o envíe su cédula.",
      },
    };
  }

  try {
    const { pending, matches } = await listAndMatchTechnicianWork(
      ctx.supabase,
      employee.id,
      {
        publicId: parsed.data.public_id,
        clientName: parsed.data.client_name,
      },
    );

    if (!pending.length) {
      return {
        name: FINALIZE_MY_TICKET_TOOL,
        ok: true,
        response: {
          ok: true,
          closed: false,
          count: 0,
          hint: "No tiene tickets ni instalaciones pendientes. No inventes un cierre.",
        },
      };
    }

    if (matches.length !== 1) {
      return {
        name: FINALIZE_MY_TICKET_TOOL,
        ok: true,
        response: {
          ok: true,
          closed: false,
          count: pending.length,
          matches: matches.map((caso) => ({
            public_id: caso.wisproPublicId,
            client_name: caso.clientName,
            cause: caso.cause || caso.title,
            source: caso.source || "ticket",
          })),
          candidates: pending.slice(0, 8).map((caso) => ({
            public_id: caso.wisproPublicId,
            client_name: caso.clientName,
            cause: caso.cause || caso.title,
            source: caso.source || "ticket",
          })),
          hint:
            matches.length === 0
              ? pending.length === 1
                ? "No hubo match de nombre/número, pero solo tiene 1 pendiente. Si la intención es cerrar, vuelve a llamar sin filtro o con ese public_id. No ofrezcas el listado."
                : "No hay match. Pregunta el nombre o el # en una frase. No reenvíes el listado ni fotos."
              : "Hay varios trabajos. Pregunta cuál nombre o public_id, en una frase. No reenvíes el listado. Vuelve a llamar la tool.",
        },
      };
    }

    const target = matches[0];
    const isInstallation = target.source === "installation";
    const ticketLabel =
      target.wisproPublicId != null
        ? `#${target.wisproPublicId}`
        : isInstallation
          ? "la instalación"
          : "el ticket";

    const observation = parsed.data.observation?.trim();
    const solution = parsed.data.solution?.trim() || null;
    const clientStatus = parsed.data.client_status?.trim() || null;

    if (!observation) {
      return {
        name: FINALIZE_MY_TICKET_TOOL,
        ok: true,
        stopAgent: true,
        directReply: `Para cerrar ${ticketLabel} (${target.clientName || "Cliente"}), indícame brevemente la observación o trabajo realizado.`,
        response: {
          ok: false,
          closed: false,
          public_id: target.wisproPublicId,
          client_name: target.clientName,
          source: target.source || "ticket",
          needs_resolution_details: true,
          hint: "Falta la observación de cierre. Pídesela al técnico en una sola frase breve antes de cerrar.",
        },
      };
    }

    if (isInstallation) {
      if (!target.sourceId) {
        return {
          name: FINALIZE_MY_TICKET_TOOL,
          ok: false,
          response: {
            ok: false,
            error: "No se pudo identificar la orden de instalación a cerrar.",
          },
        };
      }

      await finalizeInstallationOrder(ctx.supabase, {
        id: target.sourceId,
        resolutionObservation: observation,
        resolutionSolution: solution,
      });
      await recordTechnicianEvent(ctx.supabase, {
        conversationId: ctx.conversationId,
        event: "installation_finalized",
        method: "ai_tool",
        metadata: {
          public_id: target.wisproPublicId,
          installation_id: target.sourceId,
          observation,
          solution,
        },
      });

      return {
        name: FINALIZE_MY_TICKET_TOOL,
        ok: true,
        stopAgent: true,
        directReply: `Listo. Cerré la instalación ${ticketLabel} (${target.clientName || "Contacto"}) con la observación registrada.`,
        response: {
          ok: true,
          closed: true,
          public_id: target.wisproPublicId,
          client_name: target.clientName,
          source: "installation",
          observation,
          solution,
          hint: "Confirma el cierre en un mensaje corto. No menciones tools ni sistemas internos.",
        },
      };
    }

    if (!target.sourceId) {
      return {
        name: FINALIZE_MY_TICKET_TOOL,
        ok: false,
        response: {
          ok: false,
          error: "No se pudo identificar el ticket a cerrar.",
        },
      };
    }

    const result = await finalizeCrmWisproCaso(ctx.supabase, {
      issueId: target.sourceId,
      employeeId: employee.id,
      resolutionObservation: observation,
      resolutionSolution: solution,
      clientStatus,
    });
    await recordTechnicianEvent(ctx.supabase, {
      conversationId: ctx.conversationId,
      event: "ticket_finalized",
      method: "ai_tool",
      metadata: {
        public_id: target.wisproPublicId,
        issue_id: target.sourceId,
        observation,
        solution,
        client_status: clientStatus,
      },
    });

    if (result.order?.ok === false) {
      console.warn("[AI_TOOL] ticket_order_close_skipped", {
        public_id: target.wisproPublicId,
        issue_id: target.sourceId,
      });
    }

    return {
      name: FINALIZE_MY_TICKET_TOOL,
      ok: true,
      stopAgent: true,
      directReply: `Listo. Cerré ${ticketLabel} (${target.clientName || "Cliente"}) con la observación registrada.`,
      response: {
        ok: true,
        closed: true,
        public_id: target.wisproPublicId,
        client_name: target.clientName,
        source: "ticket",
        wispro_state: result.issue?.state || "closed",
        order_closed: result.order?.ok ?? null,
        observation,
        solution,
        client_status: clientStatus,
        hint: "Confirma el cierre en un mensaje corto. No menciones tools ni sistemas internos.",
      },
    };
  } catch (error) {
    if (error instanceof FinalizeCasoError) {
      return {
        name: FINALIZE_MY_TICKET_TOOL,
        ok: false,
        response: {
          ok: false,
          error: error.message,
          code: error.code,
        },
      };
    }
    return {
      name: FINALIZE_MY_TICKET_TOOL,
      ok: false,
      response: {
        ok: false,
        error:
          error instanceof Error
            ? error.message
            : "No se pudo finalizar el trabajo",
      },
    };
  }
};

const handleGetTechnicianAssignedTickets = async (
  ctx: AgentRunContext,
  rawArgs: unknown,
): Promise<ToolHandlerResult> => {
  const parsed = getTechnicianAssignedTicketsArgsSchema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return {
      name: GET_TECHNICIAN_ASSIGNED_TICKETS_TOOL,
      ok: false,
      response: {
        ok: false,
        error: parsed.error.issues[0]?.message || "args inválidos",
      },
    };
  }

  const employee = ctx.wisproEmployee;
  if (!employee?.isSupervisor) {
    return {
      name: GET_TECHNICIAN_ASSIGNED_TICKETS_TOOL,
      ok: false,
      response: {
        ok: false,
        error: "Solo un supervisor identificado puede consultar colas de otros técnicos.",
      },
    };
  }

  const to = ctx.customerPhone || ctx.whatsappId;
  if (!to) {
    return {
      name: GET_TECHNICIAN_ASSIGNED_TICKETS_TOOL,
      ok: false,
      response: { ok: false, error: "No hay teléfono de WhatsApp para responder." },
    };
  }

  ctx.onBeforeLongRunningWork?.();
  const techNameLower = parsed.data.technician_name.trim().toLowerCase();
  const isTeamQuery =
    techNameLower === "todos" ||
    techNameLower === "equipo" ||
    techNameLower === "general" ||
    techNameLower === "todos los técnicos" ||
    techNameLower === "todos los tecnicos";

  if (isTeamQuery) {
    const delivery = await deliverSupervisorTeamTickets({
      supabase: ctx.supabase,
      conversationId: ctx.conversationId,
      to,
      supervisor: employee,
      inboundText: parsed.data.technician_name,
      scope: parsed.data.scope,
      temporal: parsed.data.temporal,
    });

    if (delivery.ok && !delivery.message.trim()) {
      ctx.suppressReply = true;
    }

    return {
      name: GET_TECHNICIAN_ASSIGNED_TICKETS_TOOL,
      ok: delivery.ok,
      stopAgent: true,
      directReply: delivery.message.trim() || undefined,
      response: {
        ok: delivery.ok,
        identified: true,
        status: "resolved",
        count: delivery.count,
        delivered: delivery.delivered,
      },
    };
  }

  const deliver = parsed.data.mode !== "summary";
  const delivery = await deliverMonitoredTechnicianTickets({
    supabase: ctx.supabase,
    conversationId: ctx.conversationId,
    to,
    supervisor: employee,
    technicianName: parsed.data.technician_name,
    deliver,
    scope: parsed.data.scope,
    temporal: parsed.data.temporal,
  });

  if (delivery.ok && deliver && !delivery.message.trim()) {
    ctx.suppressReply = true;
  }

  return {
    name: GET_TECHNICIAN_ASSIGNED_TICKETS_TOOL,
    ok: delivery.ok,
    stopAgent: true,
    directReply: delivery.message.trim() || undefined,
    response: {
      ok: delivery.ok,
      identified: delivery.identified,
      status: delivery.matchStatus,
      matchedBy: delivery.matchedBy,
      score: delivery.score,
      technician: delivery.technicianName,
      technician_id: delivery.technicianId,
      count: delivery.count,
      delivered: delivery.delivered,
      candidates: delivery.candidates,
      suggestions: delivery.suggestions,
      tickets: delivery.tickets,
      hint: delivery.ok
        ? delivery.delivered > 0
          ? "El listado ya se envió por WhatsApp. No escribas nada más."
          : delivery.matchStatus === "ambiguous"
            ? "Hay varios técnicos. Pregunta cuál; no inventes el nombre."
            : delivery.matchStatus === "not_found"
              ? "No hay match único. Ofrece suggestions si existen; no inventes nombres."
              : delivery.tickets.length
                ? "Resume el conteo o el listado en un mensaje corto. No inventes tickets."
                : delivery.message
        : undefined,
    },
  };
};

export const executeAgentTool = async (
  ctx: AgentRunContext,
  toolName: string,
  rawArgs: unknown,
): Promise<ToolHandlerResult> => {
  const started = Date.now();

  if (
    ctx.allowedToolNames &&
    ctx.allowedToolNames.length > 0 &&
    !ctx.allowedToolNames.includes(toolName)
  ) {
    const blocked: ToolHandlerResult = {
      name: toolName,
      ok: false,
      response: {
        ok: false,
        error: `Tool no permitida en modo ${ctx.replyMode || "restricted"}: ${toolName}`,
        hint:
          ctx.replyMode === "after_hours_payments"
            ? "Fuera de oficina solo puedes gestionar pagos/comprobantes. Informa el horario inyectado y que un asesor atenderá el resto al abrir. No digas “en breve”."
            : "Tool no disponible en este modo.",
      },
    };

    await auditToolInvocation(ctx.supabase, {
      conversationId: ctx.conversationId,
      runId: ctx.runId,
      toolName,
      args: rawArgs,
      result: blocked.response,
      ok: false,
      durationMs: Date.now() - started,
      error: String(blocked.response.error),
    });

    return blocked;
  }

  let result: ToolHandlerResult;

  switch (toolName) {
    case LOOKUP_WISPRO_TOOL:
      result = await handleLookup(ctx, rawArgs);
      break;
    case GET_BCV_RATE_TOOL:
      result = await handleGetBcvRate(ctx);
      break;
    case LINK_WISPRO_TOOL:
      result = await handleLink(ctx, rawArgs);
      break;
    case SUBMIT_PAYMENT_RECEIPT_TOOL:
      result = await handleSubmitPaymentReceipt(ctx, rawArgs);
      break;
    case ESCALATE_HUMAN_TOOL:
      result = await handleEscalate(ctx, rawArgs);
      break;
    case GET_CLIENT_TICKET_TOOL:
      result = await handleGetClientTicket(ctx, rawArgs);
      break;
    case LIST_MY_PENDING_TICKETS_TOOL:
      result = await handleListMyPendingTickets(ctx, rawArgs);
      break;
    case GET_MY_TICKET_DETAIL_TOOL:
      result = await handleGetMyTicketDetail(ctx, rawArgs);
      break;
    case FINALIZE_MY_TICKET_TOOL:
      result = await handleFinalizeMyTicket(ctx, rawArgs);
      break;
    case GET_TECHNICIAN_ASSIGNED_TICKETS_TOOL:
      result = await handleGetTechnicianAssignedTickets(ctx, rawArgs);
      break;
    default:
      result = {
        name: toolName,
        ok: false,
        response: {
          ok: false,
          error: `Tool no soportada: ${toolName}`,
        },
      };
  }

  await auditToolInvocation(ctx.supabase, {
    conversationId: ctx.conversationId,
    runId: ctx.runId,
    toolName: result.name,
    args: rawArgs,
    result: result.response,
    ok: result.ok,
    durationMs: Date.now() - started,
    error: result.ok ? null : String(result.response.error || "tool_failed"),
  });

  console.log(`[AI_AGENT] tool_${result.ok ? "ok" : "fail"}`, {
    conversationId: ctx.conversationId,
    runId: ctx.runId,
    toolName: result.name,
    ok: result.ok,
    shouldHandoff: result.shouldHandoff ?? false,
    durationMs: Date.now() - started,
  });

  return result;
};
