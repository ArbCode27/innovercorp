import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  CRM_PAYMENT_STATUSES,
  approveCrmPayment,
  getCrmPaymentById,
  listCrmPayments,
  rejectCrmPayment,
  updateCrmPaymentDetails,
} from "@/app/api/crm/_lib/crm-payments";
import { resolveComparisonExpected } from "@/app/crm/_lib/payment-amount-compare";
import { getPaymentApprovedAt } from "@/app/crm/_lib/payments";
import { getCrmSettings } from "@/app/api/crm/_lib/crm-settings";
import {
  applyPaymentReviewOwnership,
  patchPaymentReceiptMetadata,
} from "@/app/api/crm/_lib/payment-review-ownership";
import { buildPaymentSuccessMessage } from "@/app/crm/_lib/payment-success-message";
import { SAE_STAGES } from "@/lib/sae/contract";
import { maybePrepareSaePayment } from "@/lib/sae/auto-register";
import {
  countExpiredPaymentPromises,
  discardPromiseForRejectedPaymentSafe,
  grantPromiseForRegisteredPayment,
  resolvePaymentsOrganizationId,
  settlePromiseForPaymentSafe,
} from "@/lib/smartolt/payment-promise";

type PaymentWithLatestInvoice = Awaited<
  ReturnType<typeof listCrmPayments>
>["payments"][number] & {
  latest_invoice_date: string | null;
  expected_amount: number | null;
  plan_amount: number | null;
};

const readIsoDate = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return /^\d{4}-\d{2}-\d{2}/.test(trimmed) ? trimmed.slice(0, 10) : null;
};

const readPositiveAmount = (value: unknown): number | null => {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return amount;
};

const readInvoiceSnapshotFromMetadata = (
  metadata: Record<string, unknown> | null | undefined,
): {
  date: string | null;
  expectedAmount: number | null;
  planAmount: number | null;
} => {
  if (!metadata || typeof metadata !== "object") {
    return { date: null, expectedAmount: null, planAmount: null };
  }

  const expectedAmount =
    readPositiveAmount(metadata.expected_amount) ??
    readPositiveAmount(
      metadata.wispro_invoice_match &&
        typeof metadata.wispro_invoice_match === "object"
        ? (metadata.wispro_invoice_match as Record<string, unknown>)
            .expected_amount
        : null,
    );

  const planAmount =
    readPositiveAmount(metadata.plan_amount) ??
    readPositiveAmount(
      metadata.wispro_invoice_match &&
        typeof metadata.wispro_invoice_match === "object"
        ? (metadata.wispro_invoice_match as Record<string, unknown>).plan_amount
        : null,
    );

  const match = metadata.wispro_invoice_match;
  const matchRecord =
    match && typeof match === "object"
      ? (match as Record<string, unknown>)
      : null;

  const date =
    readIsoDate(metadata.latest_invoice_date) ||
    readIsoDate(matchRecord?.latest_invoice_date);

  if (date || expectedAmount != null || planAmount != null) {
    return { date, expectedAmount, planAmount };
  }

  const invoices = Array.isArray(matchRecord?.invoices)
    ? matchRecord.invoices
    : [];
  let best: string | null = null;
  let bestMs = Number.NEGATIVE_INFINITY;
  let bestBalance: number | null = null;
  for (const item of invoices) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const raw = String(row.issued_at || row.issuedAt || "").trim();
    const balance = readPositiveAmount(row.balance);
    if (raw) {
      const ms = Date.parse(raw);
      if (Number.isFinite(ms) && ms >= bestMs) {
        bestMs = ms;
        best = raw.slice(0, 10);
        bestBalance = balance;
      }
    } else if (bestBalance == null && balance != null) {
      bestBalance = balance;
    }
  }

  return { date: best, expectedAmount: bestBalance, planAmount: null };
};

const enrichPaymentsWithLatestInvoiceDate = async (
  payments: Awaited<ReturnType<typeof listCrmPayments>>["payments"],
): Promise<PaymentWithLatestInvoice[]> => {
  return payments.map((payment) => {
    const fromMeta = readInvoiceSnapshotFromMetadata(payment.receipt_metadata);
    const invoiceExpected = fromMeta.expectedAmount;
    const planAmount = fromMeta.planAmount;

    return {
      ...payment,
      approved_at: getPaymentApprovedAt(payment),
      latest_invoice_date: fromMeta.date,
      plan_amount: planAmount,
      expected_amount: resolveComparisonExpected(invoiceExpected, planAmount),
    };
  });
};

