import { SmartOltApiError, isRetryableSmartOltError } from "./errors";
import { ONU_CATALOG_PAGE_SIZE, readOnuCatalogPage } from "./onu-match";
import { readSmartOltFailure } from "./parse";

export type SmartOltCredentials = {
  baseUrl: string;
  apiToken: string;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const readRetryAfter = (response: Response, payload: unknown) => {
  const header = Number(response.headers.get("Retry-After"));
  if (Number.isFinite(header) && header > 0) return header;
  if (payload && typeof payload === "object" && "retry_after" in payload) {
    const value = Number((payload as { retry_after?: unknown }).retry_after);
    if (Number.isFinite(value) && value > 0) return value;
  }
  return null;
};

export const normalizeSmartOltBaseUrl = (value: string) => {
  const trimmed = value.trim().replace(/\/+$/, "");
  return trimmed.replace(/\/api$/i, "");
};

export const smartOltRequest = async <T = unknown>(
  credentials: SmartOltCredentials,
  path: string,
  init?: {
    method?: string;
    form?: Record<string, string>;
    timeoutMs?: number;
  },
): Promise<T> => {
  const base = normalizeSmartOltBaseUrl(credentials.baseUrl);
  const url = `${base}${path.startsWith("/") ? path : `/${path}`}`;
  const method = init?.method || "GET";
  let attempt = 0;

  while (attempt < 3) {
    attempt += 1;
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          Accept: "application/json",
          "X-Token": credentials.apiToken,
          ...(init?.form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
        },
        body: init?.form ? new URLSearchParams(init.form).toString() : undefined,
        signal: AbortSignal.timeout(init?.timeoutMs ?? 20_000),
        cache: "no-store",
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "error de red";
      throw new SmartOltApiError(detail, 502);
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

    const failure = readSmartOltFailure(payload);
    const retryAfter = readRetryAfter(response, payload);
    if (!response.ok || failure) {
      const error = new SmartOltApiError(
        failure?.message || `SmartOLT respondió HTTP ${response.status}`,
        response.status,
        failure?.errorCode || null,
        retryAfter,
        payload,
      );
      if (attempt < 3 && isRetryableSmartOltError(error)) {
        const seconds = retryAfter ?? [2, 5, 12][attempt - 1] ?? 12;
        await wait(Math.min(seconds, 30) * 1000);
        continue;
      }
      throw error;
    }

    return payload as T;
  }

  throw new SmartOltApiError("SmartOLT no respondió después de reintentar", 429);
};

export const verifySmartOltCredentials = async (credentials: SmartOltCredentials) => {
  try {
    await smartOltRequest(credentials, "/api/system/get_olts", { timeoutMs: 12_000 });
    return { ok: true as const };
  } catch (error) {
    if (error instanceof SmartOltApiError) {
      if (error.status === 401 || error.status === 403) {
        return { ok: false as const, message: "La API key de SmartOLT fue rechazada" };
      }
      return { ok: false as const, message: error.message };
    }
    const detail = error instanceof Error ? error.message : "error desconocido";
    return { ok: false as const, message: detail };
  }
};

export const postOnuBulkAction = async (
  credentials: SmartOltCredentials,
  action: "enable" | "disable",
  externalIds: string[],
  asyncMode: boolean,
) => {
  const path = action === "enable" ? "/api/onu/bulk_enable" : "/api/onu/bulk_disable";
  return smartOltRequest(credentials, path, {
    method: "POST",
    form: {
      onus_external_ids: externalIds.join(","),
      async: asyncMode ? "1" : "0",
    },
    timeoutMs: asyncMode ? 20_000 : 25_000,
  });
};

/** Inventario paginado. `page_size` máximo de SmartOLT es 100. */
export const getAllOnusDetails = async (credentials: SmartOltCredentials, page: number) => {
  const params = new URLSearchParams({
    page: String(Math.max(1, page)),
    page_size: String(ONU_CATALOG_PAGE_SIZE),
    fields: "unique_external_id,sn,name,olt_name,administrative_status",
  });
  const payload = await smartOltRequest(
    credentials,
    `/api/onu/get_all_onus_details?${params.toString()}`,
    { timeoutMs: 30_000 },
  );
  return readOnuCatalogPage(payload, page);
};

export const postBulkTaskStatus = async (
  credentials: SmartOltCredentials,
  externalIds: string[],
) =>
  smartOltRequest(credentials, "/api/onu/check_bulk_task_status", {
    method: "POST",
    form: { onus_external_ids: externalIds.join(",") },
    timeoutMs: 20_000,
  });

export const getOnuDetails = async (
  credentials: SmartOltCredentials,
  onuExternalId: string,
) =>
  smartOltRequest(
    credentials,
    `/api/onu/get_onu_details/${encodeURIComponent(onuExternalId)}`,
    { timeoutMs: 15_000 },
  );
