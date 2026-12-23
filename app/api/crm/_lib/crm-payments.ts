import type { SupabaseClient } from "@supabase/supabase-js";
import {
  CRM_KNOWN_PAYMENT_BANKS,
  buildPaymentBankStats,
  normalizeReceptorBank,
  type CrmPaymentBankStat,
} from "@/app/crm/_lib/payments";
import { roundMoney } from "@/app/crm/_lib/payment-amount-compare";
import { SAE_STAGES, type SaeStage } from "@/lib/sae/contract";
import { findClientsByIdentityQuery } from "@/lib/crm-client-search-lookup";

export const CRM_PAYMENT_STATUSES = [
  "RECIBIDO",
  "EN_PROCESO",
  "APROBADO",
  "RECHAZADO",
  "DUPLICADO",
  "ERROR",
] as const;

export type CrmPaymentStatus = (typeof CRM_PAYMENT_STATUSES)[number];

export const CRM_PAYMENT_SOURCES = [
  "ai",
  "advisor",
  "manual",
  "import",
  "external_api",
] as const;

export type CrmPaymentSource = (typeof CRM_PAYMENT_SOURCES)[number];

export type CrmPayment = {
  id: string;
  client_id: number | null;
  conversation_id: number | null;
  message_id: number | null;
  submitted_by_agent_id: number | null;
  wispro_client_id: string | null;
  client_name: string | null;
  cedula: string | null;
  phone_id: string | null;
  amount: number | null;
  amount_raw: string | null;
  bank: string | null;
  transaction_code: string | null;
  payment_date: string;
  comment: string | null;
  status: CrmPaymentStatus;
  source: CrmPaymentSource;
  external_payment_id: string | null;
  external_api_status: number | null;
  external_response: unknown;
  error_message: string | null;
  receipt_media_url: string | null;
  receipt_metadata: Record<string, unknown>;
  approved_at?: string | null;
  created_at: string;
  updated_at: string;
};

export type RecordCrmPaymentInput = {
  clientId?: number | null;
  conversationId?: number | null;
  messageId?: number | null;
  submittedByAgentId?: number | null;
  wisproClientId?: string | null;
  clientName?: string | null;
  cedula?: string | null;
  phoneId?: string | null;
  amount?: string | number | null;
  bank?: string | null;
  transactionCode?: string | null;
  paymentDate?: string | null;
  comment?: string | null;
  status?: CrmPaymentStatus;
  source?: CrmPaymentSource;
  externalPaymentId?: string | null;
  externalApiStatus?: number | null;
  externalResponse?: unknown;
  errorMessage?: string | null;
  receiptMediaUrl?: string | null;
  receiptMetadata?: Record<string, unknown>;
};

const LOG_PREFIX = "[CRM_PAYMENTS]";

const parseAmount = (value: string | number | null | undefined): number | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0
      ? Math.round((value + Number.EPSILON) * 100) / 100
      : null;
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

const todayInCaracas = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Caracas",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

const extractExternalId = (body: unknown): string | null => {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const row = body as Record<string, unknown>;
  const nested =
    row.data && typeof row.data === "object" && !Array.isArray(row.data)
      ? (row.data as Record<string, unknown>)
      : null;

  const id = nested?.id ?? row.id ?? row.payment_id ?? null;
  const value = String(id || "").trim();
  return value || null;
};

export type ListCrmPaymentsFilters = {
  from?: string | null;
  to?: string | null;
  dateType?: "payment" | "approval" | "updated_at_fallback" | null;
  status?: CrmPaymentStatus | "all" | null;
  saeStage?: SaeStage | "all" | null;
  bank?: string | null;
  q?: string | null;
  matchedClientIds?: number[] | null;
  matchedCedulas?: string[] | null;
  limit?: number;
  offset?: number;
};

export type CrmPaymentStatusCounts = Record<CrmPaymentStatus, number>;

const isIsoDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

const sanitizeSearch = (value: string) =>
  value
    .trim()
    .replace(/[%_,()]/g, " ")
    .replace(/\s+/g, " ")
    .slice(0, 80);

const isCrmPaymentStatus = (value: string): value is CrmPaymentStatus =>
  CRM_PAYMENT_STATUSES.includes(value as CrmPaymentStatus);