const GRAPH_API_VERSION = "v19.0";

const getServerEnv = (key: string) => {
  const value = process.env[key];
  if (!value) throw new Error(`Missing environment variable: ${key}`);
  return value;
};

const getServiceClient = () =>
  createClient(
    getServerEnv("NEXT_PUBLIC_SUPABASE_URL"),
    getServerEnv("SUPABASE_SERVICE_ROLE_KEY"),
  );

const normalizeWhatsAppPhone = (phone: string) => phone.replace(/\D/g, "");

const wasPaymentNotificationSent = (metadata: unknown) => {
  if (!metadata || typeof metadata !== "object") return false;
  const value = (metadata as Record<string, unknown>).payment_loaded_notified_at;
  return typeof value === "string" && value.trim().length > 0;
};

const resolvePaymentRecipientPhone = async (
  supabase: ReturnType<typeof getServiceClient>,
  input: {
    conversationId: number | null;
    clientId: number | null;
    phoneId?: string | null;
  },
) => {
  const knownPhones: string[] = [];

  if (input.conversationId) {
    const { data: conversation } = await supabase
      .from("conversations")
      .select("id, client_id, customer_phone")
      .eq("id", input.conversationId)
      .maybeSingle<{
        id: number;
        client_id: number | null;
        customer_phone: string | null;
      }>();

    if (conversation?.customer_phone) {
      knownPhones.push(normalizeWhatsAppPhone(conversation.customer_phone));
    }

    if (!input.clientId) {
      input.clientId = conversation?.client_id ?? null;
    }
  }

  if (input.clientId) {
    const { data: client } = await supabase
      .from("clients")
      .select("phone, whatsapp_id")
      .eq("id", input.clientId)
      .maybeSingle<{
        phone: string | null;
        whatsapp_id: string | null;
      }>();

    if (client?.whatsapp_id) {
      knownPhones.unshift(normalizeWhatsAppPhone(client.whatsapp_id));
    }
    if (client?.phone) {
      knownPhones.push(normalizeWhatsAppPhone(client.phone));
    }
  }

  if (input.phoneId) {
    knownPhones.push(normalizeWhatsAppPhone(input.phoneId));
  }

  const uniquePhones = [...new Set(knownPhones.filter(Boolean))];
  const recipient = uniquePhones.find(
    (phone) => phone.length >= 8 && phone.length <= 15,
  );

  return recipient || null;
};

const sendWhatsAppPaymentApprovedMessage = async (to: string, message: string) => {
  const waResponse = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${getServerEnv(
      "WHATSAPP_PHONE_NUMBER_ID",
    )}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${getServerEnv("WHATSAPP_TOKEN")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "text",
        text: { body: message },
      }),
      cache: "no-store",
    },
  );

  const waData = (await waResponse.json()) as {
    error?: { message?: string };
    messages?: Array<{ id?: string }>;
  };
  if (!waResponse.ok || waData.error) {
    throw new Error(waData.error?.message || "Error al enviar WhatsApp");
  }

  return String(waData.messages?.[0]?.id || "").trim() || null;
};

