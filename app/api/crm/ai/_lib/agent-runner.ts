import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_AI_SYSTEM_PROMPT } from "@/app/crm/_lib/ai-default-prompt";
import {
  formatClientDebt,
  parseClientEnvoicing,
  resolveLinkedClientIdentity,
} from "@/app/crm/_lib/client-profile-utils";
import {
  buildBillingIdentityLines,
  isConversationStart,
  quoteableDebtUsd,
  readStoredBillingSnapshot,
  refreshClientBillingFromSae,
  serializeBillingEnvoicing,
  shouldRefreshClientBilling,
  unconfirmedBillingSnapshot,
  type BillingSnapshot,
} from "@/lib/sae/billing-snapshot";
import { digitsOnly } from "@/lib/sae/contract";
import { enrichDebtWithBcv } from "@/app/api/crm/_lib/dolarvzla-rate";
import {
  DEFAULT_GROQ_FALLBACK_MODEL,
  DEFAULT_AI_MODEL,
  isRetiredAiModel,
  normalizeAiModelId,
} from "@/app/crm/_lib/ai-models";
import {
  defaultAdvisorHandoffMessage,
  resolveOfficeHoursSnapshot,
  type OfficeHoursSnapshot,
} from "@/app/crm/_lib/office-hours";
import {
  AFTER_HOURS_PAYMENTS_PROMPT,
  type BotReplyMode,
} from "@/app/api/crm/_lib/bot-reply-policy";
import {
  buildAgentContents,
  AI_MEDIA_CONTRACT_PROMPT,
  type AgentHistoryMessage,
} from "./context-builder";
import type { AiContent, AiContentPart } from "./ai-client";
import type { MatchedWisproEmployee } from "@/lib/match-wispro-employee";
import { applySupervisorPhoneOverride, enrichEmployeeSupervisorRole, matchWisproEmployee } from "@/lib/match-wispro-employee";
import { resolveTechnicianSession } from "@/lib/crm-technicians";
import { listOpenCasosForConversation } from "@/lib/crm-wispro-casos";
import { documentLast4 } from "@/lib/technician-crypto";
import {
  formatSupervisorWelcome,
  formatTechnicianAgentQueue,
  formatTechnicianWelcome,
  looksLikeCustomerPaymentOverride,
  looksLikeTechnicianFinalizePrompt,
  looksLikeTechnicianListOffer,
  looksLikeTechnicianRoleClaim,
  looksLikeTechnicianTicketRequest,
  parseMonitoredTechnicianQuery,
  parseTechnicianTicketScope,
  shouldDeliverMonitoredTechnicianQueue,
  shouldDeliverSupervisorTeamTickets,
  shouldDeliverTechnicianTicketDetail,
  shouldDeliverTechnicianTickets,
  shouldUseCannedTechnicianWelcome,
} from "@/lib/technician-identity";
import {
  deliverMonitoredTechnicianTickets,
  deliverSupervisorTeamTickets,
  deliverTechnicianPendingTickets,
  deliverTechnicianTicketDetail,
  listPendingTechnicianWork,
  SUPERVISOR_TOOL_NAMES,
  TECHNICIAN_TOOL_NAMES,
} from "@/lib/technician-tickets";
import {
  ASK_CEDULA_UNLINKED_MESSAGE,
  collectBurstInbound,
  extractLatestInboundCedula,
  getLatestInboundMessage,
  getLatestOutboundMessage,
  inboundHasImage,
  looksLikeCedula,
  resolveInboundText,
  shouldAskCedulaAtConversationStart,
} from "./inbound-intent";
import {
  generateAiWithRetry,
  isPermanentAiError,
  isRetryableAiError,
  stripInlineMediaFromContents,
} from "./ai-retry";
import { AI_TOOLS_CONTRACT_PROMPT } from "./ai-tools";
import {
  executeAgentTool,
  type AgentRunContext,
} from "./tool-handlers";
import {
  CUSTOMER_REPLY_SANITIZE_INSTRUCTION,
  detectInternalLeakInCustomerReply,
  isHardInternalLeak,
  SAFE_INTERNAL_LEAK_CUSTOMER_REPLY,
  toCustomerVisibleReply,
} from "./reply-sanitizer";

const LOG_PREFIX = "[AI_AGENT]";
const MAX_TOOL_STEPS = 6;

const resolveAiFallbackModel = (primaryModel: string) => {
  const requested = normalizeAiModelId(
    process.env.GROQ_FALLBACK_MODEL || DEFAULT_GROQ_FALLBACK_MODEL,
  );
  const primary = normalizeAiModelId(primaryModel);

  if (!requested || requested === primary) return null;
  if (isRetiredAiModel(requested)) {
    const safe = normalizeAiModelId(DEFAULT_AI_MODEL);
    if (safe && safe !== primary && !isRetiredAiModel(safe)) {
      console.warn(`${LOG_PREFIX} fallback_model_retired`, {
        requested,
        using: safe,
      });
      return safe;
    }
    console.warn(`${LOG_PREFIX} fallback_model_skipped`, { requested });
    return null;
  }

  return requested;
};