const TERMINAL_STATUSES: CrmPaymentStatus[] = ["APROBADO", "RECHAZADO"];

const isTerminalStatus = (status: string | null | undefined) =>
  TERMINAL_STATUSES.includes(status as CrmPaymentStatus);

const mergeMetadata = (
  current: Record<string, unknown> | null | undefined,
  next: Record<string, unknown> | undefined,
) => ({
  ...(current || {}),
  ...(next || {}),
});

const digitsOnly = (value: string | null | undefined) =>
  String(value || "").replace(/\D/g, "") || null;

const trimOrNull = (value: string | null | undefined) => {
  const trimmed = String(value || "").trim();
  return trimmed || null;
};

export const isCrmPaymentReadyForApproval = (payment: {
  status: string;
  cedula: string | null;
  bank: string | null;
  transaction_code: string | null;
  amount: number | null;
}) => {
  if (payment.status !== "EN_PROCESO" && payment.status !== "ERROR") {
    return false;
  }

  // Conciliación SAE: no requiere Wispro.
  return Boolean(
    digitsOnly(payment.cedula) &&
      trimOrNull(payment.bank) &&
      digitsOnly(payment.transaction_code) &&
      Number(payment.amount) > 0,
  );
};

export const isCrmPaymentReadyForManualApproval = (payment: {
  status: string;
  amount: number | null;
}) => {
  if (payment.status !== "EN_PROCESO" && payment.status !== "ERROR") {
    return false;
  }
  const amount = Number(payment.amount);
  return Number.isFinite(amount) && amount > 0;
};

export const getCrmPaymentByMessageId = async (
  supabase: SupabaseClient,
  messageId: number,
) => {
  const { data, error } = await supabase
    .from("crm_payments")
    .select("*")
    .eq("message_id", messageId)
    .maybeSingle<CrmPayment>();

  if (error) {
    throw new Error(error.message);
  }

  return data;
};

export type IntakeCrmReceiptInput = {
  clientId?: number | null;
  conversationId?: number | null;
  messageId: number;
  submittedByAgentId?: number | null;
  clientName?: string | null;
  cedula: string;
  wisproClientId?: string | null;
  phoneId?: string | null;
  receiptMediaUrl?: string | null;
  source?: CrmPaymentSource;
  receiptMetadata?: Record<string, unknown>;
};

export const intakeCrmReceipt = async (
  supabase: SupabaseClient,
  input: IntakeCrmReceiptInput,
): Promise<{ ok: boolean; payment: CrmPayment | null; created: boolean }> => {
  try {
    const cedula = digitsOnly(input.cedula);
    if (!cedula) {
      console.warn(`${LOG_PREFIX} intake_missing_cedula`, {
        messageId: input.messageId,
      });
      return { ok: false, payment: null, created: false };
    }

    const existing = await getCrmPaymentByMessageId(supabase, input.messageId);
    if (existing) {
      return { ok: true, payment: existing, created: false };
    }

    const payload = {
      client_id: input.clientId ?? null,
      conversation_id: input.conversationId ?? null,
      message_id: input.messageId,
      submitted_by_agent_id: input.submittedByAgentId ?? null,
      wispro_client_id: trimOrNull(input.wisproClientId),
      client_name: trimOrNull(input.clientName),
      cedula,
      phone_id: trimOrNull(input.phoneId),
      payment_date: todayInCaracas(),
      status: "RECIBIDO" as CrmPaymentStatus,
      source: input.source || "ai",
      receipt_media_url: input.receiptMediaUrl || null,
      receipt_metadata: input.receiptMetadata || {},
    };

    const { data, error } = await supabase
      .from("crm_payments")
      .insert(payload)
      .select("*")
      .maybeSingle<CrmPayment>();

    if (!error && data) {
      console.log(`${LOG_PREFIX} intake_ok`, {
        id: data.id,
        messageId: input.messageId,
        source: payload.source,
      });
      return { ok: true, payment: data, created: true };
    }

    if (error?.code === "23505") {
      const duplicate = await getCrmPaymentByMessageId(supabase, input.messageId);
      return { ok: true, payment: duplicate, created: false };
    }

    console.error(`${LOG_PREFIX} intake_failed`, {
      message: error?.message,
      code: error?.code ?? null,
      messageId: input.messageId,
    });
    return { ok: false, payment: null, created: false };
  } catch (error) {
    console.error(`${LOG_PREFIX} intake_unexpected`, {
      error: error instanceof Error ? error.message : String(error),
      messageId: input.messageId,
    });
    return { ok: false, payment: null, created: false };
  }
};

