import { asRecord, type SaeCredentials } from "./contract";

export type { SaeCredentials };

export class SaeApiError extends Error {
  readonly status: number;
  readonly payload: unknown;
  readonly rawBody: string | null;

  constructor(
    message: string,
    status: number,
    payload: unknown = null,
    rawBody: string | null = null,
  ) {
    super(message);
    this.name = "SaeApiError";
    this.status = status;
    this.payload = payload;
    this.rawBody = rawBody;
  }
}

const readPayloadError = (payload: unknown) => {
  const record = asRecord(payload);
  if (!record || typeof record.error !== "string") return "";
  return record.error.trim();
};

const readRejectedInfo = (payload: unknown) => {
  const record = asRecord(payload);
  const data = asRecord(record?.data);
  if (typeof data?.info === "string" && data.info.trim()) return data.info.trim();
  return readPayloadError(payload);
};

export const saeRequest = async (
  credentials: SaeCredentials,
  path: string,
  init?: { method?: string; body?: unknown; timeoutMs?: number },
) => {
  const base = credentials.baseUrl.replace(/\/+$/, "");
  const url = `${base}${path.startsWith("/") ? path : `/${path}`}`;
  const method = init?.method || "GET";

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "Api-Token": credentials.apiToken,
        "Api-Connect": credentials.apiConnect,
      },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(init?.timeoutMs ?? 15_000),
      cache: "no-store",
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "error de red";
    console.error("[SAE] http_network_error", {
      method,
      path,
      message: detail,
      request_body: init?.body ?? null,
    });
    throw new SaeApiError(detail, 502, null, null);
  }

  const raw = await response.text();
  let payload: unknown = null;
  if (raw) {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const message =
      readPayloadError(payload) ||
      `La facturación respondió con estado HTTP ${response.status}`;
    console.warn("[SAE] http_error", {
      method,
      path,
      http_status: response.status,
      message,
      request_body: init?.body ?? null,
      response_payload: payload,
      response_raw: raw.slice(0, 2000),
    });
    throw new SaeApiError(message, response.status, payload, raw);
  }

  return payload;
};

export const verifySaeCredentials = async (credentials: SaeCredentials) => {
  try {
    await saeRequest(credentials, "/v1/abonados?limit=1", { timeoutMs: 10_000 });
    return { ok: true as const };
  } catch (error) {
    if (error instanceof SaeApiError) {
      if (error.status === 404) return { ok: true as const };
      if (error.status === 401 || error.status === 403) {
        return {
          ok: false as const,
          message:
            "Se rechazaron las credenciales (Api-Token o Api-Connect inválidos)",
        };
      }
      return {
        ok: false as const,
        message: `No se pudo validar la conexión: ${error.message}`,
      };
    }

    const detail = error instanceof Error ? error.message : "error desconocido";
    return {
      ok: false as const,
      message: `No se pudo validar la conexión: ${detail}`,
    };
  }
};

export const fetchSaeBankAccounts = async (credentials: SaeCredentials) => {
  const { extractSaeBankAccounts } = await import("./contract");
  const payload = await saeRequest(credentials, "/v1/catalogos/cuentas-bancarias");
  return extractSaeBankAccounts(payload);
};

export const searchSaeAbonados = async (
  credentials: SaeCredentials,
  query: {
    cedula?: string | null;
    nombre?: string | null;
    nroContrato?: string | null;
    nroCuentaPago?: string | null;
    estado?: string | null;
    franquiciaNombre?: string | null;
    limit?: number | null;
    cursor?: string | null;
  },
) => {
  const params = new URLSearchParams();
  if (query.cedula) params.set("cedula", query.cedula);
  if (query.nombre) params.set("nombre", query.nombre);
  if (query.nroContrato) params.set("nroContrato", query.nroContrato);
  if (query.nroCuentaPago) params.set("nroCuentaPago", query.nroCuentaPago);
  if (query.estado) params.set("estado", query.estado);
  if (query.franquiciaNombre) params.set("franquiciaNombre", query.franquiciaNombre);
  params.set("limit", String(query.limit || 20));
  if (query.cursor && query.cursor !== "start") params.set("cursor", query.cursor);

  const payload = await saeRequest(credentials, `/v1/abonados?${params.toString()}`);
  const record = asRecord(payload);
  const data = Array.isArray(record?.data) ? record.data : [];
  const pagination = asRecord(record?.pagination);
  return {
    data,
    pagination: pagination
      ? {
          limit: Number(pagination.limit) || query.limit || data.length,
          nextPageToken:
            typeof pagination.nextPageToken === "string" && pagination.nextPageToken.trim()
              ? pagination.nextPageToken
              : null,
        }
      : null,
  };
};

export const fetchSaeAbonadoCollection = async (
  credentials: SaeCredentials,
  abonadoId: string,
  resource: "facturas" | "pagos" | "estado-cuenta",
  query: Record<string, string | null | undefined>,
) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value) params.set(key, value);
  }
  const suffix = params.toString() ? `?${params.toString()}` : "";
  const payload = await saeRequest(
    credentials,
    `/v1/abonados/${encodeURIComponent(abonadoId)}/${resource}${suffix}`,
  );
  const record = asRecord(payload);
  return {
    data: record && "data" in record ? record.data : payload,
    pagination: asRecord(record?.pagination),
  };
};

export const postSaePayment = async (
  credentials: SaeCredentials,
  modo: "reportes" | "conciliados",
  body: Record<string, unknown>,
) => {
  const path = modo === "conciliados" ? "/v1/pagos/conciliados" : "/v1/pagos/reportes";
  console.info("[SAE] payment_request", {
    modo,
    path,
    method: "POST",
    payload: body,
  });

  const responsePayload = await saeRequest(credentials, path, {
    method: "POST",
    body,
  });
  const record = asRecord(responsePayload);
  console.info("[SAE] payment_response", {
    modo,
    path,
    success: record?.success ?? null,
    response: responsePayload,
  });

  if (record && record.success === false) {
    const info = readRejectedInfo(responsePayload) || "La facturación rechazó el pago";
    console.warn("[SAE] payment_rejected", {
      modo,
      path,
      payload: body,
      response: responsePayload,
      message: info,
    });
    throw new SaeApiError(info, 422, responsePayload, null);
  }

  return responsePayload;
};
