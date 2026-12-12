export type SaePaymentLogContext = {
  payment_id?: string | null;
  source?: string | null;
};

export type SaePaymentLogEntry = SaePaymentLogContext & {
  outcome: "accepted" | "rejected" | "http_error" | "network_error";
  path: string;
  http_status: number | null;
  duration_ms: number | null;
  request: Record<string, unknown>;
  response: unknown;
  response_raw: string | null;
  message: string | null;
};

const SAE_PAYMENT_LOG_PREFIX = "[SAE][PAGO_CONCILIADO]";
const MAX_RAW_LENGTH = 4000;

const serialize = (entry: Record<string, unknown>) => {
  try {
    return JSON.stringify(entry);
  } catch {
    return JSON.stringify({ error: "No se pudo serializar el log de SAE" });
  }
};

/**
 * Una sola línea JSON por pago enviado a SAE (POST /v1/pagos/conciliados),
 * con la respuesta completa de SAE. Nunca incluye credenciales.
 */
export const logSaePaymentResponse = (entry: SaePaymentLogEntry) => {
  const line = serialize({
    at: new Date().toISOString(),
    ...entry,
    response_raw: entry.response_raw ? entry.response_raw.slice(0, MAX_RAW_LENGTH) : null,
  });

  if (entry.outcome === "accepted") {
    console.info(`${SAE_PAYMENT_LOG_PREFIX} ${line}`);
    return;
  }
  console.error(`${SAE_PAYMENT_LOG_PREFIX} ${line}`);
};