export const applyCrmPaymentExtraction = async (
  supabase: SupabaseClient,
  input: RecordCrmPaymentInput & { messageId?: number | null },
): Promise<{ ok: boolean; payment: CrmPayment | null; duplicate: boolean }> => {
  try {
    const amount = parseAmount(input.amount);
    const cedula = digitsOnly(input.cedula);
    const rawBank = trimOrNull(input.bank);
    const bank = normalizeReceptorBank(rawBank) ?? rawBank;
    const rawTx = trimOrNull(input.transactionCode);
    const isAlphanumeric = Boolean(bank && /binance|zelle|paypal/i.test(bank));
    const transactionCode = isAlphanumeric && rawTx
      ? rawTx.replace(/[^a-zA-Z0-9_-]/g, "")
      : digitsOnly(input.transactionCode) || (rawTx ? rawTx.replace(/[^a-zA-Z0-9_-]/g, "") : null);
    const clientName = trimOrNull(input.clientName);

    const existing = input.messageId
      ? await getCrmPaymentByMessageId(supabase, input.messageId)
      : null;

    const nextAmount = amount ?? existing?.amount ?? null;
    const nextCedula = cedula ?? existing?.cedula ?? null;
    const nextBank = bank ?? existing?.bank ?? null;
    const nextTransactionCode =
      transactionCode ?? existing?.transaction_code ?? null;
    const nextClientName = clientName ?? existing?.client_name ?? null;
    const nextWisproId =
      trimOrNull(input.wisproClientId) ?? existing?.wispro_client_id ?? null;
    const complete = Boolean(
      nextAmount &&
        nextCedula &&
        nextBank &&
        nextTransactionCode &&
        nextClientName,
    );

    let nextStatus: CrmPaymentStatus = input.status
      ? input.status
      : complete
        ? "EN_PROCESO"
        : "RECIBIDO";

    if (
      existing &&
      (existing.status === "EN_PROCESO" || existing.status === "ERROR") &&
      nextStatus === "RECIBIDO"
    ) {
      nextStatus = existing.status;
    }

    const patch = {
      client_id: input.clientId ?? existing?.client_id ?? undefined,
      conversation_id:
        input.conversationId ?? existing?.conversation_id ?? undefined,
      submitted_by_agent_id:
        input.submittedByAgentId ?? existing?.submitted_by_agent_id ?? undefined,
      wispro_client_id: nextWisproId ?? undefined,
      client_name: nextClientName,
      cedula: nextCedula,
      phone_id: trimOrNull(input.phoneId) ?? existing?.phone_id ?? undefined,
      amount: nextAmount,
      amount_raw:
        input.amount == null
          ? existing?.amount_raw ?? undefined
          : String(input.amount),
      bank: nextBank,
      transaction_code: nextTransactionCode,
      payment_date:
        input.paymentDate?.slice(0, 10) ||
        existing?.payment_date ||
        todayInCaracas(),
      comment: input.comment?.trim() || existing?.comment || undefined,
      source: input.source || existing?.source,
      external_payment_id:
        input.externalPaymentId ||
        extractExternalId(input.externalResponse) ||
        existing?.external_payment_id ||
        undefined,
      external_api_status:
        input.externalApiStatus ?? existing?.external_api_status ?? undefined,
      external_response:
        input.externalResponse ?? existing?.external_response ?? undefined,
      error_message:
        input.errorMessage === undefined
          ? existing?.error_message ?? undefined
          : input.errorMessage?.trim() || null,
      receipt_media_url:
        input.receiptMediaUrl || existing?.receipt_media_url || undefined,
    };

    if (existing) {
      if (isTerminalStatus(existing.status)) {
        return { ok: true, payment: existing, duplicate: false };
      }

      const { data, error } = await supabase
        .from("crm_payments")
        .update({
          ...patch,
          status: nextStatus,
          receipt_metadata: mergeMetadata(
            existing.receipt_metadata,
            input.receiptMetadata,
          ),
        })
        .eq("id", existing.id)
        .select("*")
        .maybeSingle<CrmPayment>();

      if (error) {
        if (error.code === "23505") {
          return { ok: true, payment: existing, duplicate: true };
        }
        throw new Error(error.message);
      }

      if (!data) return { ok: true, payment: null, duplicate: false };
      const prepared = await finishRegisteredPayment(supabase, data);
      return { ok: true, payment: prepared, duplicate: false };
    }

    return insertCrmPayment(supabase, {
      ...input,
      status: nextStatus,
    });
  } catch (error) {
    console.error(`${LOG_PREFIX} extract_unexpected`, {
      error: error instanceof Error ? error.message : String(error),
      messageId: input.messageId ?? null,
    });
    return { ok: false, payment: null, duplicate: false };
  }
};

