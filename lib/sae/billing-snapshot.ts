import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClientAccountStatus } from "@/app/crm/_lib/types";
import {
  asRecord,
  buildSaePlanLabel,
  digitsOnly,
  isSaeImportFranchise,
  parseSaeMoney,
  pickSaePerson,
  readAbonado,
  readSaeServices,
  SAE_IMPORT_FRANCHISE,
  saeContractStatus,
} from "./contract";
import { saeRequest, searchSaeAbonados } from "./http";
import { loadSaeCredentials } from "./store";

/** Una foto de facturación más vieja que esto no se le muestra a la IA. */
export const BILLING_TTL_MS = 15 * 60 * 1000;

/** Sin respuesta del bot en este lapso, el siguiente mensaje abre conversación. */
export const CONVERSATION_START_GAP_MS = 6 * 60 * 60 * 1000;

const SAE_READ_TIMEOUT_MS = 8_000;

export type BillingInvoice = {
  numero: string | null;
  fecha: string | null;
  monto: number | null;
  estado: string | null;
};

export type BillingContractStatus = "Activo" | "Suspendido" | "Inactivo";

export type BillingSnapshot = {
  source: "sae";
  confirmed: boolean;
  debt: number | null;
  hasDebt: boolean;
  /** Saldo en cero, facturas leídas y ninguna pendiente. Solo entonces se puede decir que está al día. */
  clear: boolean;
  paymentInReview: boolean;
  invoicesConfirmed: boolean;
  account: Extract<ClientAccountStatus, "Con deuda" | "Al día" | "Suspendido"> | null;
  pendingInvoice: BillingInvoice | null;
  serviceSuspended: boolean | null;
  calculatedAt: string;
  abonadoId: string | null;
  contractStatus: BillingContractStatus | null;
  contractStatusRaw: string | null;
  profileConfirmed: boolean;
  planName: string | null;
  planConfirmed: boolean;
  clientName: string | null;
  zone: string | null;
};

export type BillingSessionMessage = {
  type?: string | null;
  sender_type?: string | null;
  created_at?: string | null;
  metadata?: Record<string, unknown> | null;
};

const roundMoney = (value: number) =>
  Math.round((value + Number.EPSILON) * 100) / 100;

const textOrNull = (value: unknown) => {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text || null;
};

export const readBillingMoney = (value: unknown): number | null => {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return roundMoney(value);
  }
  if (typeof value !== "string") return null;
  const positive = parseSaeMoney(value);
  if (positive != null) return positive;

  let raw = value.trim();
  if (!raw) return null;
  if (raw.includes(",") && raw.includes(".")) {
    raw = raw.replace(/\./g, "").replace(",", ".");
  } else if (raw.includes(",")) {
    raw = raw.replace(",", ".");
  }
  const parsed = Number.parseFloat(raw.replace(/[^\d.-]/g, ""));
  if (!Number.isFinite(parsed)) return null;
  return roundMoney(parsed);
};

const sumPositiveMoney = (value: unknown) => {
  const record = asRecord(value);
  if (!record) return null;
  let sum = 0;
  for (const item of Object.values(record)) {
    const money = readBillingMoney(item);
    if (money != null && money > 0) sum += money;
  }
  return roundMoney(sum);
};

const normalizeStatus = (estado: string) =>
  estado.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

export const isSettledInvoiceStatus = (estado: string | null | undefined) => {
  const value = normalizeStatus(String(estado || "").trim());
  if (!value) return false;
  return /pagad|anulad|cancelad|saldad|condonad/.test(value);
};

export const isOpenInvoiceStatus = (estado: string | null | undefined) => {
  const value = String(estado || "").trim();
  if (!value) return false;
  return !isSettledInvoiceStatus(value);
};

export const readBillingInvoice = (raw: unknown): BillingInvoice | null => {
  const row = asRecord(raw);
  if (!row) return null;
  const numero =
    textOrNull(row.numeroDocumento) ||
    textOrNull(row.numero) ||
    textOrNull(row.documentoId);
  const fecha = textOrNull(row.fechaDocumento) || textOrNull(row.fecha);
  const estado = textOrNull(row.estadoDocumento) || textOrNull(row.estado);
  const monto = readBillingMoney(row.monto ?? row.saldo ?? row.total);
  if (!numero && !fecha && !estado && monto == null) return null;
  return { numero, fecha, monto, estado };
};

