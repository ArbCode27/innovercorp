import {
  asRecord,
  digitsOnly,
  parseSaeMoney,
  paymentAmountForSae,
  readSaeCambioFromMetadata,
} from "@/lib/sae/contract";

export const PROMISE_DURATION_MS = 48 * 60 * 60 * 1000;
const MONTHLY_TOLERANCE = 0.01;

export const PROMISE_OPEN_STATUSES = ["pending_enable", "active", "partial"] as const;
export const PROMISE_BLOCKING_STATUSES = [
  "pending_enable",
  "active",
  "partial",
  "failed",
  "expired",
] as const;
export const PROMISE_EXPIRABLE_STATUSES = [
  "pending_enable",
  "active",
  "partial",
  "failed",
] as const;

export const EXPIRED_PROMISE_LABEL = "Promesa vencida";
export const EXPIRED_PROMISE_MESSAGE = "La promesa de 48 horas ya venció";

export type MonthlyCoverageReason =
  | "ok"
  | "sin_mensualidad"
  | "sin_monto"
  | "sin_tasa"
  | "pago_menor_a_mensualidad";

export type MonthlyCoverage = {
  covers: boolean;
  reason: MonthlyCoverageReason;
  monthlyAmount: number | null;
  paidAmount: number | null;
  comparedAmount: number | null;
};

const roundMoney = (value: number) =>
  Math.round((value + Number.EPSILON) * 100) / 100;

export const evaluateMonthlyCoverage = (input: {
  paidAmount: number | null;
  amountUsd: number | null;
  amountBs: number | null;
  cambio: number | null;
  monthlyAmount: number | null;
}): MonthlyCoverage => {
  const monthlyAmount =
    input.monthlyAmount != null && input.monthlyAmount > 0
      ? roundMoney(input.monthlyAmount)
      : null;
  const paidAmount =
    input.paidAmount != null && input.paidAmount > 0 ? roundMoney(input.paidAmount) : null;

  if (monthlyAmount == null) {
    return {
      covers: false,
      reason: "sin_mensualidad",
      monthlyAmount: null,
      paidAmount,
      comparedAmount: null,
    };
  }

  const amountUsd =
    input.amountUsd != null && input.amountUsd > 0 ? roundMoney(input.amountUsd) : null;
  const amountBs =
    input.amountBs != null && input.amountBs > 0 ? roundMoney(input.amountBs) : null;
  const cambio = input.cambio != null && input.cambio > 0 ? input.cambio : null;

  if (amountBs != null && amountUsd == null && cambio == null) {
    return {
      covers: false,
      reason: "sin_tasa",
      monthlyAmount,
      paidAmount: amountBs,
      comparedAmount: null,
    };
  }

  let comparedAmount: number | null = null;
  if (amountUsd != null) comparedAmount = amountUsd;
  else if (amountBs != null && cambio != null) comparedAmount = roundMoney(amountBs / cambio);
  else if (paidAmount != null) comparedAmount = paidAmount;

  if (comparedAmount == null) {
    return {
      covers: false,
      reason: "sin_monto",
      monthlyAmount,
      paidAmount,
      comparedAmount: null,
    };
  }

  const covers = comparedAmount + MONTHLY_TOLERANCE >= monthlyAmount;
  return {
    covers,
    reason: covers ? "ok" : "pago_menor_a_mensualidad",
    monthlyAmount,
    paidAmount: comparedAmount,
    comparedAmount,
  };
};

export const coverageFromPayment = (
  payment: {
    amount?: number | string | null;
    amount_raw?: string | null;
    receipt_metadata?: unknown;
  },
  monthlyAmount: number | null,
): MonthlyCoverage => {
  const meta = asRecord(payment.receipt_metadata) || {};
  const cambioRaw = readSaeCambioFromMetadata(payment.receipt_metadata);
  const cambio = cambioRaw ? Number(cambioRaw) : null;
  return evaluateMonthlyCoverage({
    paidAmount: paymentAmountForSae(payment),
    amountUsd: parseSaeMoney(meta.amount_usd),
    amountBs: parseSaeMoney(meta.amount_bs),
    cambio: cambio != null && Number.isFinite(cambio) ? cambio : null,
    monthlyAmount,
  });
};

export type PaymentPromiseOutcome = "granted" | "skipped" | "failed";

export type PaymentPromiseNotice = {
  outcome: PaymentPromiseOutcome;
  reason: string | null;
  expiresAt: string | null;
  promiseId: string | null;
};

export type PromisePaymentFields = {
  status?: string | null;
  client_id?: number | null;
  amount?: number | string | null;
  cedula?: string | null;
  bank?: string | null;
  transaction_code?: string | null;
  client_name?: string | null;
  wispro_client_id?: string | null;
  receipt_metadata?: unknown;
};

const hasText = (value: unknown) => Boolean(String(value ?? "").trim());