export const recordCrmPayment = async (
  supabase: SupabaseClient,
  input: RecordCrmPaymentInput,
): Promise<{ ok: boolean; payment: CrmPayment | null; duplicate: boolean }> => {
  try {
    return await insertCrmPayment(supabase, input);
  } catch (error) {
    console.error(`${LOG_PREFIX} persist_unexpected`, {
      error: error instanceof Error ? error.message : String(error),
    });
    return { ok: false, payment: null, duplicate: false };
  }
};

const insertCrmPayment = async (
  supabase: SupabaseClient,
  input: RecordCrmPaymentInput,
): Promise<{ ok: boolean; payment: CrmPayment | null; duplicate: boolean }> => {
  const amount = parseAmount(input.amount);
  const cedula = digitsOnly(input.cedula);
  const rawBank = trimOrNull(input.bank);
  const bank = normalizeReceptorBank(rawBank) ?? rawBank;
  const transactionCode = digitsOnly(input.transactionCode);
  const clientName = trimOrNull(input.clientName);
  const complete = Boolean(amount && cedula && bank && transactionCode && clientName);

  const payload = {
    client_id: input.clientId ?? null,
    conversation_id: input.conversationId ?? null,
    message_id: input.messageId ?? null,
    submitted_by_agent_id: input.submittedByAgentId ?? null,
    wispro_client_id: input.wisproClientId?.trim() || null,
    client_name: clientName,
    cedula,
    phone_id: input.phoneId?.trim() || null,
    amount,
    amount_raw: input.amount == null ? null : String(input.amount),
    bank,
    transaction_code: transactionCode,
    payment_date: input.paymentDate?.slice(0, 10) || todayInCaracas(),
    comment: input.comment?.trim() || null,
    status: input.status || (complete ? "EN_PROCESO" : "RECIBIDO"),
    source: input.source || "ai",
    external_payment_id:
      input.externalPaymentId || extractExternalId(input.externalResponse),
    external_api_status: input.externalApiStatus ?? null,
    external_response: input.externalResponse ?? null,
    error_message: input.errorMessage?.trim() || null,
    receipt_media_url: input.receiptMediaUrl || null,
    receipt_metadata: input.receiptMetadata || {},
  };

  const { data, error } = await supabase
    .from("crm_payments")
    .insert(payload)
    .select("*")
    .maybeSingle<CrmPayment>();

  if (!error && data) {
    console.log(`${LOG_PREFIX} persist_ok`, {
      id: data.id,
      cedula,
      transactionCode,
      status: data.status,
      conversationId: data.conversation_id,
    });
    const saved = await finishRegisteredPayment(supabase, data);
    return { ok: true, payment: saved, duplicate: false };
  }

  if (error?.code === "23505") {
    console.warn(`${LOG_PREFIX} persist_duplicate`, {
      cedula,
      bank,
      transactionCode,
    });
    return { ok: true, payment: null, duplicate: true };
  }

  console.error(`${LOG_PREFIX} persist_failed`, {
    message: error?.message,
    code: error?.code ?? null,
    cedula,
    transactionCode,
  });
  return { ok: false, payment: null, duplicate: false };
};