const notifyClientPaymentApproved = async (
  supabase: ReturnType<typeof getServiceClient>,
  input: {
    payment: NonNullable<Awaited<ReturnType<typeof getCrmPaymentById>>>;
    conversationId: number | null;
  },
) => {
  if (wasPaymentNotificationSent(input.payment.receipt_metadata)) {
    return { sent: false, skipped: "already_sent" as const };
  }

  const recipientPhone = await resolvePaymentRecipientPhone(supabase, {
    conversationId: input.conversationId,
    clientId: input.payment.client_id,
    phoneId: input.payment.phone_id,
  });
  if (!recipientPhone) {
    console.warn("[CRM_PAYMENTS] payment_approved_notice_skipped", {
      paymentId: input.payment.id,
      reason: "missing_phone",
    });
    return { sent: false, skipped: "missing_phone" as const };
  }

  const settings = await getCrmSettings(supabase);
  const message = buildPaymentSuccessMessage({
    template: settings.payment_success_message,
    paymentDate: input.payment.payment_date,
  });

  const waMessageId = await sendWhatsAppPaymentApprovedMessage(recipientPhone, message);
  const now = new Date().toISOString();

  if (input.conversationId) {
    await supabase.from("messages").insert({
      conversation_id: input.conversationId,
      wa_message_id: waMessageId,
      type: "out",
      content: message,
      sender_type: "bot",
      sent_by: "Bot IA",
      status: "sent",
      metadata: {
        crm_payment_id: input.payment.id,
        payment_loaded_notice: true,
      },
      created_at: now,
    });

    await supabase
      .from("conversations")
      .update({
        preview: message,
        updated_at: now,
        last_message_at: now,
      })
      .eq("id", input.conversationId);
  }

  const nextMetadata = {
    payment_loaded_notified_at: now,
    payment_loaded_notified_wa_message_id: waMessageId,
    payment_loaded_notified_to: recipientPhone,
  };

  // Merge — do not replace whole receipt_metadata (preserves assign/label audit).
  const { data: latest } = await supabase
    .from("crm_payments")
    .select("receipt_metadata")
    .eq("id", input.payment.id)
    .maybeSingle();

  const currentMeta =
    latest?.receipt_metadata && typeof latest.receipt_metadata === "object"
      ? (latest.receipt_metadata as Record<string, unknown>)
      : input.payment.receipt_metadata || {};

  await supabase
    .from("crm_payments")
    .update({
      receipt_metadata: {
        ...currentMeta,
        ...nextMetadata,
      },
    })
    .eq("id", input.payment.id);

  return { sent: true, skipped: null };
};

const deliverPaymentApprovedNotice = async (
  supabase: ReturnType<typeof getServiceClient>,
  input: {
    payment: NonNullable<Awaited<ReturnType<typeof getCrmPaymentById>>>;
    conversationId: number | null;
  },
) => {
  try {
    return await notifyClientPaymentApproved(supabase, input);
  } catch (notificationError) {
    const message =
      notificationError instanceof Error
        ? notificationError.message
        : "No se pudo notificar por WhatsApp";
    await patchPaymentReceiptMetadata(supabase, input.payment.id, {
      payment_loaded_notification_error: message,
      payment_loaded_notification_error_at: new Date().toISOString(),
    });
    console.warn("[CRM_PAYMENTS] payment_approved_notice_failed", {
      paymentId: input.payment.id,
      error: message,
    });
    return { sent: false, skipped: "notify_failed" as const };
  }
};

const emptyToUndefined = (value: unknown) =>
  value === "" || value === undefined ? undefined : value;

const isoDateSchema = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida")
    .optional(),
);

const optionalText = z.preprocess(
  emptyToUndefined,
  z.string().trim().max(80).optional(),
);

const listQuerySchema = z.object({
  from: isoDateSchema,
  to: isoDateSchema,
  date_type: z.enum(["payment", "approval"]).optional(),
  status: z.preprocess(
    emptyToUndefined,
    z.enum(CRM_PAYMENT_STATUSES).optional(),
  ),
  bank: optionalText,
  sae_stage: z.preprocess(emptyToUndefined, z.enum(SAE_STAGES).optional()),
  q: optionalText,
  limit: z.coerce.number().int().min(1).max(2000).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  agent_id: z.coerce.number().int().positive().optional(),
});

const patchSchema = z.object({
  id: z.string().uuid(),
  action: z.enum(["approve", "reject", "approve_manual"]),
  manual_note: z.string().trim().max(500).optional(),
  /** Required: advisor reviewing the payment (owns the client chat after review). */
  agent_id: z.coerce
    .number()
    .int()
    .positive("agent_id es requerido para aprobar o rechazar"),
});

const putPaymentSchema = z.object({
  id: z.string().uuid("ID de pago inválido"),
  agent_id: z.coerce.number().int().positive("agent_id es requerido"),
  client_name: z.string().trim().max(160).nullable().optional(),
  cedula: z.string().trim().max(30).nullable().optional(),
  phone_id: z.string().trim().max(40).nullable().optional(),
  amount: z.coerce
    .number()
    .positive("El monto debe ser mayor a 0")
    .nullable()
    .optional(),
  bank: z.string().trim().max(80).nullable().optional(),
  transaction_code: z.string().trim().max(80).nullable().optional(),
  payment_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida (YYYY-MM-DD)")
    .optional(),
  comment: z.string().trim().max(1000).nullable().optional(),
  status: z.enum(CRM_PAYMENT_STATUSES).optional(),
  sae_account_id: z.string().trim().max(80).nullable().optional(),
  sae_banco: z.string().trim().max(120).nullable().optional(),
  sae_numero_cuenta: z.string().trim().max(40).nullable().optional(),
});