export type AgentClientSnapshot = {
  id: number;
  name: string | null;
  phone: string | null;
  whatsapp_id: string | null;
  wa_name: string | null;
  plan: string | null;
  zone: string | null;
  account: string | null;
  wispro_id: string | null;
  sae_abonado_id?: string | null;
  cedula?: string | null;
  envoicing?: string | null;
};

export type AgentDecision = {
  action: "reply" | "handoff";
  message: string;
  reason?: string;
  runId: string;
  clientId: number | null;
};

const buildIdentityBlock = async (input: {
  conversationId: number;
  customerPhone: string | null;
  client: AgentClientSnapshot | null;
  employee: MatchedWisproEmployee | null;
  pendingCount: number | null;
  pendingQueue: Array<{
    publicId: number | null;
    clientName: string | null;
    cause: string | null;
  }>;
  clientTickets: Array<{
    publicId: number | null;
    status: string;
    title: string;
  }>;
  liveBilling?: {
    recognized: boolean;
    conversationStart: boolean;
    snapshot: BillingSnapshot | null;
  } | null;
}) => {
  const linked = Boolean(
    input.client?.sae_abonado_id || input.client?.cedula || input.client?.wispro_id,
  );
  const profile = parseClientEnvoicing(input.client?.envoicing);
  const live = input.liveBilling;
  let debtUsdLabel = "N/D";
  let debtBsLabel = "N/D";
  let bcvRateLabel = "N/D";
  let accountLabel = input.client?.account || "N/D";
  let serviceSuspended =
    typeof profile?.serviceSuspended === "boolean"
      ? profile.serviceSuspended
        ? "sí"
        : "no"
      : "N/D";
  let billingLines: string[] | null = null;

  if (live) {
    const amount = quoteableDebtUsd(live.snapshot);
    if (amount != null && amount > 0) {
      const fx = await enrichDebtWithBcv(amount);
      debtUsdLabel = fx.debt_usd_formatted;
      if (fx.ok && fx.debt_bs_formatted && fx.bcv_rate_display) {
        debtBsLabel = fx.debt_bs_formatted;
        bcvRateLabel = fx.bcv_rate_display;
      }
    } else if (amount === 0) {
      debtUsdLabel = formatClientDebt(0);
    }
    billingLines = buildBillingIdentityLines({
      recognized: live.recognized,
      conversationStart: live.conversationStart,
      snapshot: live.snapshot,
      debtUsdLabel,
      debtBsLabel,
      bcvRateLabel,
    });
  } else {
    const debtUsd = profile && Number.isFinite(profile.debt) ? profile.debt : null;
    if (debtUsd != null) {
      const fx = await enrichDebtWithBcv(debtUsd);
      debtUsdLabel = fx.debt_usd_formatted;
      if (fx.ok && fx.debt_bs_formatted && fx.bcv_rate_display) {
        debtBsLabel = fx.debt_bs_formatted;
        bcvRateLabel = fx.bcv_rate_display;
      }
    }
  }
  const liveSnapshot = live?.snapshot ?? null;
  const pppProfile = profile?.pppProfile?.trim() || "N/D";
  const storedPlan =
    profile?.pppProfile?.trim() ||
    profile?.planName?.trim() ||
    input.client?.plan?.trim() ||
    "N/D";
  const planName = !live
    ? storedPlan
    : !live.recognized
      ? "N/D"
      : liveSnapshot?.planConfirmed
        ? liveSnapshot.planName?.trim() || "N/D"
        : live.conversationStart || !liveSnapshot?.confirmed
          ? "no_confirmado"
          : storedPlan;
  const zoneName = !live
    ? input.client?.zone || "N/D"
    : !live.recognized
      ? "N/D"
      : liveSnapshot?.zone?.trim() ||
        (live.conversationStart && !liveSnapshot?.profileConfirmed
          ? "no_confirmada"
          : input.client?.zone || "N/D");
  const clientName =
    liveSnapshot?.clientName?.trim() ||
    input.client?.name ||
    input.client?.wa_name ||
    "Desconocido";

  const ticketLine = input.employee
    ? input.employee.isSupervisor
      ? `- rol: supervisor_wispro (${input.employee.name}${
          documentLast4(input.employee.document)
            ? ` · ci ···${documentLast4(input.employee.document)}`
            : ""
        })`
      : `- rol: tecnico_wispro (${input.employee.name}${
          documentLast4(input.employee.document)
            ? ` · ci ···${documentLast4(input.employee.document)}`
            : ""
        })`
    : input.clientTickets.length
      ? `- rol: cliente\n- ticket_activo: ${input.clientTickets
          .map(
            (ticket) =>
              `#${ticket.publicId ?? "s/n"} · ${ticket.status} · ${ticket.title}`,
          )
          .join(" | ")}`
      : `- rol: cliente\n- ticket_activo: ninguno`;

  const queue = formatTechnicianAgentQueue(input.pendingQueue);
  const techLine = input.employee
    ? input.employee.isSupervisor
      ? "- puede_consultar_colas_de_tecnicos: sí (usa get_technician_assigned_tickets con el nombre)"
      : [
          `- trabajos_pendientes: ${input.pendingCount ?? 0} (tickets e instalaciones asignados a este empleado)`,
          queue ? `- cola:\n${queue}` : "- cola: ninguna",
        ].join("\n")
    : null;

  return [
    "Identidad de ESTE chat (inyectada por el sistema; no la inventes):",
    `- conversation_id: ${input.conversationId}`,
    `- telefono_whatsapp: ${input.customerPhone || input.client?.whatsapp_id || input.client?.phone || "N/D"}`,
    `- cliente_crm_id: ${input.client?.id ?? "N/D"}`,
    `- nombre_crm: ${clientName}`,
    `- wa_name: ${input.client?.wa_name || "N/D"}`,
    `- plan: ${planName}`,
    `- perfil_ppp: ${pppProfile}`,
    `- zona: ${zoneName}`,
    ...(billingLines || [
      `- estado_cuenta_crm: ${accountLabel}`,
      `- deuda_usd_crm: ${debtUsdLabel}`,
      `- deuda_bs_crm: ${debtBsLabel}`,
      `- tasa_bcv_crm: ${bcvRateLabel}`,
      `- deuda_quote_rule: copia deuda_usd_crm y deuda_bs_crm tal cual. Prohibido convertir USD a Bs.`,
      `- service_suspended: ${serviceSuspended}`,
    ]),
    `- sae_abonado_id: ${input.client?.sae_abonado_id || "N/D"}`,
    `- vinculado_sae: ${live ? (live.recognized ? "sí" : "no") : linked ? "sí" : "no"}`,
    ticketLine,
    techLine,
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n");
};

const createAgentContext = (input: {
  supabase: SupabaseClient;
  conversationId: number;
  customerPhone: string | null;
  client: AgentClientSnapshot | null;
  runId: string;
  triggerMessageId?: number | null;
  paymentRequestedByAgentId?: number | null;
  replyMode?: BotReplyMode;
  allowedToolNames?: string[] | null;
  officeHours?: OfficeHoursSnapshot | null;
  wisproEmployee?: MatchedWisproEmployee | null;
  onBeforeLongRunningWork?: () => void;
  quotedDebtUsd?: number | null;
}): AgentRunContext => {
  const identity = resolveLinkedClientIdentity(input.client);
  return {
    supabase: input.supabase,
    conversationId: input.conversationId,
    clientId: input.client?.id ?? null,
    customerPhone: input.customerPhone,
    whatsappId: input.client?.whatsapp_id ?? null,
    waName: input.client?.wa_name ?? null,
    runId: input.runId,
    triggerMessageId: input.triggerMessageId ?? null,
    paymentRequestedByAgentId: input.paymentRequestedByAgentId ?? null,
    replyMode: input.replyMode ?? "full",
    allowedToolNames: input.allowedToolNames ?? null,
    officeHours: input.officeHours ?? null,
    wisproEmployee: input.wisproEmployee ?? null,
    lastLookupCedula: null,
    linkedWisproId: identity.wisproId,
    linkedCedula: identity.cedula,
    linkedClientName: identity.name || input.client?.name || input.client?.wa_name || null,
    linkedDebtUsd:
      input.quotedDebtUsd !== undefined
        ? input.quotedDebtUsd
        : (() => {
            const billing = parseClientEnvoicing(input.client?.envoicing);
            return billing && Number.isFinite(billing.debt) ? billing.debt : null;
          })(),
    escalated: false,
    escalateReason: null,
    escalateMessage: null,
    directReply: null,
    suppressReply: false,
    onBeforeLongRunningWork: input.onBeforeLongRunningWork,
  };
};

const resolveSafeCustomerReply = async (input: {
  candidate: string;
  systemPrompt: string;
  contents: AiContent[];
  model: string;
  timeoutsMs: number[];
  logContext: Record<string, unknown>;
}): Promise<{ message: string; reason?: string; handoff?: boolean }> => {
  const leak = detectInternalLeakInCustomerReply(input.candidate);
  if (!leak.matched) {
    const visible = toCustomerVisibleReply(input.candidate);
    if (!visible.replaced) return { message: input.candidate };
    return {
      message: visible.message,
      reason: visible.reason ?? undefined,
      handoff: visible.handoff,
    };
  }

  console.warn(`${LOG_PREFIX} internal_leak_blocked`, {
    ...input.logContext,
    reason: leak.reason,
    matchedToken: leak.matchedToken,
    preview: input.candidate.slice(0, 160),
  });

  if (isHardInternalLeak(input.candidate, leak)) {
    const visible = toCustomerVisibleReply(input.candidate);
    console.warn(`${LOG_PREFIX} internal_leak_replaced`, {
      ...input.logContext,
      reason: visible.reason,
      handoff: visible.handoff,
      preview: visible.message.slice(0, 160),
    });
    return {
      message: visible.message,
      reason: visible.reason ?? leak.reason,
      handoff: visible.handoff,
    };
  }

  const sanitized = await generateAiWithRetry({
    systemPrompt: `${input.systemPrompt}\n\n${CUSTOMER_REPLY_SANITIZE_INSTRUCTION}`,
    contents: [
      ...input.contents,
      {
        role: "user",
        parts: [
          {
            text: [
              "Tu respuesta anterior no es válida para el cliente (contenía razonamiento interno, system prompt o detalles de herramientas).",
              "Reescríbela ahora SOLO como mensaje de WhatsApp para el cliente, en español, breve y útil.",
              "No cites el system prompt, no uses inglés de depuración y no nombres tools.",
            ].join(" "),
          },
        ],
      },
    ],
    model: input.model,
    enableTools: false,
    timeoutsMs: input.timeoutsMs,
    backoffMs: 800,
    logContext: { ...input.logContext, step: "internal_leak_rewrite" },
  });

  const rewritten = sanitized.text.trim();
  const rewriteLeak = detectInternalLeakInCustomerReply(rewritten);
  if (rewritten && !rewriteLeak.matched) {
    console.log(`${LOG_PREFIX} internal_leak_rewritten`, {
      ...input.logContext,
      preview: rewritten.slice(0, 160),
    });
    return { message: rewritten, reason: "internal_leak_rewritten" };
  }

  console.warn(`${LOG_PREFIX} internal_leak_safe_fallback`, {
    ...input.logContext,
    rewritePreview: rewritten.slice(0, 160),
    rewriteLeakReason: rewriteLeak.matched ? rewriteLeak.reason : null,
  });

  const visible = toCustomerVisibleReply(rewritten || input.candidate);
  return {
    message: visible.message || SAFE_INTERNAL_LEAK_CUSTOMER_REPLY,
    reason: visible.reason ?? "internal_leak_safe_fallback",
    handoff: visible.handoff,
  };
};

const runAgentLoop = async (input: {
  systemPrompt: string;
  contents: AiContent[];
  model: string;
  ctx: AgentRunContext;
  timeoutsMs: number[];
  degraded: boolean;
  allowedToolNames?: string[] | null;
}): Promise<AgentDecision> => {
  const workingContents: AiContent[] = input.contents.map((content) => ({
    role: content.role,
    parts: [...content.parts],
  }));

  const logContext = {
    conversationId: input.ctx.conversationId,
    runId: input.ctx.runId,
    degraded: input.degraded,
    replyMode: input.ctx.replyMode,
  };

  for (let step = 0; step < MAX_TOOL_STEPS; step += 1) {
    const generated = await generateAiWithRetry({
      systemPrompt: input.systemPrompt,
      contents: workingContents,
      model: input.model,
      enableTools: true,
      allowedToolNames: input.allowedToolNames,
      timeoutsMs: input.timeoutsMs,
      backoffMs: 800,
      logContext: { ...logContext, step },
    });

    console.log(`${LOG_PREFIX} loop_step`, {
      ...logContext,
      step,
      functionCallCount: generated.functionCalls.length,
      hasText: Boolean(generated.text),
    });

    if (generated.functionCalls.length > 0) {
      if (generated.modelContent) {
        workingContents.push(generated.modelContent);
      } else {
        workingContents.push({
          role: "model",
          parts: generated.functionCalls.map((call) => ({
            functionCall: {
              id: call.id,
              name: call.name,
              args: call.args,
            },
          })),
        });
      }

      const responseParts: AiContentPart[] = [];
      let stopAgent = false;

      for (const call of generated.functionCalls) {
        const toolResult = await executeAgentTool(
          input.ctx,
          call.name,
          call.args,
        );
        responseParts.push({
          functionResponse: {
            id: call.id,
            name: toolResult.name,
            response: toolResult.response,
          },
        });

        if (toolResult.shouldHandoff) {
          input.ctx.escalated = true;
          if (toolResult.handoffReason) {
            input.ctx.escalateReason = toolResult.handoffReason;
          }
          if (toolResult.handoffMessage) {
            input.ctx.escalateMessage = toolResult.handoffMessage;
          }
        }

        if (toolResult.directReply) {
          input.ctx.directReply = toolResult.directReply;
        }

        if (toolResult.stopAgent || toolResult.shouldHandoff) {
          stopAgent = true;
        }
      }

      workingContents.push({
        role: "user",
        parts: responseParts,
      });

      if (stopAgent || input.ctx.escalated) {
        break;
      }

      continue;
    }

    const replyText = generated.text.trim();
    if (!replyText) {
      throw new Error("empty_model_reply");
    }

    const safeReply = await resolveSafeCustomerReply({
      candidate: replyText,
      systemPrompt: input.systemPrompt,
      contents: workingContents,
      model: input.model,
      timeoutsMs: input.timeoutsMs,
      logContext: { ...logContext, step },
    });

    console.log(`${LOG_PREFIX} final_text`, {
      ...logContext,
      preview: safeReply.message.slice(0, 160),
      sanitizeReason: safeReply.reason ?? null,
      handoff: Boolean(safeReply.handoff),
    });

    return {
      action: safeReply.handoff ? "handoff" : "reply",
      message: safeReply.message,
      reason: safeReply.reason,
      runId: input.ctx.runId,
      clientId: input.ctx.clientId,
    };
  }

  if (input.ctx.suppressReply) {
    return {
      action: "reply",
      message: "",
      reason: "technician_tickets",
      runId: input.ctx.runId,
      clientId: input.ctx.clientId,
    };
  }

  if (input.ctx.directReply) {
    const visible = toCustomerVisibleReply(input.ctx.directReply);
    return {
      action: visible.handoff ? "handoff" : "reply",
      message: visible.message,
      reason: visible.reason || "direct_tool_reply",
      runId: input.ctx.runId,
      clientId: input.ctx.clientId,
    };
  }

  if (input.ctx.escalated) {
    const handoffRaw =
      input.ctx.escalateMessage ||
      defaultAdvisorHandoffMessage(input.ctx.officeHours);
    const visible = toCustomerVisibleReply(handoffRaw);
    return {
      action: "handoff",
      message: visible.message,
      reason: visible.reason || input.ctx.escalateReason || "escalate_to_human",
      runId: input.ctx.runId,
      clientId: input.ctx.clientId,
    };
  }

  const fallback = await generateAiWithRetry({
    systemPrompt: `${input.systemPrompt}\n\n${CUSTOMER_REPLY_SANITIZE_INSTRUCTION}\nNo uses más tools. Responde ahora al cliente en texto claro.`,
    contents: workingContents,
    model: input.model,
    enableTools: false,
    timeoutsMs: input.timeoutsMs,
    backoffMs: 800,
    logContext: { ...logContext, step: "text_fallback" },
  });

  const fallbackText = fallback.text.trim();
  if (!fallbackText) {
    throw new Error("empty_model_reply_after_tools");
  }

  const safeFallback = await resolveSafeCustomerReply({
    candidate: fallbackText,
    systemPrompt: input.systemPrompt,
    contents: workingContents,
    model: input.model,
    timeoutsMs: input.timeoutsMs,
    logContext: { ...logContext, step: "text_fallback" },
  });

  return {
    action: safeFallback.handoff ? "handoff" : "reply",
    message: safeFallback.message,
    reason: safeFallback.reason || "tool_loop_exhausted",
    runId: input.ctx.runId,
    clientId: input.ctx.clientId,
  };
};

export const runAiAgent = async (input: {
  supabase: SupabaseClient;
  conversationId: number;
  customerPhone: string | null;
  client: AgentClientSnapshot | null;
  messages: AgentHistoryMessage[];
  triggerMessageId?: number | null;
  paymentRequestedByAgentId?: number | null;
  businessPrompt: string | null | undefined;
  model: string;
  replyMode?: BotReplyMode;
  allowedToolNames?: string[] | null;
  officeHours?: OfficeHoursSnapshot | null;
  onBeforeLongRunningWork?: () => void;
}): Promise<AgentDecision> => {
  const runId = crypto.randomUUID();
  const replyMode = input.replyMode ?? "full";
  let allowedToolNames = input.allowedToolNames ?? null;
  const officeHours =
    input.officeHours ?? resolveOfficeHoursSnapshot(new Date());
  const { contents, attachedMediaIds } = await buildAgentContents({
    messages: input.messages,
    triggerMessageId: input.triggerMessageId,
    supabase: input.supabase,
  });

  if (!contents.length) {
    throw new Error("empty_history");
  }

  const latestInbound = getLatestInboundMessage(input.messages);
  const inboundText = resolveInboundText(latestInbound);
  const burst = collectBurstInbound(input.messages);
  const hasImage =
    inboundHasImage(latestInbound) ||
    burst.some((message) => inboundHasImage(message));
  const inboundCedula = extractLatestInboundCedula(input.messages);
  const paymentOverride =
    hasImage || looksLikeCustomerPaymentOverride(inboundText);
  const phone =
    input.customerPhone || input.client?.whatsapp_id || input.client?.phone;

  const session = await resolveTechnicianSession(input.supabase, {
    conversationId: input.conversationId,
    phone,
    text: inboundText,
    hasImage,
    cedula: inboundCedula,
    claimsTechnicianRole:
      looksLikeTechnicianRoleClaim(inboundText) ||
      looksLikeTechnicianTicketRequest(inboundText),
    paymentOverride,
  }).catch((error) => {
    console.warn(`${LOG_PREFIX} technician_session_failed`, error);
    return null;
  });

  if (
    session &&
    (session.status === "challenge_sent" ||
      session.status === "challenge_failed" ||
      session.status === "need_registered_phone" ||
      session.status === "inactive") &&
    session.message
  ) {
    return {
      action: "reply",
      message: session.message,
      reason: session.reason,
      runId,
      clientId: input.client?.id ?? null,
    };
  }

  let employee: MatchedWisproEmployee | null = session?.employee ?? null;
  if (!employee && !paymentOverride) {
    employee = await matchWisproEmployee(input.supabase, {
      phone,
      document: inboundCedula,
    }).catch(() => null);
  }
  if (employee) employee = await enrichEmployeeSupervisorRole(employee);
  employee = await applySupervisorPhoneOverride(input.supabase, employee, phone);

  if (employee) {
    input.onBeforeLongRunningWork?.();
    const isSupervisor = Boolean(employee.isSupervisor);
    const lastOutbound = getLatestOutboundMessage(input.messages);
    const lastOutboundText = [lastOutbound?.content, lastOutbound?.caption]
      .map((value) => String(value || "").trim())
      .filter(Boolean)
      .join(" ");
    const listOfferPending = looksLikeTechnicianListOffer(lastOutboundText);
    const finalizePromptPending =
      looksLikeTechnicianFinalizePrompt(lastOutboundText);
    const isAudioInbound =
      String(latestInbound?.media_type || "").toLowerCase() === "audio";

    const shouldDeliverDetail =
      !isSupervisor &&
      !finalizePromptPending &&
      !isAudioInbound &&
      shouldDeliverTechnicianTicketDetail({
        inboundText,
      });
    const shouldDeliver =
      !finalizePromptPending &&
      !isAudioInbound &&
      shouldDeliverTechnicianTickets({
        justVerified: Boolean(session?.justVerified),
        inboundText,
        inboundIsCedula: looksLikeCedula(inboundText) || Boolean(inboundCedula),
        listOfferPending,
        isSupervisor,
      });
    const shouldDeliverMonitored =
      !finalizePromptPending &&
      !isAudioInbound &&
      shouldDeliverMonitoredTechnicianQueue({
        isSupervisor,
        inboundText,
      });
    const shouldDeliverTeam =
      !finalizePromptPending &&
      !isAudioInbound &&
      shouldDeliverSupervisorTeamTickets({
        isSupervisor,
        inboundText,
      });

    if (shouldDeliverMonitored) {
      if (!phone) {
        return {
          action: "reply",
          message:
            "No pude identificar tu WhatsApp para enviarte la cola. Escribe desde el número registrado en tu ficha.",
          reason: "technician_missing_phone",
          runId,
          clientId: input.client?.id ?? null,
        };
      }
      const monitoredQuery = parseMonitoredTechnicianQuery(inboundText);
      const monitoredName = monitoredQuery.names[0] || "";
      const delivery = await deliverMonitoredTechnicianTickets({
        supabase: input.supabase,
        conversationId: input.conversationId,
        to: phone,
        supervisor: employee,
        technicianId: session?.technician?.id ?? null,
        technicianName: monitoredName,
        scope: monitoredQuery.scope,
        temporal: monitoredQuery.temporal,
        inboundText,
      });
      return {
        action: "reply",
        message: delivery.message,
        reason: delivery.ok
          ? delivery.message.trim()
            ? "supervisor_technician_queue"
            : "technician_tickets"
          : "supervisor_technician_queue_failed",
        runId,
        clientId: input.client?.id ?? null,
      };
    }

    if (shouldDeliverTeam) {
      if (!phone) {
        return {
          action: "reply",
          message:
            "No pude identificar tu WhatsApp para enviarte el listado de tickets. Escribe desde el número registrado en tu ficha.",
          reason: "technician_missing_phone",
          runId,
          clientId: input.client?.id ?? null,
        };
      }
      const delivery = await deliverSupervisorTeamTickets({
        supabase: input.supabase,
        conversationId: input.conversationId,
        to: phone,
        supervisor: employee,
        inboundText,
        scope: parseTechnicianTicketScope(inboundText),
      });
      return {
        action: "reply",
        message: delivery.message,
        reason: delivery.ok
          ? delivery.message.trim()
            ? "supervisor_team_tickets"
            : "technician_tickets"
          : "supervisor_team_tickets_failed",
        runId,
        clientId: input.client?.id ?? null,
      };
    }

    if (shouldDeliverDetail || shouldDeliver) {
      if (!phone) {
        return {
          action: "reply",
          message:
            "No pude identificar tu WhatsApp para enviarte los tickets. Escribe desde el número registrado en tu ficha.",
          reason: "technician_missing_phone",
          runId,
          clientId: input.client?.id ?? null,
        };
      }

      const delivery = shouldDeliverDetail
        ? await deliverTechnicianTicketDetail({
            supabase: input.supabase,
            conversationId: input.conversationId,
            to: phone,
            employee,
            technicianId: session?.technician?.id ?? null,
            inboundText,
          })
        : await deliverTechnicianPendingTickets({
            supabase: input.supabase,
            conversationId: input.conversationId,
            to: phone,
            employee,
            technicianId: session?.technician?.id ?? null,
            inboundText,
            storedOffset: session?.reportOffset ?? 0,
            justVerified: Boolean(session?.justVerified),
          });

      const silentReason = shouldDeliverDetail
        ? "technician_ticket_detail"
        : "technician_tickets";

      return {
        action: "reply",
        message: delivery.message,
        reason: delivery.ok
          ? silentReason
          : shouldDeliverDetail
            ? "technician_ticket_detail_failed"
            : "technician_tickets_failed",
        runId,
        clientId: input.client?.id ?? null,
      };
    }

    if (
      shouldUseCannedTechnicianWelcome({
        justVerified: Boolean(session?.justVerified),
        inboundText,
        inboundIsCedula: looksLikeCedula(inboundText) || Boolean(inboundCedula),
      })
    ) {
      return {
        action: "reply",
        message: isSupervisor
          ? formatSupervisorWelcome(employee.name)
          : formatTechnicianWelcome(employee.name),
        reason: isSupervisor ? "supervisor_welcome" : "technician_welcome",
        runId,
        clientId: input.client?.id ?? null,
      };
    }

    if (allowedToolNames?.length) {
      const extras = isSupervisor
        ? [...SUPERVISOR_TOOL_NAMES, ...TECHNICIAN_TOOL_NAMES]
        : TECHNICIAN_TOOL_NAMES;
      allowedToolNames = Array.from(new Set([...allowedToolNames, ...extras]));
    }
  }

  let pendingCount: number | null = null;
  let pendingQueue: Array<{
    publicId: number | null;
    clientName: string | null;
    cause: string | null;
  }> = [];
  let clientTickets: Array<{
    publicId: number | null;
    status: string;
    title: string;
  }> = [];

  try {
    if (employee && !employee.isSupervisor) {
      const pending = await listPendingTechnicianWork(
        input.supabase,
        employee.id,
      );
      pendingCount = pending.length;
      pendingQueue = pending.slice(0, 8).map((caso) => ({
        publicId: caso.wisproPublicId,
        clientName: caso.clientName,
        cause:
          caso.source === "installation"
            ? `Instalación: ${caso.cause || caso.title || "sin detalle"}`
            : caso.cause || caso.title,
      }));
    } else if (!employee) {
      const open = await listOpenCasosForConversation(input.supabase, {
        conversationId: input.conversationId,
        crmClientId: input.client?.id ?? null,
        wisproClientId: input.client?.wispro_id ?? null,
      });
      clientTickets = open.map((caso) => ({
        publicId: caso.wisproPublicId,
        status: caso.status,
        title: caso.title,
      }));
    }
  } catch (error) {
    console.warn(`${LOG_PREFIX} ticket_identity_failed`, error);
  }

  let client = input.client;
  let liveBilling: {
    recognized: boolean;
    conversationStart: boolean;
    snapshot: BillingSnapshot | null;
  } | null = null;

  if (!employee) {
    const recognized = Boolean(
      String(client?.sae_abonado_id || "").trim() || digitsOnly(client?.cedula),
    );
    const conversationStart = isConversationStart(input.messages);
    let snapshot: BillingSnapshot | null = null;

    if (recognized && client?.id) {
      const stored = readStoredBillingSnapshot(client.envoicing);
      if (
        shouldRefreshClientBilling({
          messages: input.messages,
          calculatedAt: stored?.calculatedAt,
        })
      ) {
        try {
          snapshot = await refreshClientBillingFromSae(input.supabase, client.id);
        } catch (error) {
          console.warn(`${LOG_PREFIX} billing_refresh_failed`, {
            conversationId: input.conversationId,
            clientId: client.id,
            error: error instanceof Error ? error.message : "unknown_error",
          });
          snapshot = unconfirmedBillingSnapshot();
        }

        client = {
          ...client,
          name: snapshot.clientName || client.name,
          plan:
            snapshot.planConfirmed && snapshot.planName
              ? snapshot.planName
              : client.plan,
          zone: snapshot.zone || client.zone,
          account: snapshot.confirmed
            ? snapshot.account ?? client.account
            : client.account,
          sae_abonado_id: snapshot.abonadoId || client.sae_abonado_id,
          envoicing: snapshot.confirmed
            ? serializeBillingEnvoicing(client.envoicing, snapshot)
            : client.envoicing,
        };
      } else {
        snapshot = stored;
      }

      console.log(`${LOG_PREFIX} billing_snapshot`, {
        conversationId: input.conversationId,
        clientId: client.id,
        conversationStart,
        confirmed: Boolean(snapshot?.confirmed),
        hasDebt: Boolean(snapshot?.hasDebt),
        clear: Boolean(snapshot?.clear),
        pendingInvoice: snapshot?.pendingInvoice?.numero ?? null,
      });
    }

    liveBilling = { recognized, conversationStart, snapshot };

    if (
      shouldAskCedulaAtConversationStart({
        recognized,
        conversationStart,
        hasCedula: Boolean(inboundCedula),
        hasImage,
      })
    ) {
      return {
        action: "reply",
        message: ASK_CEDULA_UNLINKED_MESSAGE,
        reason: "ask_cedula_unlinked",
        runId,
        clientId: client?.id ?? null,
      };
    }
  }

  const systemPrompt = [
    input.businessPrompt?.trim() || DEFAULT_AI_SYSTEM_PROMPT,
    "",
    replyMode === "after_hours_payments" ? AFTER_HOURS_PAYMENTS_PROMPT : null,
    replyMode === "after_hours_payments" ? "" : null,
    officeHours.enabled && officeHours.closed && replyMode === "full"
      ? "La oficina está CERRADA ahora. Si el cliente pide un asesor, soporte humano o no puedes resolver: informa el horario inyectado y la próxima apertura. No prometas atención “en breve”. Los pagos/comprobantes sí puedes registrarlos."
      : null,
    officeHours.enabled && officeHours.closed && replyMode === "full" ? "" : null,
    AI_TOOLS_CONTRACT_PROMPT,
    "",
    AI_MEDIA_CONTRACT_PROMPT,
    "",
    officeHours.promptBlock,
    "",
    await buildIdentityBlock({
      conversationId: input.conversationId,
      customerPhone: input.customerPhone,
      client,
      employee,
      pendingCount,
      pendingQueue,
      clientTickets,
      liveBilling,
    }),
  ]
    .filter((block): block is string => block !== null)
    .join("\n");

  const hasInlineMedia = attachedMediaIds.length > 0;
  // Ack covers UX; these budgets must still let a healthy model finish a tool turn.
  const primaryTimeouts = hasInlineMedia ? [25000, 35000] : [18000, 25000];
  const degradedTimeouts = [18000, 25000];
  const primaryModel =
    normalizeAiModelId(input.model || "") || DEFAULT_AI_MODEL;
  const fallbackModel = resolveAiFallbackModel(primaryModel);

  console.log(`${LOG_PREFIX} started`, {
    conversationId: input.conversationId,
    runId,
    model: primaryModel,
    replyMode,
    officeClosed: officeHours.closed,
    nextOpen: officeHours.nextOpenLabel,
    allowedToolNames,
    fallbackModel,
    contentsCount: contents.length,
    attachedMediaIds,
    linkedWispro: Boolean(input.client?.wispro_id),
    primaryTimeouts,
  });

  const runWithModel = async (
    model: string,
    options?: { degraded?: boolean; contentsOverride?: AiContent[] },
  ) => {
    const ctx = createAgentContext({
      supabase: input.supabase,
      conversationId: input.conversationId,
      customerPhone: input.customerPhone,
      client,
      runId,
      triggerMessageId: input.triggerMessageId,
      paymentRequestedByAgentId: input.paymentRequestedByAgentId,
      replyMode,
      allowedToolNames,
      officeHours,
      wisproEmployee: employee,
      onBeforeLongRunningWork: input.onBeforeLongRunningWork,
      quotedDebtUsd: employee ? undefined : quoteableDebtUsd(liveBilling?.snapshot ?? null),
    });

    const degraded = Boolean(options?.degraded);
    return runAgentLoop({
      systemPrompt: degraded
        ? `${systemPrompt}\n\nNota: el media inline se omitió por timeout. Usa el historial de texto ([Imagen]) y tools.`
        : systemPrompt,
      contents: options?.contentsOverride ?? contents,
      model,
      ctx,
      timeoutsMs: degraded ? degradedTimeouts : primaryTimeouts,
      degraded,
      allowedToolNames,
    });
  };

  try {
    return await runWithModel(primaryModel);
  } catch (primaryError) {
    let lastError: unknown = primaryError;

    // Multimodal path: retry without inline media on the same model.
    if (hasInlineMedia && isRetryableAiError(primaryError)) {
      console.warn(`${LOG_PREFIX} degraded_retry`, {
        conversationId: input.conversationId,
        runId,
        model: primaryModel,
        reason:
          primaryError instanceof Error
            ? primaryError.message
            : "unknown_error",
      });

      try {
        const decision = await runWithModel(primaryModel, {
          degraded: true,
          contentsOverride: stripInlineMediaFromContents(contents),
        });
        return {
          ...decision,
          reason: decision.reason
            ? `${decision.reason}|degraded_no_inline_media`
            : "degraded_no_inline_media",
        };
      } catch (degradedError) {
        lastError = degradedError;
      }
    }

    // Capacity/outage: try a different model before giving up to the caller.
    if (fallbackModel && isRetryableAiError(lastError)) {
      console.warn(`${LOG_PREFIX} model_fallback_used`, {
        conversationId: input.conversationId,
        runId,
        from: primaryModel,
        to: fallbackModel,
        reason:
          lastError instanceof Error ? lastError.message : "unknown_error",
      });

      try {
        const decision = await runWithModel(fallbackModel, {
          degraded: hasInlineMedia,
          contentsOverride: hasInlineMedia
            ? stripInlineMediaFromContents(contents)
            : contents,
        });
        return {
          ...decision,
          reason: decision.reason
            ? `${decision.reason}|model_fallback:${fallbackModel}`
            : `model_fallback:${fallbackModel}`,
        };
      } catch (fallbackError) {
        if (
          isPermanentAiError(fallbackError) &&
          isRetryableAiError(lastError)
        ) {
          console.warn(`${LOG_PREFIX} fallback_model_permanent_error`, {
            conversationId: input.conversationId,
            runId,
            fallbackModel,
            keeping: lastError instanceof Error ? lastError.message : "unknown_error",
            fallbackError:
              fallbackError instanceof Error
                ? fallbackError.message
                : "unknown_error",
          });
        } else {
          lastError = fallbackError;
        }
      }
    }

    throw lastError;
  }
};
