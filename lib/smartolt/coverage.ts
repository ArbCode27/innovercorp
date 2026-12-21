import {
  asRecord,
  parseSaeMoney,
  paymentAmountForSae,
  readSaeCambioFromMetadata,
} from "@/lib/sae/contract";

export const PROMISE_DURATION_MS = 48 * 60 * 60 * 1000;
const MONTHLY_TOLERANCE = 0.01;

/** Al vencer la promesa, un resto de hasta este monto deja el servicio habilitado. */
export const PROMISE_KEEP_ENABLED_MAX_DEBT_USD = 0.8;

export type PromiseExpiryDecision = "retry" | "keep_enabled" | "disable";

export type PromiseExpirySnapshot = {
  confirmed: boolean;
  debt: number | null;
  clear: boolean;
  paymentInReview?: boolean;
};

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

/** La promesa arranca al registrar el pago en la tabla, no al conciliarlo en SAE. */
export const shouldStartPaymentPromise = (payment: {
  status?: string | null;
  client_id?: number | null;
  amount?: number | string | null;
}) => {
  const status = String(payment.status || "");
  const amount = Number(payment.amount);
  return (
    Boolean(payment.client_id) &&
    Number.isFinite(amount) &&
    amount > 0 &&
    (status === "EN_PROCESO" || status === "APROBADO")
  );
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
  promesa_activa: "Ya tiene una promesa activa",
  smartolt_no_conectado: "SmartOLT no está conectado",
  onu_enable_failed: "No se pudo habilitar la ONU",
  onu_busy: "La ONU ya tiene otra operación en curso",
  forbidden: "La OLT no admite el cambio o la API key es de solo lectura",
  saldo_residual: "Saldo residual de hasta USD 0.80",
};

export const remainingPromiseDebtUsd = (snapshot: PromiseExpirySnapshot) => {
  if (!snapshot.confirmed) return null;
  if (snapshot.debt != null && Number.isFinite(snapshot.debt)) {
    return roundMoney(snapshot.debt);
  }
  if (snapshot.clear) return 0;
  return null;
};

/**
 * Cierra la promesa con el saldo SAE en vivo.
 * Sin confirmación, o con un pago aún en revisión y deuda mayor al umbral, se reintenta.
 */
export const promiseExpiryDecision = (
  snapshot: PromiseExpirySnapshot,
): PromiseExpiryDecision => {
  if (!snapshot.confirmed) return "retry";
  const remaining = remainingPromiseDebtUsd(snapshot);
  if (remaining == null) return "retry";
  if (remaining <= PROMISE_KEEP_ENABLED_MAX_DEBT_USD) return "keep_enabled";
  if (snapshot.paymentInReview) return "retry";
  return "disable";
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