export async function GET(req: NextRequest) {
  const startedAt = Date.now();
  let listFilters: z.infer<typeof listQuerySchema> | null = null;

  try {
    const parsed = listQuerySchema.safeParse(
      Object.fromEntries(req.nextUrl.searchParams.entries()),
    );

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Filtros inválidos" },
        { status: 400 },
      );
    }

    listFilters = parsed.data;
    const supabase = getServiceClient();
    const result = await listCrmPayments(supabase, {
      ...listFilters,
      dateType: listFilters.date_type ?? "payment",
      saeStage: listFilters.sae_stage ?? null,
    });
    const payments = await enrichPaymentsWithLatestInvoiceDate(result.payments);
    let expiredPromiseCount = 0;
    try {
      const organizationId = await resolvePaymentsOrganizationId(
        supabase,
        listFilters.agent_id ?? null,
      );
      if (organizationId) {
        expiredPromiseCount = await countExpiredPaymentPromises(supabase, organizationId);
      }
    } catch (promiseError) {
      console.error(
        "[CRM_PAYMENTS] expired_promise_count_failed",
        promiseError instanceof Error ? promiseError.message : promiseError,
      );
    }
    const durationMs = Date.now() - startedAt;

    console.log("[CRM_PAYMENTS] list_ok", {
      count: payments.length,
      total: result.total,
      limit: result.limit,
      offset: result.offset,
      from: listFilters.from ?? null,
      to: listFilters.to ?? null,
      dateType: listFilters.date_type ?? "payment",
      status: listFilters.status ?? null,
      bank: listFilters.bank ?? null,
      q: listFilters.q ? "[redacted]" : null,
      hasQuery: Boolean(listFilters.q?.trim()),
      durationMs,
    });

    return NextResponse.json({
      ok: true,
      ...result,
      payments,
      expiredPromiseCount,
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Missing environment")) {
      return NextResponse.json(
        { error: "Supabase no está configurado en el servidor" },
        { status: 503 },
      );
    }

    console.error("[CRM_PAYMENTS] list_failed", {
      error: error instanceof Error ? error.message : String(error),
      from: listFilters?.from ?? null,
      to: listFilters?.to ?? null,
      status: listFilters?.status ?? null,
      bank: listFilters?.bank ?? null,
      hasQuery: Boolean(listFilters?.q?.trim()),
      durationMs: Date.now() - startedAt,
    });
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "No se pudieron cargar los pagos",
      },
      { status: 500 },
    );
  }
}