export const readInvoiceList = (payload: unknown): BillingInvoice[] => {
  const root = asRecord(payload);
  const data = root && "data" in root ? root.data : payload;
  if (!Array.isArray(data)) return [];
  return data
    .map((row) => readBillingInvoice(row))
    .filter((invoice): invoice is BillingInvoice => invoice !== null);
};

export const readSaldoBilling = (payload: unknown) => {
  const root = asRecord(payload);
  const data = asRecord(root?.data) || root;
  if (!data) {
    return {
      saldoActual: null as number | null,
      montoPendienteConciliar: null as number | null,
      categoryDebt: null as number | null,
      contractStatus: null as string | null,
      ultimaFactura: null as BillingInvoice | null,
    };
  }

  return {
    saldoActual: readBillingMoney(data.saldoActual),
    montoPendienteConciliar: readBillingMoney(data.montoPendienteConciliar),
    categoryDebt: sumPositiveMoney(data.deudaPorCategoria),
    contractStatus: textOrNull(data.estadoContrato) || textOrNull(data.estado),
    ultimaFactura: readBillingInvoice(data.ultimaFactura),
  };
};

const dedupeInvoices = (invoices: BillingInvoice[]) => {
  const seen = new Set<string>();
  const unique: BillingInvoice[] = [];
  for (const invoice of invoices) {
    const key = `${invoice.numero || ""}|${invoice.fecha || ""}|${invoice.monto ?? ""}|${invoice.estado || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(invoice);
  }
  return unique;
};

const pickPendingInvoice = (invoices: BillingInvoice[]) => {
  if (!invoices.length) return null;
  return [...invoices].sort((left, right) => {
    const leftTime = Date.parse(left.fecha || "") || 0;
    const rightTime = Date.parse(right.fecha || "") || 0;
    if (rightTime !== leftTime) return rightTime - leftTime;
    return (right.monto || 0) - (left.monto || 0);
  })[0];
};

/**
 * El estado del contrato (`activo`) no es estado de cuenta.
 * Hay deuda si el saldo, la deuda por categoría o una factura no pagada es mayor a cero.
 */
export const buildBillingSnapshot = (input: {
  saldoActual: number | null;
  montoPendienteConciliar: number | null;
  categoryDebt: number | null;
  contractStatus: string | null;
  invoices: BillingInvoice[];
  invoicesConfirmed: boolean;
  abonadoId?: string | null;
  calculatedAt?: string;
  profileConfirmed?: boolean;
  planName?: string | null;
  planConfirmed?: boolean;
  clientName?: string | null;
  zone?: string | null;
}): BillingSnapshot => {
  const invoices = dedupeInvoices(input.invoices);
  const open = invoices.filter((invoice) => isOpenInvoiceStatus(invoice.estado));
  const unclassified = invoices.filter((invoice) => !String(invoice.estado || "").trim());
  const invoiceSum = roundMoney(
    open.reduce(
      (sum, invoice) =>
        sum + (invoice.monto != null && invoice.monto > 0 ? invoice.monto : 0),
      0,
    ),
  );
  const saldoDue =
    input.saldoActual != null && input.saldoActual > 0 ? input.saldoActual : 0;
  const categoryDue =
    input.categoryDebt != null && input.categoryDebt > 0 ? input.categoryDebt : 0;
  const debt = roundMoney(Math.max(saldoDue, invoiceSum, categoryDue));
  const hasDebt = debt > 0 || open.length > 0;
  const paymentInReview = (input.montoPendienteConciliar || 0) > 0;
  const mappedContractStatus = saeContractStatus(input.contractStatus);
  const serviceSuspended = mappedContractStatus === "Suspendido";
  const clear =
    input.saldoActual != null &&
    input.saldoActual <= 0 &&
    input.invoicesConfirmed &&
    open.length === 0 &&
    unclassified.length === 0 &&
    categoryDue === 0 &&
    !paymentInReview;
  const account: BillingSnapshot["account"] = hasDebt
    ? "Con deuda"
    : serviceSuspended
      ? "Suspendido"
      : clear
        ? "Al día"
        : null;

  return {
    source: "sae",
    confirmed: true,
    debt: hasDebt ? debt : clear ? 0 : input.saldoActual,
    hasDebt,
    clear,
    paymentInReview,
    invoicesConfirmed: input.invoicesConfirmed,
    account,
    pendingInvoice: pickPendingInvoice(open),
    serviceSuspended,
    calculatedAt: input.calculatedAt || new Date().toISOString(),
    abonadoId: input.abonadoId?.trim() || null,
    contractStatus: mappedContractStatus,
    contractStatusRaw: textOrNull(input.contractStatus),
    profileConfirmed: input.profileConfirmed === true,
    planName: textOrNull(input.planName),
    planConfirmed: input.planConfirmed === true,
    clientName: textOrNull(input.clientName),
    zone: textOrNull(input.zone),
  };
};

export const unconfirmedBillingSnapshot = (
  calculatedAt = new Date().toISOString(),
  profile?: Partial<
    Pick<
      BillingSnapshot,
      | "abonadoId"
      | "contractStatus"
      | "contractStatusRaw"
      | "profileConfirmed"
      | "planName"
      | "planConfirmed"
      | "clientName"
      | "zone"
      | "serviceSuspended"
    >
  >,
): BillingSnapshot => ({
  source: "sae",
  confirmed: false,
  debt: null,
  hasDebt: false,
  clear: false,
  paymentInReview: false,
  invoicesConfirmed: false,
  account: null,
  pendingInvoice: null,
  serviceSuspended: profile?.serviceSuspended ?? null,
  calculatedAt,
  abonadoId: profile?.abonadoId ?? null,
  contractStatus: profile?.contractStatus ?? null,
  contractStatusRaw: profile?.contractStatusRaw ?? null,
  profileConfirmed: profile?.profileConfirmed === true,
  planName: profile?.planName ?? null,
  planConfirmed: profile?.planConfirmed === true,
  clientName: profile?.clientName ?? null,
  zone: profile?.zone ?? null,
});

export const formatPendingInvoiceLabel = (invoice: BillingInvoice | null) => {
  if (!invoice) return "no";
  const monto =
    invoice.monto != null && invoice.monto > 0
      ? `USD ${invoice.monto.toFixed(2)}`
      : "monto no indicado";
  return `sí · ${invoice.numero ? `#${invoice.numero}` : "s/n"} · ${invoice.fecha || "sin fecha"} · ${monto} · ${invoice.estado || "pendiente"}`;
};

export const quoteableDebtUsd = (snapshot: BillingSnapshot | null) => {
  if (!snapshot?.confirmed) return null;
  if (snapshot.hasDebt && snapshot.debt != null && snapshot.debt > 0) {
    return snapshot.debt;
  }
  if (snapshot.clear) return 0;
  return null;
};

export const buildBillingIdentityLines = (input: {
  recognized: boolean;
  conversationStart: boolean;
  snapshot: BillingSnapshot | null;
  debtUsdLabel: string;
  debtBsLabel: string;
  bcvRateLabel: string;
}) => {
  if (!input.recognized) {
    return [
      "- cliente_reconocido: no",
      "- facturacion_fuente: no_aplica",
      "- estado_cuenta_crm: no_reconocido",
      "- deuda_usd_crm: no_confirmada",
      "- deuda_bs_crm: no_confirmada",
      "- factura_pendiente: no_confirmada",
      input.conversationStart
        ? "- saludo: Primer mensaje y este WhatsApp no está vinculado. Saluda en una frase y pide la cédula (solo números) para identificarlo. No escales todavía."
        : "- identificacion: Este chat sigue sin ficha. Si aún no tienes la cédula, pídela antes de resolver el caso. Si ya la envió, llama lookup_sae_by_cedula.",
      "- deuda_quote_rule: No hay ficha SAE para este WhatsApp. Prohibido informar saldo, deuda o decir que está al día. Identifica primero: si el mensaje trae cédula, llama lookup_sae_by_cedula de inmediato; si no, pídela. Un comprobante de pago también pide la cédula y sigue submit_payment_receipt. Si lookup no encuentra al abonado, no insistas con la misma cédula: reúne el motivo y los datos del caso y llama escalate_to_human con ese resumen (category=support si es falla técnica, si no category=general) para que lo tome un asesor. Si se niega a dar la cédula o pide un asesor, igual reúne el motivo y escala.",
    ].filter((line): line is string => Boolean(line));
  }

  const lines = [
    "- cliente_reconocido: sí",
    input.conversationStart
      ? "- saludo: Primer mensaje de esta conversación. Saluda usando nombre_crm. No vuelvas a pedir la cédula."
      : null,
  ];

  const snapshot = input.snapshot;
  if (!snapshot?.confirmed) {
    lines.push(
      "- facturacion_fuente: no_confirmada",
      "- estado_cuenta_crm: no_confirmada",
      `- estado_contrato_crm: ${snapshot?.contractStatus || "no_confirmado"}`,
      "- deuda_usd_crm: no_confirmada",
      "- deuda_bs_crm: no_confirmada",
      "- factura_pendiente: no_confirmada",
      "- deuda_quote_rule: SAE no confirmó la factura en este turno. Prohibido decir que no debe, que está al día o que no tiene factura pendiente. Si pregunta saldo, deuda, factura o estado de la conexión, di que no puedes confirmarlo ahora y llama escalate_to_human.",
    );
    return lines.filter((line): line is string => Boolean(line));
  }

  const pendingLabel = snapshot.invoicesConfirmed
    ? formatPendingInvoiceLabel(snapshot.pendingInvoice)
    : snapshot.pendingInvoice
      ? formatPendingInvoiceLabel(snapshot.pendingInvoice)
      : "no_confirmada";

  lines.push(
    "- facturacion_fuente: sae_en_vivo",
    `- estado_cuenta_crm: ${snapshot.account || "no_confirmada"}`,
    `- estado_contrato_crm: ${snapshot.contractStatus || "no_confirmado"}`,
    `- deuda_usd_crm: ${snapshot.hasDebt || snapshot.clear ? input.debtUsdLabel : "no_confirmada"}`,
    `- deuda_bs_crm: ${snapshot.hasDebt && snapshot.debt != null && snapshot.debt > 0 ? input.debtBsLabel : "no_confirmada"}`,
    `- tasa_bcv_crm: ${snapshot.hasDebt && snapshot.debt != null && snapshot.debt > 0 ? input.bcvRateLabel : "N/D"}`,
    `- factura_pendiente: ${pendingLabel}`,
    `- pago_en_revision: ${snapshot.paymentInReview ? "sí" : "no"}`,
    `- service_suspended: ${snapshot.serviceSuspended ? "sí" : "no"}`,
  );

  if (snapshot.hasDebt) {
    lines.push(
      "- deuda_quote_rule: Hay deuda o factura pendiente. Copia deuda_usd_crm, deuda_bs_crm y factura_pendiente tal cual. Prohibido decir que no debe, que está al día o que no tiene factura.",
    );
  } else if (snapshot.clear) {
    lines.push(
      "- deuda_quote_rule: SAE confirmó saldo en cero y ninguna factura pendiente. Solo en este caso puedes decir que está al día. Copia los montos tal cual. Prohibido convertir USD a Bs.",
    );
  } else if (snapshot.paymentInReview) {
    lines.push(
      "- deuda_quote_rule: Hay un pago pendiente de conciliar. Prohibido decir que está al día o que el pago ya fue aprobado. Di que el pago está en revisión.",
    );
  } else {
    lines.push(
      "- deuda_quote_rule: No se pudo confirmar que no existan facturas pendientes. Prohibido decir que está al día. Si insiste en el saldo, llama escalate_to_human.",
    );
  }

  return lines.filter((line): line is string => Boolean(line));
};

export const billingToolHint = (snapshot: BillingSnapshot | null) => {
  if (!snapshot?.confirmed) {
    return "SAE no confirmó la factura. No digas que está al día ni que no debe. Si pide el saldo, escalate_to_human.";
  }
  if (snapshot.hasDebt) {
    const invoice = formatPendingInvoiceLabel(snapshot.pendingInvoice);
    return `Hay deuda o factura pendiente (${invoice}). Informa debt_usd_formatted y la factura. Prohibido decir que no debe o que está al día.`;
  }
  if (snapshot.clear) {
    return "SAE confirmó saldo en cero y sin factura pendiente. Puedes decir que está al día.";
  }
  if (snapshot.paymentInReview) {
    return "Hay un pago en revisión. No digas que está al día ni que el pago ya fue aprobado.";
  }
  return "No se confirmaron las facturas. No digas que está al día. Si pide el saldo, escalate_to_human.";
};

const isClientMessage = (message: BillingSessionMessage) =>
  message.type === "in" || message.sender_type === "client";

const isAckOutbound = (message: BillingSessionMessage) => {
  const metadata =
    message.metadata && typeof message.metadata === "object"
      ? message.metadata
      : null;
  return (
    message.type === "out" &&
    (metadata?.ai_ack === true || metadata?.ai_recovery === "ack")
  );
};

export const isConversationStart = (
  messages: BillingSessionMessage[],
  now = Date.now(),
) => {
  let latestTs = Number.NaN;
  for (const message of messages) {
    if (isClientMessage(message) || message.type !== "out" || isAckOutbound(message)) {
      continue;
    }
    const ts = Date.parse(message.created_at || "");
    if (!Number.isFinite(ts)) continue;
    if (!Number.isFinite(latestTs) || ts >= latestTs) latestTs = ts;
  }
  if (!Number.isFinite(latestTs)) return true;
  return now - latestTs >= CONVERSATION_START_GAP_MS;
};

export const isBillingSnapshotFresh = (
  calculatedAt: string | null | undefined,
  now = Date.now(),
) => {
  const ts = Date.parse(calculatedAt || "");
  if (!Number.isFinite(ts)) return false;
  return now - ts >= 0 && now - ts < BILLING_TTL_MS;
};

export const shouldRefreshClientBilling = (input: {
  messages: BillingSessionMessage[];
  calculatedAt?: string | null;
  now?: number;
}) => {
  const now = input.now ?? Date.now();
  if (isConversationStart(input.messages, now)) return true;
  return !isBillingSnapshotFresh(input.calculatedAt, now);
};

const snapshotFromStored = (
  parsed: Record<string, unknown>,
): BillingSnapshot | null => {
  if (parsed.source !== "sae" || parsed.facturacionConfirmada === false) return null;
  if (typeof parsed.calculatedAt !== "string" || !parsed.calculatedAt.trim()) return null;
  const debt = readBillingMoney(parsed.debt);
  const hasDebt = parsed.hasDebt === true;
  const clear = parsed.clear === true;
  if (debt == null && !hasDebt && !clear) return null;
  const pending = readBillingInvoice(parsed.facturaPendiente);
  const account = parsed.account;
  const safeAccount =
    account === "Con deuda" || account === "Al día" || account === "Suspendido"
      ? account
      : null;

  return {
    source: "sae",
    confirmed: true,
    debt,
    hasDebt,
    clear,
    paymentInReview: parsed.paymentInReview === true,
    invoicesConfirmed: parsed.invoicesConfirmed === true,
    account: safeAccount,
    pendingInvoice: pending,
    serviceSuspended:
      typeof parsed.serviceSuspended === "boolean" ? parsed.serviceSuspended : null,
    calculatedAt: parsed.calculatedAt,
    abonadoId: textOrNull(parsed.abonadoId),
    contractStatus: saeContractStatus(
      textOrNull(parsed.contractState) || textOrNull(parsed.contractStatus),
    ),
    contractStatusRaw:
      textOrNull(parsed.contractState) || textOrNull(parsed.contractStatus),
    profileConfirmed: parsed.profileConfirmed === true,
    planName: textOrNull(parsed.planName),
    planConfirmed: parsed.planConfirmed === true,
    clientName: textOrNull(parsed.clientName),
    zone: textOrNull(parsed.zone),
  };
};

export const readStoredBillingSnapshot = (
  envoicing: string | null | undefined,
): BillingSnapshot | null => {
  if (!envoicing?.trim()) return null;
  try {
    const parsed = JSON.parse(envoicing) as unknown;
    const record = asRecord(parsed);
    if (!record) return null;
    return snapshotFromStored(record);
  } catch {
    return null;
  }
};

export const serializeBillingEnvoicing = (
  current: string | null | undefined,
  snapshot: BillingSnapshot,
) => {
  let base: Record<string, unknown> = {};
  if (current?.trim()) {
    try {
      const parsed = JSON.parse(current) as unknown;
      base = asRecord(parsed) || {};
    } catch {
      base = {};
    }
  }

  return JSON.stringify({
    ...base,
    debt: snapshot.debt ?? 0,
    hasDebt: snapshot.hasDebt,
    clear: snapshot.clear,
    paymentInReview: snapshot.paymentInReview,
    invoicesConfirmed: snapshot.invoicesConfirmed,
    facturaPendiente: snapshot.pendingInvoice,
    serviceSuspended: snapshot.serviceSuspended === true,
    account: snapshot.account,
    calculatedAt: snapshot.calculatedAt,
    source: "sae",
    facturacionConfirmada: true,
    abonadoId: snapshot.abonadoId,
    contractState: snapshot.contractStatus || snapshot.contractStatusRaw,
    profileConfirmed: snapshot.profileConfirmed,
    planName: snapshot.planConfirmed ? snapshot.planName : textOrNull(base.planName),
    planConfirmed: snapshot.planConfirmed,
    clientName: snapshot.clientName || textOrNull(base.clientName),
    zone: snapshot.zone || textOrNull(base.zone),
  });
};

const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number) => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("sae_timeout")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

const settledTimeout = async <T>(promise: Promise<T>, timeoutMs: number) => {
  try {
    return { ok: true as const, value: await withTimeout(promise, timeoutMs) };
  } catch {
    return { ok: false as const, value: null };
  }
};

const readSaePayloadData = (payload: unknown) => {
  const root = asRecord(payload);
  return root && "data" in root ? root.data : payload;
};

const saeGet = (
  credentials: Parameters<typeof saeRequest>[0],
  path: string,
) =>
  saeRequest(credentials, path, {
    timeoutMs: SAE_READ_TIMEOUT_MS,
  });

const loadConnectedSae = async (supabase: SupabaseClient) => {
  const { data, error } = await supabase
    .from("organization_integrations")
    .select("organization_id")
    .eq("provider", "sae")
    .eq("status", "connected");

  if (error || !data?.length) return null;

  for (const row of data) {
    const organizationId = String(row.organization_id || "");
    if (!organizationId) continue;
    const loaded = await loadSaeCredentials(supabase, organizationId);
    if (loaded.credentials) return loaded.credentials;
  }

  return null;
};

const findAbonado = async (
  credentials: Parameters<typeof searchSaeAbonados>[0],
  cedula: string,
) => {
  const digits = digitsOnly(cedula);
  if (digits.length < 5) return null;

  const collect = async (franquiciaNombre?: string) => {
    const search = await searchSaeAbonados(credentials, {
      cedula: digits,
      franquiciaNombre,
      limit: 20,
    });
    return search.data.map(readAbonado);
  };

  let items: ReturnType<typeof readAbonado>[] = [];
  try {
    items = await collect(SAE_IMPORT_FRANCHISE);
  } catch {
    items = [];
  }

  const scoped = items.filter(
    (item) =>
      digitsOnly(item.cedula) === digits && isSaeImportFranchise(item.franquiciaNombre),
  );
  if (!pickSaePerson(scoped, digits)) {
    try {
      items = await collect();
    } catch {
      items = [];
    }
  }

  const matches = items.filter(
    (item) =>
      digitsOnly(item.cedula) === digits && isSaeImportFranchise(item.franquiciaNombre),
  );
  return pickSaePerson(matches, digits);
};

type ClientBillingRow = {
  id: number;
  name: string | null;
  cedula: string | null;
  sae_abonado_id: string | null;
  envoicing: string | null;
  plan: string | null;
  zone: string | null;
};

const persistClientSnapshot = async (
  supabase: SupabaseClient,
  clientId: number,
  current: ClientBillingRow,
  snapshot: BillingSnapshot,
) => {
  const patch: Record<string, unknown> = {};
  if (snapshot.confirmed) {
    patch.envoicing = serializeBillingEnvoicing(current.envoicing, snapshot);
    if (snapshot.account) patch.account = snapshot.account;
  }
  if (snapshot.clientName) patch.name = snapshot.clientName;
  if (snapshot.zone) patch.zone = snapshot.zone;
  if (snapshot.planConfirmed && snapshot.planName) patch.plan = snapshot.planName;
  if (!String(current.sae_abonado_id || "").trim() && snapshot.abonadoId) {
    patch.sae_abonado_id = snapshot.abonadoId;
  }
  if (!Object.keys(patch).length) return;

  const { error: updateError } = await supabase.from("clients").update(patch).eq("id", clientId);
  if (updateError) {
    console.warn("[SAE_BILLING] persist_failed", {
      clientId,
      message: updateError.message,
    });
  }
};

export const refreshClientBillingFromSae = async (
  supabase: SupabaseClient,
  clientId: number,
): Promise<BillingSnapshot> => {
  const { data, error } = await supabase
    .from("clients")
    .select("id, name, cedula, sae_abonado_id, envoicing, plan, zone")
    .eq("id", clientId)
    .maybeSingle<ClientBillingRow>();

  if (error || !data) return unconfirmedBillingSnapshot();

  const credentials = await loadConnectedSae(supabase);
  if (!credentials) return unconfirmedBillingSnapshot();

  let abonadoId = String(data.sae_abonado_id || "").trim();
  let searchStatus: string | null = null;
  let searchName: string | null = null;
  let searchZone: string | null = null;
  if (!abonadoId) {
    const person = await withTimeout(
      findAbonado(credentials, String(data.cedula || "")),
      SAE_READ_TIMEOUT_MS + 500,
    ).catch(() => null);
    abonadoId = String(person?.abonadoId || person?.nroContrato || "").trim();
    searchStatus = person?.estado || null;
    searchName = person?.nombreAbonado || null;
    searchZone = person?.direccionServicio || null;
    if (!abonadoId) return unconfirmedBillingSnapshot();
  }

  const encodedId = encodeURIComponent(abonadoId);
  const [detalleResult, resumenResult, facturasResult, serviciosResult] = await Promise.all([
    settledTimeout(saeGet(credentials, `/v1/abonados/${encodedId}`), SAE_READ_TIMEOUT_MS + 500),
    settledTimeout(
      saeGet(credentials, `/v1/abonados/${encodedId}/resumen`),
      SAE_READ_TIMEOUT_MS + 500,
    ),
    settledTimeout(
      saeGet(credentials, `/v1/abonados/${encodedId}/facturas?limit=20`),
      SAE_READ_TIMEOUT_MS + 500,
    ),
    settledTimeout(
      saeGet(credentials, `/v1/abonados/${encodedId}/servicios`),
      SAE_READ_TIMEOUT_MS + 500,
    ),
  ]);

  let saldoSource = resumenResult.ok ? resumenResult.value : null;
  if (!saldoSource) {
    const saldoResult = await settledTimeout(
      saeGet(credentials, `/v1/abonados/${encodedId}/saldo`),
      SAE_READ_TIMEOUT_MS + 500,
    );
    saldoSource = saldoResult.ok ? saldoResult.value : null;
  }

  const detail = detalleResult.ok
    ? readAbonado(readSaePayloadData(detalleResult.value))
    : null;
  const services = serviciosResult.ok
    ? readSaeServices(serviciosResult.value)
    : [];
  const planName = serviciosResult.ok ? buildSaePlanLabel(services) : null;
  const contractStatusRaw =
    detail?.estado || readSaldoBilling(saldoSource).contractStatus || searchStatus;
  const mappedContractStatus = saeContractStatus(contractStatusRaw);
  const profile = {
    abonadoId,
    contractStatus: mappedContractStatus,
    contractStatusRaw,
    profileConfirmed: detalleResult.ok,
    planName,
    planConfirmed: serviciosResult.ok,
    clientName: detail?.nombreAbonado || searchName,
    zone: detail?.direccionServicio || searchZone,
    serviceSuspended:
      mappedContractStatus == null ? null : mappedContractStatus === "Suspendido",
  };

  if (!saldoSource && !facturasResult.ok) {
    const snapshot = unconfirmedBillingSnapshot(undefined, profile);
    await persistClientSnapshot(supabase, clientId, data, snapshot);
    return snapshot;
  }

  const saldo = readSaldoBilling(saldoSource);
  const listed = facturasResult.ok ? readInvoiceList(facturasResult.value) : [];
  const invoices = saldo.ultimaFactura ? [...listed, saldo.ultimaFactura] : listed;
  const snapshot = buildBillingSnapshot({
    saldoActual: saldo.saldoActual,
    montoPendienteConciliar: saldo.montoPendienteConciliar,
    categoryDebt: saldo.categoryDebt,
    contractStatus: contractStatusRaw,
    invoices,
    invoicesConfirmed: facturasResult.ok,
    abonadoId,
    profileConfirmed: profile.profileConfirmed,
    planName: profile.planName,
    planConfirmed: profile.planConfirmed,
    clientName: profile.clientName,
    zone: profile.zone,
  });

  await persistClientSnapshot(supabase, clientId, data, snapshot);
  return snapshot;
};