export const applyListFilters = <T>(
  query: T,
  filters: ListCrmPaymentsFilters,
  options: { includeStatus: boolean },
): T => {
  let next = query as {
    gte: (column: string, value: string) => typeof next;
    lte: (column: string, value: string) => typeof next;
    eq: (column: string, value: string) => typeof next;
    or: (filters: string) => typeof next;
    not: (column: string, operator: string, value: null) => typeof next;
    filter: (column: string, operator: string, value: string | null) => typeof next;
  };

  const search = filters.q ? sanitizeSearch(filters.q) : "";
  const hasSearch = Boolean(search);

  // When searching, search across all clients regardless of the date filter
  if (!hasSearch) {
    if (filters.dateType === "approval") {
      if (filters.from && isIsoDate(filters.from)) {
        next = next.gte("approved_at", `${filters.from}T00:00:00.000-04:00`);
      }
      if (filters.to && isIsoDate(filters.to)) {
        next = next.lte("approved_at", `${filters.to}T23:59:59.999-04:00`);
      }
    } else if (filters.dateType === "updated_at_fallback") {
      if (filters.from && isIsoDate(filters.from)) {
        next = next.gte("updated_at", `${filters.from}T00:00:00.000-04:00`);
      }
      if (filters.to && isIsoDate(filters.to)) {
        next = next.lte("updated_at", `${filters.to}T23:59:59.999-04:00`);
      }
    } else {
      if (filters.from && isIsoDate(filters.from)) {
        next = next.gte("payment_date", filters.from);
      }
      if (filters.to && isIsoDate(filters.to)) {
        next = next.lte("payment_date", filters.to);
      }
    }
  }

  if (options.includeStatus && filters.status && isCrmPaymentStatus(filters.status)) {
    next = next.eq("status", filters.status);
  } else if (
    options.includeStatus &&
    filters.dateType === "approval" &&
    (!filters.status || filters.status === "all")
  ) {
    next = next.eq("status", "APROBADO");
  }
  if (filters.bank?.trim()) {
    next = next.eq("bank", filters.bank.trim());
  }

  next = applySaeStageFilter(next, filters.saeStage);

  if (search) {
    const digits = search.replace(/\D/g, "");
    const clauses = [
      `cedula.ilike.%${search}%`,
      `client_name.ilike.%${search}%`,
      `transaction_code.ilike.%${search}%`,
    ];
    if (digits && digits !== search && digits.length >= 4) {
      clauses.push(`cedula.ilike.%${digits}%`, `transaction_code.ilike.%${digits}%`);
    }
    const clientIds = (filters.matchedClientIds || []).filter(
      (id) => Number.isInteger(id) && id > 0,
    );
    if (clientIds.length) {
      clauses.push(`client_id.in.(${clientIds.join(",")})`);
    }
    for (const cedula of filters.matchedCedulas || []) {
      const digitsCedula = digitsOnly(cedula);
      if (digitsCedula) clauses.push(`cedula.eq.${digitsCedula}`);
    }
    next = next.or([...new Set(clauses)].join(","));
  }

  return next as T;
};

const prepareReadyPaymentForSae = async (
  supabase: SupabaseClient,
  payment: CrmPayment,
) => {
  const ready = Boolean(
    payment.amount && payment.cedula && payment.bank && payment.transaction_code,
  );
  if (!ready) return payment;

  try {
    const { maybePrepareSaePayment } = await import("@/lib/sae/auto-register");
    return (await maybePrepareSaePayment(supabase, payment)) || payment;
  } catch (saeError) {
    console.error(
      `${LOG_PREFIX} sae_auto_prepare_failed`,
      saeError instanceof Error ? saeError.message : saeError,
    );
    return payment;
  }
};

const finishRegisteredPayment = async (
  supabase: SupabaseClient,
  payment: CrmPayment,
) => {
  const prepared = await prepareReadyPaymentForSae(supabase, payment);
  try {
    const { grantPromiseForRegisteredPayment } = await import(
      "@/lib/smartolt/payment-promise"
    );
    await grantPromiseForRegisteredPayment(supabase, prepared);
  } catch (promiseError) {
    console.error(
      `${LOG_PREFIX} promise_grant_failed`,
      promiseError instanceof Error ? promiseError.message : promiseError,
    );
  }
  return prepared;
};

const applySaeStageFilter = <
  T extends {
    not: (column: string, operator: string, value: null) => T;
    filter: (column: string, operator: string, value: string | null) => T;
  },