export const isPaymentCompleteForPromise = (payment: PromisePaymentFields) => {
  const amount = Number(payment.amount);
  return (
    Number.isFinite(amount) &&
    amount > 0 &&
    Boolean(digitsOnly(payment.cedula)) &&
    hasText(payment.bank) &&
    hasText(payment.transaction_code) &&
    hasText(payment.client_name)
  );
};

export const isPromiseEligibleStatus = (status?: string | null) => {
  const value = String(status || "");
  return value === "EN_PROCESO" || value === "ERROR";
};

export const readPaymentSaeAbonadoId = (payment: PromisePaymentFields) => {
  const meta = asRecord(payment.receipt_metadata);
  return typeof meta?.sae_abonado_id === "string" ? meta.sae_abonado_id.trim() : "";
};

/** Pago Wispro: tiene ficha Wispro y no tiene abonado SAE. */
export const isWisproPayment = (
  payment: PromisePaymentFields,
  client?: { wispro_id?: string | null; sae_abonado_id?: string | null } | null,
) => {
  const hasSae = Boolean(
    readPaymentSaeAbonadoId(payment) || String(client?.sae_abonado_id || "").trim(),
  );
  if (hasSae) return false;
  return Boolean(
    String(payment.wispro_client_id || "").trim() || String(client?.wispro_id || "").trim(),
  );
};

/** La promesa arranca al registrar el pago completo en la tabla, no al conciliarlo en SAE. */
export const shouldStartPaymentPromise = (payment: PromisePaymentFields) =>
  isPromiseEligibleStatus(payment.status) &&
  isPaymentCompleteForPromise(payment) &&
  !isWisproPayment(payment);

export const shouldMarkPromiseExpired = (
  status: string,
  expiresAt: string,
  now = Date.now(),
) => {
  if (!(PROMISE_EXPIRABLE_STATUSES as readonly string[]).includes(status)) return false;
  const expiresMs = new Date(expiresAt).getTime();
  return Number.isFinite(expiresMs) && expiresMs <= now;
};

export const expiredPromiseBannerText = (count: number) => {
  if (!Number.isFinite(count) || count <= 0) return null;
  if (count === 1) {
    return "Hay 1 promesa de pago vencida. Revísala para confirmar si el cliente pagó o si hay que cortar el servicio.";
  }
  return `Hay ${count} promesas de pago vencidas. Revísalas para confirmar si los clientes pagaron o si hay que cortar el servicio.`;
};

export const promiseFailureNotice = (message: string): PaymentPromiseNotice => ({
  outcome: "failed",
  reason: message.trim() || "onu_enable_failed",
  expiresAt: null,
  promiseId: null,
});

export const PROMISE_REASON_LABELS: Record<string, string> = {
  ok: "Habilitada por 48 horas",
  pago_menor_a_mensualidad: "El monto no cubre la mensualidad",
  sin_mensualidad: "SAE no informó la mensualidad",
  sin_monto: "El pago no tiene monto",
  sin_tasa: "Falta la tasa para comparar el monto en bolívares",
  sin_onu: "El cliente no tiene una ONU vinculada",
  sin_cliente: "El pago no está vinculado a un cliente",
  promesa_activa: "Ya tiene una promesa abierta o vencida",
  smartolt_no_conectado: "SmartOLT no está conectado",
  sae_no_conectado: "SAE no está conectado",
  pago_wispro: "El pago es de Wispro",
  pago_incompleto: "El comprobante aún no está completo",
  onu_enable_failed: "No se pudo habilitar la ONU",
  onu_busy: "La ONU ya tiene otra operación en curso",
  forbidden: "La OLT no admite el cambio o la API key es de solo lectura",
  saldo_residual: "Saldo residual de hasta USD 0.80",
};

export const paymentPromiseNoticeText = (notice: PaymentPromiseNotice | null | undefined) => {
  if (!notice) return null;
  if (notice.outcome === "granted") return "Promesa de 48 horas registrada";
  if (notice.reason && PROMISE_REASON_LABELS[notice.reason]) {
    return PROMISE_REASON_LABELS[notice.reason];
  }
  if (notice.outcome === "failed") return notice.reason || "No se pudo habilitar la ONU";
  return null;
};

export const PROMISE_SERVICE_ON_STATUSES = [
  "pending_enable",
  "active",
  "partial",
  "kept_enabled",
  "expired",
] as const;

export const canDisablePaymentPromise = (status: string) =>
  (PROMISE_SERVICE_ON_STATUSES as readonly string[]).includes(status);

export const formatPromiseRemaining = (expiresAt: string, now = Date.now()) => {
  const ms = new Date(expiresAt).getTime() - now;
  if (!Number.isFinite(ms)) return "—";
  if (ms <= 0) return "Vencida";
  const totalMinutes = Math.floor(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) return `${hours} h ${minutes} min`;
  return `${minutes} min`;
};

export const promiseRemainingIsUrgent = (expiresAt: string, now = Date.now()) => {
  const ms = new Date(expiresAt).getTime() - now;
  return Number.isFinite(ms) && ms > 0 && ms < 6 * 60 * 60 * 1000;
};