export async function PUT(req: NextRequest) {
  try {
    const json = await req.json();
    const parsed = putPaymentSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ||
            "Datos inválidos para editar el pago",
        },
        { status: 400 },
      );
    }

    const supabase = getServiceClient();
    const updated = await updateCrmPaymentDetails(supabase, {
      id: parsed.data.id,
      client_name: parsed.data.client_name,
      cedula: parsed.data.cedula,
      phone_id: parsed.data.phone_id,
      amount: parsed.data.amount,
      bank: parsed.data.bank,
      transaction_code: parsed.data.transaction_code,
      payment_date: parsed.data.payment_date,
      comment: parsed.data.comment,
      status: parsed.data.status,
      edited_by_agent_id: parsed.data.agent_id,
      sae_account_id: parsed.data.sae_account_id,
      sae_banco: parsed.data.sae_banco,
      sae_numero_cuenta: parsed.data.sae_numero_cuenta,
    });

    let saved = updated;
    try {
      const prepared = await maybePrepareSaePayment(supabase, updated);
      if (prepared) saved = prepared;
    } catch (saeError) {
      console.error(
        "[CRM_PAYMENTS] sae_auto_prepare_failed",
        saeError instanceof Error ? saeError.message : saeError,
      );
    }

    try {
      await grantPromiseForRegisteredPayment(supabase, saved, parsed.data.agent_id);
    } catch (promiseError) {
      console.error(
        "[CRM_PAYMENTS] promise_grant_failed",
        promiseError instanceof Error ? promiseError.message : promiseError,
      );
    }

    const [enriched] = await enrichPaymentsWithLatestInvoiceDate([saved]);

    return NextResponse.json({
      ok: true,
      payment: enriched || saved,
    });
  } catch (error) {
    console.error("[CRM_PAYMENTS] edit_payment_failed", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Error al actualizar el pago",
      },
      { status: 500 },
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const parsed = patchSchema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Datos inválidos" },
        { status: 400 },
      );
    }

    const supabase = getServiceClient();
    const currentPayment = await getCrmPaymentById(supabase, parsed.data.id);

    if (!currentPayment) {
      return NextResponse.json(
        { error: "Pago no encontrado" },
        { status: 404 },
      );
    }

    const isApprovalAction =
      parsed.data.action === "approve" ||
      parsed.data.action === "approve_manual";
    const canReview =
      currentPayment.status === "RECIBIDO" ||
      currentPayment.status === "EN_PROCESO" ||
      currentPayment.status === "ERROR";
    if (!canReview) {
      if (currentPayment.status === "APROBADO" && isApprovalAction) {
        const notice = await deliverPaymentApprovedNotice(supabase, {
          payment: currentPayment,
          conversationId: currentPayment.conversation_id,
        });
        return NextResponse.json({
          ok: true,
          payment: currentPayment,
          already_approved: true,
          client_notified: notice.sent,
          notification_skipped: notice.skipped,
        });
      }

      return NextResponse.json(
        { error: "Este pago ya fue procesado" },
        { status: 409 },
      );
    }

    if (parsed.data.action === "reject") {
      const payment = await rejectCrmPayment(supabase, currentPayment.id);
      await discardPromiseForRejectedPaymentSafe(supabase, currentPayment.id);
      const ownership = await applyPaymentReviewOwnership(supabase, {
        paymentId: currentPayment.id,
        conversationId: payment?.conversation_id ?? currentPayment.conversation_id,
        clientId: payment?.client_id ?? currentPayment.client_id,
        agentId: parsed.data.agent_id,
        action: "reject",
      });

      return NextResponse.json({
        ok: true,
        payment,
        conversation_id: ownership.conversationId,
        assigned: ownership.assigned,
        assigned_agent_id: ownership.agentId,
        assigned_agent_name: ownership.agentName,
        assign_skip_reason: ownership.skipReason,
      });
    }

    if (
      parsed.data.action === "approve" ||
      parsed.data.action === "approve_manual"
    ) {
      if (currentPayment.status === "RECIBIDO") {
        return NextResponse.json(
          { error: "El comprobante aún no tiene todos los datos para aprobarlo" },
          { status: 400 },
        );
      }

      const amount = Number(currentPayment.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        return NextResponse.json(
          {
            error:
              "El comprobante debe tener un monto válido mayor a 0 para aprobarlo",
          },
          { status: 400 },
        );
      }

      const payment = await approveCrmPayment(supabase, {
        payment: currentPayment,
        manualApproval: true,
        manualNote: parsed.data.manual_note,
      });
      await settlePromiseForPaymentSafe(
        supabase,
        payment || currentPayment,
        parsed.data.agent_id,
      );

      const ownership = await applyPaymentReviewOwnership(supabase, {
        paymentId: currentPayment.id,
        conversationId:
          payment?.conversation_id ?? currentPayment.conversation_id,
        clientId: payment?.client_id ?? currentPayment.client_id,
        agentId: parsed.data.agent_id,
        action: "approve",
      });

      const notice = await deliverPaymentApprovedNotice(supabase, {
        payment: payment || currentPayment,
        conversationId:
          ownership.conversationId ?? currentPayment.conversation_id,
      });

      return NextResponse.json({
        ok: true,
        payment,
        manual: true,
        client_notified: notice.sent,
        notification_skipped: notice.skipped,
        conversation_id: ownership.conversationId,
        assigned: ownership.assigned,
        assigned_agent_id: ownership.agentId,
        assigned_agent_name: ownership.agentName,
        assign_skip_reason: ownership.skipReason,
      });
    }

  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Missing environment")) {
      return NextResponse.json(
        { error: "Supabase no está configurado en el servidor" },
        { status: 503 },
      );
    }

    console.error("[CRM_PAYMENTS_API] update_failed", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "No se pudo actualizar el pago",
      },
      { status: 500 },
    );
  }
}
