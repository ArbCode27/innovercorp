import { asRecord, type SaeCredentials } from "./contract";
import {
  logSaePaymentResponse,
  type SaePaymentLogContext,
  type SaePaymentLogEntry,
} from "./payment-log";
import type {
  SaeAbonadoDetalle,
  SaeAbonadoListItem,
  SaeAbonadoResumen,
  SaeAbonadoSaldo,
  SaeConfig,
  SaeFacturaItem,
  SaeMovimientoEstadoCuenta,
  SaePagoAplicadoItem,
  SaePagination,
  SaeServicioItem,
} from "./types";

export type { SaeCredentials, SaeConfig };
export type {
  SaeAbonadoDetalle,
  SaeAbonadoListItem as SaeAbonadoApiListItem,
  SaeAbonadoResumen,
  SaeAbonadoSaldo,
  SaeFacturaItem,
  SaeMovimientoEstadoCuenta,
  SaePagoAplicadoItem,
  SaePagination,
  SaeServicioItem,
} from "./types";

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

type SaeHttpConfig = Pick<SaeConfig, "baseUrl" | "apiToken" | "apiConnect">;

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

const readNextToken = (pagination: Record<string, unknown>) => {
  const keys = ["nextPageToken", "next_page_token", "nextCursor", "next_cursor"];
  for (const key of keys) {
    const value = pagination[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
};

const readTotal = (pagination: Record<string, unknown>) => {
  const raw = pagination.total ?? pagination.totalCount ?? pagination.totalItems;
  const total = Number(raw);
  return Number.isFinite(total) && total >= 0 ? total : null;
};

const readPagination = (
  raw: unknown,
  fallbackLimit: number,
): SaePagination | null => {
  const pagination = asRecord(raw);
  if (!pagination) return null;
  return {
    limit: Number(pagination.limit) || fallbackLimit,
    nextPageToken: readNextToken(pagination),
    total: readTotal(pagination),
  };
};

/** Convierte credenciales del store al SaeConfig del patrón Innover-Flow. */
export const toSaeConfig = (
  credentials: SaeCredentials,
  testContractId?: string | null,
): SaeConfig => ({
  baseUrl: credentials.baseUrl.replace(/\/+$/, ""),
  apiToken: credentials.apiToken,
  apiConnect: credentials.apiConnect,
  testContractId: testContractId ?? null,
});

export const saeRequest = async <T = unknown>(
  credentials: SaeHttpConfig,
  path: string,
  init?: {
    method?: string;
    body?: unknown;
    timeoutMs?: number;
    onResponse?: (info: { status: number; ok: boolean; durationMs: number; raw: string }) => void;
  },
): Promise<T> => {
  const base = credentials.baseUrl.replace(/\/+$/, "");
  const url = `${base}${path.startsWith("/") ? path : `/${path}`}`;
  const method = init?.method || "GET";
  const startedAt = Date.now();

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
  init?.onResponse?.({
    status: response.status,
    ok: response.ok,
    durationMs: Date.now() - startedAt,
    raw,
  });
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

  return payload as T;
};

/** Probe `GET /v1/abonados?limit=1` al guardar/verificar integración. */
export const verifySaeCredentials = async (credentials: SaeHttpConfig) => {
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

export const fetchSaeBankAccounts = async (credentials: SaeHttpConfig) => {
  const { extractSaeBankAccounts } = await import("./contract");
  const payload = await saeRequest(credentials, "/v1/catalogos/cuentas-bancarias");
  return extractSaeBankAccounts(payload);
};

/** `GET /v1/abonados` — búsqueda / listado. Normaliza cédula a solo dígitos. */
export const searchSaeAbonados = async (
  credentials: SaeHttpConfig,
  query: {
    cedula?: string | null;
    nombre?: string | null;
    nroContrato?: string | null;
    nroCuentaPago?: string | null;
    estado?: string | null;
    franquiciaNombre?: string | null;
    limit?: number | null;
    cursor?: string | null;
    timeoutMs?: number | null;
  },
): Promise<{ data: SaeAbonadoListItem[]; pagination: SaePagination | null }> => {
  const params = new URLSearchParams();
  const cedula = String(query.cedula || "").replace(/\D/g, "");
  if (cedula) params.set("cedula", cedula);
  if (query.nombre?.trim()) params.set("nombre", query.nombre.trim());
  if (query.nroContrato?.trim()) params.set("nroContrato", query.nroContrato.trim());
  if (query.nroCuentaPago?.trim()) {
    params.set("nroCuentaPago", query.nroCuentaPago.trim());
  }
  if (query.estado?.trim()) params.set("estado", query.estado.trim());
  if (query.franquiciaNombre?.trim()) {
    params.set("franquiciaNombre", query.franquiciaNombre.trim());
  }
  const limit = query.limit || 20;
  params.set("limit", String(limit));
  if (query.cursor && query.cursor !== "start") {
    params.set("cursor", query.cursor.trim());
  }

  const payload = await saeRequest<{
    data?: SaeAbonadoListItem[];
    pagination?: SaePagination;
    total?: number;
  }>(credentials, `/v1/abonados?${params.toString()}`, {
    timeoutMs: query.timeoutMs ?? undefined,
  });

  const data = Array.isArray(payload?.data) ? payload.data : [];
  const pagination = readPagination(payload?.pagination, limit);
  const rootTotal = readTotal(asRecord(payload) || {});
  if (pagination && pagination.total == null && rootTotal != null) {
    pagination.total = rootTotal;
  }
  return {
    data,
    pagination,
  };
};

/** `GET /v1/abonados/{abonadoId}` */
export const getSaeAbonado = async (
  credentials: SaeHttpConfig,
  abonadoId: string,
): Promise<{ data: SaeAbonadoDetalle }> =>
  saeRequest(credentials, `/v1/abonados/${encodeURIComponent(abonadoId)}`);

/** `GET /v1/abonados/{abonadoId}/saldo` */
export const getSaeAbonadoSaldo = async (
  credentials: SaeHttpConfig,
  abonadoId: string,
): Promise<{ data: SaeAbonadoSaldo }> =>
  saeRequest(
    credentials,
    `/v1/abonados/${encodeURIComponent(abonadoId)}/saldo`,
  );

/** `GET /v1/abonados/{abonadoId}/resumen` (cliente HTTP; ruta CRM opcional) */
export const getSaeAbonadoResumen = async (
  credentials: SaeHttpConfig,
  abonadoId: string,
): Promise<{ data: SaeAbonadoResumen }> =>
  saeRequest(
    credentials,
    `/v1/abonados/${encodeURIComponent(abonadoId)}/resumen`,
  );

/** `GET /v1/abonados/{abonadoId}/servicios` */
export const getSaeAbonadoServicios = async (
  credentials: SaeHttpConfig,
  abonadoId: string,
  params?: { estadoServicio?: string | null },
): Promise<{ data: SaeServicioItem[]; resumen?: Record<string, unknown> }> => {
  const query = new URLSearchParams();
  if (params?.estadoServicio?.trim()) {
    query.set("estadoServicio", params.estadoServicio.trim());
  }
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return saeRequest(
    credentials,
    `/v1/abonados/${encodeURIComponent(abonadoId)}/servicios${suffix}`,
  );
};

/** `GET /v1/abonados/{abonadoId}/estado-cuenta` */
export const getSaeAbonadoEstadoCuenta = async (
  credentials: SaeHttpConfig,
  abonadoId: string,
  params?: {
    fechaDesde?: string | null;
    fechaHasta?: string | null;
    limit?: number | null;
    cursor?: string | null;
  },
): Promise<{ data: SaeMovimientoEstadoCuenta[]; pagination?: SaePagination }> => {
  const query = new URLSearchParams();
  if (params?.fechaDesde?.trim()) query.set("fechaDesde", params.fechaDesde.trim());
  if (params?.fechaHasta?.trim()) query.set("fechaHasta", params.fechaHasta.trim());
  if (params?.limit) query.set("limit", String(params.limit));
  if (params?.cursor?.trim()) query.set("cursor", params.cursor.trim());
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return saeRequest(
    credentials,
    `/v1/abonados/${encodeURIComponent(abonadoId)}/estado-cuenta${suffix}`,
  );
};

/** `GET /v1/abonados/{abonadoId}/facturas` */
export const getSaeAbonadoFacturas = async (
  credentials: SaeHttpConfig,
  abonadoId: string,
  params?: {
    tipoDocumento?: string | null;
    desde?: string | null;
    hasta?: string | null;
    limit?: number | null;
    cursor?: string | null;
  },
): Promise<{ data: SaeFacturaItem[]; pagination?: SaePagination }> => {
  const query = new URLSearchParams();
  if (params?.tipoDocumento?.trim()) {
    query.set("tipoDocumento", params.tipoDocumento.trim());
  }
  if (params?.desde?.trim()) query.set("desde", params.desde.trim());
  if (params?.hasta?.trim()) query.set("hasta", params.hasta.trim());
  if (params?.limit) query.set("limit", String(params.limit));
  if (params?.cursor?.trim()) query.set("cursor", params.cursor.trim());
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return saeRequest(
    credentials,
    `/v1/abonados/${encodeURIComponent(abonadoId)}/facturas${suffix}`,
  );
};

/** `GET /v1/abonados/{abonadoId}/pagos` */
export const getSaeAbonadoPagos = async (
  credentials: SaeHttpConfig,
  abonadoId: string,
  params?: {
    fechaDesde?: string | null;
    fechaHasta?: string | null;
    incluirAnulados?: boolean | null;
    limit?: number | null;
    cursor?: string | null;
  },
): Promise<{ data: SaePagoAplicadoItem[]; pagination?: SaePagination }> => {
  const query = new URLSearchParams();
  if (params?.fechaDesde?.trim()) query.set("fechaDesde", params.fechaDesde.trim());
  if (params?.fechaHasta?.trim()) query.set("fechaHasta", params.fechaHasta.trim());
  if (typeof params?.incluirAnulados === "boolean") {
    query.set("incluirAnulados", String(params.incluirAnulados));
  }
  if (params?.limit) query.set("limit", String(params.limit));
  if (params?.cursor?.trim()) query.set("cursor", params.cursor.trim());
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return saeRequest(
    credentials,
    `/v1/abonados/${encodeURIComponent(abonadoId)}/pagos${suffix}`,
  );
};

/** @deprecated Prefer getSaeAbonadoFacturas / getSaeAbonadoPagos / getSaeAbonadoEstadoCuenta */
export const fetchSaeAbonadoCollection = async (
  credentials: SaeHttpConfig,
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

/** Solo `POST /v1/pagos/conciliados`. El registro del pago es del CRM, no de SAE. */
export const postSaePayment = async (
  credentials: SaeHttpConfig,
  body: Record<string, unknown>,
  context: SaePaymentLogContext = {},
) => {
  const path = "/v1/pagos/conciliados";
  const startedAt = Date.now();
  let httpStatus: number | null = null;
  let rawBody: string | null = null;
  let durationMs: number | null = null;

  const log = (
    outcome: SaePaymentLogEntry["outcome"],
    response: unknown,
    message: string | null,
  ) =>
    logSaePaymentResponse({
      ...context,
      outcome,
      path,
      http_status: httpStatus,
      duration_ms: durationMs ?? Date.now() - startedAt,
      request: body,
      response,
      response_raw: rawBody,
      message,
    });

  let responsePayload: unknown;
  try {
    responsePayload = await saeRequest(credentials, path, {
      method: "POST",
      body,
      onResponse: (info) => {
        httpStatus = info.status;
        durationMs = info.durationMs;
        rawBody = info.raw || null;
      },
    });
  } catch (error) {
    const apiError = error instanceof SaeApiError ? error : null;
    log(
      httpStatus === null ? "network_error" : "http_error",
      apiError?.payload ?? null,
      error instanceof Error ? error.message : "Error desconocido",
    );
    throw error;
  }

  const record = asRecord(responsePayload);
  if (record && record.success === false) {
    const info = readRejectedInfo(responsePayload) || "La facturación rechazó el pago";
    log("rejected", responsePayload, info);
    throw new SaeApiError(info, 422, responsePayload, null);
  }

  log("accepted", responsePayload, null);
  return responsePayload;
};