>(
  query: T,
  stage: SaeStage | "all" | null | undefined,
) => {
  if (!stage || stage === "all" || !SAE_STAGES.includes(stage)) return query;
  if (stage === "conciliada") {
    return query.not("receipt_metadata->>sae_conciliado_at", "is", null);
  }
  if (stage === "registrada") {
    return query
      .not("receipt_metadata->>sae_registro_at", "is", null)
      .filter("receipt_metadata->>sae_conciliado_at", "is", null);
  }
  if (stage === "pendiente_conciliar") {
    return query
      .filter("receipt_metadata->>sae_registro_at", "is", null)
      .filter("receipt_metadata->>sae_conciliado_at", "is", null)
      .filter("receipt_metadata->>sae_stage", "eq", "pendiente_conciliar");
  }
  return query
    .filter("receipt_metadata->>sae_registro_at", "is", null)
    .filter("receipt_metadata->>sae_conciliado_at", "is", null)
    .filter("receipt_metadata->>sae_stage", "eq", stage);
};

const emptyStatusCounts = (): CrmPaymentStatusCounts => ({
  RECIBIDO: 0,
  EN_PROCESO: 0,
  APROBADO: 0,
  RECHAZADO: 0,
  DUPLICADO: 0,
  ERROR: 0,
});

const withClientIdentityMatches = async (
  supabase: SupabaseClient,
  filters: ListCrmPaymentsFilters,
): Promise<ListCrmPaymentsFilters> => {
  const search = filters.q ? sanitizeSearch(filters.q) : "";
  if (!search) return filters;

  try {
    const matches = await findClientsByIdentityQuery(supabase, search);
    return {
      ...filters,
      matchedClientIds: matches.map((row) => row.id),
      matchedCedulas: matches
        .map((row) => digitsOnly(row.cedula))
        .filter((value): value is string => Boolean(value)),
    };
  } catch (error) {
    console.error("[CRM_PAYMENTS] client identity lookup failed", error);
    return filters;
  }
};

export const listCrmPayments = async (
  supabase: SupabaseClient,
  filters: ListCrmPaymentsFilters,
) => {
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 2000);
  const offset = Math.max(filters.offset ?? 0, 0);
  const resolvedFilters = await withClientIdentityMatches(supabase, filters);

  const listQuery = applyListFilters(
    supabase.from("crm_payments").select("*", { count: "exact" }),
    resolvedFilters,
    { includeStatus: true },
  );

  const banksQuery = supabase
    .from("crm_payments")
    .select("bank")
    .order("bank", { ascending: true })
    .limit(200);

  // Bank statistics aggregate across the filtered date range and search query
  const bankStatsQuery = applyListFilters(
    supabase.from("crm_payments").select("bank, amount, status").limit(2000),
    { ...resolvedFilters, bank: undefined },
    { includeStatus: false },
  );

  const countQueries = CRM_PAYMENT_STATUSES.map((status) =>
    applyListFilters(
      supabase.from("crm_payments").select("id", { count: "exact", head: true }),
      { ...resolvedFilters, status },
      { includeStatus: true },
    ),
  );

  const orderColumn =
    resolvedFilters.dateType === "approval" ? "approved_at" : "created_at";

  let [listResult, banksResult, bankStatsResult, ...countResults] = await Promise.all([
    listQuery
      .order(orderColumn, { ascending: false, nullsFirst: false })
      .range(offset, offset + limit - 1),
    banksQuery,
    bankStatsQuery,
    ...countQueries,
  ]);

  if (
    listResult.error &&
    resolvedFilters.dateType === "approval" &&
    listResult.error.message.includes("approved_at")
  ) {
    console.warn(
      "[CRM_PAYMENTS] approved_at column unavailable, using updated_at fallback",
    );
    const fallbackFilters: ListCrmPaymentsFilters = {
      ...resolvedFilters,
      dateType: "updated_at_fallback",
      status: resolvedFilters.status || "APROBADO",
    };
    const fallbackListQuery = applyListFilters(
      supabase.from("crm_payments").select("*", { count: "exact" }),
      fallbackFilters,
      { includeStatus: true },
    );
    const fallbackBankStatsQuery = applyListFilters(
      supabase.from("crm_payments").select("bank, amount, status").limit(2000),
      { ...fallbackFilters, bank: undefined },
      { includeStatus: false },
    );
    const fallbackCountQueries = CRM_PAYMENT_STATUSES.map((status) =>
      applyListFilters(
        supabase.from("crm_payments").select("id", { count: "exact", head: true }),
        { ...fallbackFilters, status },
        { includeStatus: true },
      ),
    );
    [listResult, bankStatsResult, ...countResults] = await Promise.all([
      fallbackListQuery
        .order("updated_at", { ascending: false })
        .range(offset, offset + limit - 1),
      fallbackBankStatsQuery,
      ...fallbackCountQueries,
    ]);
  }

  if (listResult.error) {
    throw new Error(listResult.error.message);
  }

  const counts = emptyStatusCounts();
  CRM_PAYMENT_STATUSES.forEach((status, index) => {
    const result = countResults[index];
    counts[status] = result?.error ? 0 : (result?.count ?? 0);
  });

  const rawBankStatsRows = (bankStatsResult?.data || []) as Array<{
    bank: string | null;
    amount: number | null;
    status: CrmPaymentStatus;
  }>;

  const bankStats: CrmPaymentBankStat[] = buildPaymentBankStats(rawBankStatsRows);

  const banks = Array.from(
    new Set([
      ...CRM_KNOWN_PAYMENT_BANKS,
      ...bankStats.map((s) => s.bank),
      ...(banksResult.data || [])
        .map(
          (row) =>
            normalizeReceptorBank((row as { bank?: string }).bank) ||
            String((row as { bank?: string }).bank || "").trim(),
        )
        .filter((b) => b && !/venezuela|bdv/i.test(b)),
    ]),
  ).filter((b) => !/venezuela|bdv/i.test(b));

  return {
    payments: (listResult.data || []) as CrmPayment[],
    total: listResult.count ?? (listResult.data || []).length,
    counts,
    banks,
    bankStats,
    limit,
    offset,
  };
};

const REVIEWABLE_STATUSES: CrmPaymentStatus[] = [
  "EN_PROCESO",
  "APROBADO",
  "RECHAZADO",
];

export const isReviewablePaymentStatus = (
  value: string,
): value is CrmPaymentStatus =>
  REVIEWABLE_STATUSES.includes(value as CrmPaymentStatus);

export const updateCrmPaymentStatus = async (
  supabase: SupabaseClient,
  input: { id: string; status: CrmPaymentStatus },
) => {
  if (!isReviewablePaymentStatus(input.status)) {
    throw new Error("Estado de pago no permitido");
  }

  const patch: Record<string, unknown> = {
    status: input.status,
    approved_at: input.status === "APROBADO" ? new Date().toISOString() : null,
  };

  const { data, error } = await supabase
    .from("crm_payments")
    .update(patch)
    .eq("id", input.id)
    .select("*")
    .maybeSingle<CrmPayment>();

  if (error) {
    throw new Error(error.message);
  }

  return data;
};

export const getCrmPaymentById = async (
  supabase: SupabaseClient,
  id: string,
) => {
  const { data, error } = await supabase
    .from("crm_payments")
    .select("*")
    .eq("id", id)
    .maybeSingle<CrmPayment>();

  if (error) {
    throw new Error(error.message);
  }

  return data;
};

export type UpdateCrmPaymentDetailsInput = {
  id: string;
  client_name?: string | null;
  cedula?: string | null;
  phone_id?: string | null;
  amount?: number | null;
  bank?: string | null;
  transaction_code?: string | null;
  payment_date?: string | null;
  comment?: string | null;
  status?: CrmPaymentStatus;
  edited_by_agent_id?: number | null;
  sae_account_id?: string | null;
  sae_banco?: string | null;
  sae_numero_cuenta?: string | null;
};

export const updateCrmPaymentDetails = async (
  supabase: SupabaseClient,
  input: UpdateCrmPaymentDetailsInput,
): Promise<CrmPayment> => {
  const existing = await getCrmPaymentById(supabase, input.id);
  if (!existing) {
    throw new Error("Pago no encontrado");
  }

  const patch: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (input.client_name !== undefined) {
    patch.client_name = input.client_name ? input.client_name.trim() : null;
  }
  if (input.cedula !== undefined) {
    patch.cedula = input.cedula ? input.cedula.trim() : null;
  }
  if (input.phone_id !== undefined) {
    patch.phone_id = input.phone_id ? input.phone_id.trim() : null;
  }
  if (input.amount !== undefined) {
    const numericAmount =
      input.amount !== null && Number.isFinite(input.amount)
        ? roundMoney(input.amount)
        : null;
    patch.amount = numericAmount;
    patch.amount_raw = numericAmount !== null ? String(numericAmount) : null;
  }
  if (input.bank !== undefined) {
    patch.bank = input.bank
      ? normalizeReceptorBank(input.bank) || input.bank.trim()
      : null;
  }
  if (input.transaction_code !== undefined) {
    patch.transaction_code = input.transaction_code
      ? input.transaction_code.trim()
      : null;
  }
  if (input.payment_date !== undefined) {
    patch.payment_date = input.payment_date
      ? input.payment_date.trim()
      : existing.payment_date;
  }
  if (input.comment !== undefined) {
    patch.comment = input.comment ? input.comment.trim() : null;
  }

  if (input.status !== undefined) {
    patch.status = input.status;
    if (input.status === "APROBADO" && !existing.approved_at) {
      patch.approved_at = new Date().toISOString();
    }
  }

  const existingMeta =
    existing.receipt_metadata && typeof existing.receipt_metadata === "object"
      ? existing.receipt_metadata
      : {};

  patch.receipt_metadata = {
    ...existingMeta,
    last_edited_at: new Date().toISOString(),
    ...(input.edited_by_agent_id
      ? { last_edited_by_agent_id: input.edited_by_agent_id }
      : {}),
    ...(input.sae_account_id
      ? {
          sae_id_cuba: input.sae_account_id.trim(),
          sae_banco: input.sae_banco?.trim() || null,
          sae_numero_cuenta: input.sae_numero_cuenta?.trim() || null,
          sae_registro_error: null,
          sae_prepare_error: null,
          ...(!existingMeta.sae_registro_at && !existingMeta.sae_conciliado_at
            ? { sae_stage: "pendiente_conciliar" }
            : {}),
        }
      : {}),
  };

  const { data, error } = await supabase
    .from("crm_payments")
    .update(patch)
    .eq("id", input.id)
    .select("*")
    .single<CrmPayment>();

  if (error || !data) {
    throw new Error(error?.message || "No se pudo actualizar el pago");
  }

  return data;
};

export const approveCrmPayment = async (
  supabase: SupabaseClient,
  input: {
    payment: CrmPayment;
    manualApproval?: boolean;
    manualNote?: string;
  },
) => {
  const approvedAt = new Date().toISOString();
  const nextMetadata: Record<string, unknown> = {
    ...(input.payment.receipt_metadata || {}),
    approved_at: approvedAt,
  };

  if (input.manualApproval) {
    nextMetadata.manual_approval = true;
    nextMetadata.manual_approved_at = approvedAt;
    if (input.manualNote?.trim()) {
      nextMetadata.manual_note = input.manualNote.trim();
    }
  }

  const { data, error } = await supabase
    .from("crm_payments")
    .update({
      status: "APROBADO",
      approved_at: approvedAt,
      error_message: null,
      receipt_metadata: nextMetadata,
      updated_at: approvedAt,
    })
    .eq("id", input.payment.id)
    .select("*")
    .maybeSingle<CrmPayment>();

  if (error) {
    throw new Error(error.message);
  }

  return data;
};

export const rejectCrmPayment = async (
  supabase: SupabaseClient,
  paymentId: string,
) => {
  const { data, error } = await supabase
    .from("crm_payments")
    .update({
      status: "RECHAZADO",
      approved_at: null,
      error_message: null,
    })
    .eq("id", paymentId)
    .select("*")
    .maybeSingle<CrmPayment>();

  if (error) {
    throw new Error(error.message);
  }

  return data;
};

export const markCrmPaymentApprovalError = async (
  supabase: SupabaseClient,
  input: {
    paymentId: string;
    message: string;
  },
) => {
  const { data, error } = await supabase
    .from("crm_payments")
    .update({
      status: "ERROR",
      approved_at: null,
      error_message: input.message,
    })
    .eq("id", input.paymentId)
    .select("*")
    .maybeSingle<CrmPayment>();

  if (error) {
    throw new Error(error.message);
  }

  return data;
};
