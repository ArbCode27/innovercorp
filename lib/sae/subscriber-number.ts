import { foldSearchText, nameSearchTokens } from "../wispro-client-search";
import {
  digitsOnly,
  isSaeImportFranchise,
  keepAbonadoForFranchise,
  readAbonado,
  SAE_IMPORT_FRANCHISE,
  type SaeAbonadoListItem,
} from "./contract";
import { searchSaeAbonados, type SaeCredentials } from "./http";

const compactSubscriber = (value: string) => value.trim().replace(/[\s-]/g, "");

export const subscriberDigits = (value: string) => value.replace(/\D/g, "");

export const subscriberQueryAttempts = (value: string) => {
  const compact = compactSubscriber(value).toUpperCase();
  const digits = subscriberDigits(compact);
  const unpadded = digits.replace(/^0+/, "");
  return [...new Set([compact, digits, unpadded].filter((item) => item.length >= 3))];
};

/** Cédula venezolana, con o sin prefijo V/E/J/G. Un código como CU001565 no entra. */
export const looksLikeCedulaQuery = (value: string) => {
  const compact = compactSubscriber(value).toUpperCase();
  return /^(?:[VEJG])?\d{5,20}$/.test(compact);
};

export const looksLikeSubscriberQuery = (value: string) => {
  const compact = compactSubscriber(value).toUpperCase();
  if (!compact || looksLikeCedulaQuery(value)) return false;
  if (/^[A-Z]{1,4}\d{3,}$/.test(compact)) return true;
  const digits = subscriberDigits(compact);
  return digits.length >= 3 && digits.length <= 4 && digits === compact;
};

export const looksLikeClientNameQuery = (value: string) => {
  const letters = foldSearchText(value).replace(/[^a-z]/g, "");
  return (
    letters.length >= 3 &&
    !looksLikeCedulaQuery(value) &&
    !looksLikeSubscriberQuery(value)
  );
};

export const subscriberNumbersMatch = (
  candidate: string | null | undefined,
  query: string,
) => {
  const left = compactSubscriber(String(candidate || "")).toUpperCase();
  const right = compactSubscriber(query).toUpperCase();
  if (!left || !right) return false;
  if (left === right) return true;
  const leftDigits = subscriberDigits(left).replace(/^0+/, "");
  const rightDigits = subscriberDigits(right).replace(/^0+/, "");
  return Boolean(leftDigits) && leftDigits === rightDigits;
};

export const subscriberLabel = (item: {
  nroContrato?: string | null;
  abonadoId?: string | null;
}) => String(item.nroContrato || item.abonadoId || "sin número").trim();

export type SubscriberLogStatus = "ok" | "error" | "skipped";

export const formatSubscriberLog = (input: {
  subscriber: string;
  name?: string | null;
  status: "registered" | "updated" | "skipped" | "error";
  detail?: string | null;
}) => {
  const who = [input.subscriber.trim(), String(input.name || "").trim()]
    .filter(Boolean)
    .join(" · ");
  if (input.status === "registered") return `${who} · registrado`;
  if (input.status === "updated") return `${who} · actualizado`;
  if (input.status === "skipped") {
    return input.detail ? `${who} · omitido · ${input.detail}` : `${who} · omitido`;
  }
  return `${who} · error · ${input.detail || "No se pudo registrar"}`;
};

const matchesSubscriber = (item: SaeAbonadoListItem, query: string) =>
  subscriberNumbersMatch(item.nroContrato, query) ||
  subscriberNumbersMatch(item.abonadoId, query);

export const searchFranchiseSubscriber = async (
  credentials: SaeCredentials,
  subscriberNumber: string,
) => {
  const attempts = subscriberQueryAttempts(subscriberNumber);
  if (!attempts.length) return [] as SaeAbonadoListItem[];

  let lastError: unknown = null;
  let sawSuccess = false;

  for (const attempt of attempts) {
    try {
      const result = await searchSaeAbonados(credentials, {
        nroContrato: attempt,
        franquiciaNombre: SAE_IMPORT_FRANCHISE,
        limit: 20,
      });
      sawSuccess = true;
      const matches = result.data
        .map(readAbonado)
        .filter(
          (item) =>
            keepAbonadoForFranchise(item.franquiciaNombre, SAE_IMPORT_FRANCHISE) &&
            matchesSubscriber(item, subscriberNumber),
        );
      if (matches.length) return matches;
    } catch (error) {
      lastError = error;
    }
  }

  if (!sawSuccess && lastError) throw lastError;
  return [] as SaeAbonadoListItem[];
};

const matchesCedulaInFranchise = (item: SaeAbonadoListItem, cedula: string) => {
  if (digitsOnly(item.cedula) !== cedula) return false;
  const franchise = String(item.franquiciaNombre || "").trim();
  if (!franchise) return true;
  return isSaeImportFranchise(franchise);
};

export const searchFranchiseCedula = async (
  credentials: SaeCredentials,
  cedula: string,
) => {
  const digits = digitsOnly(cedula);
  if (digits.length < 5) return [] as SaeAbonadoListItem[];

  const collect = async (franquiciaNombre?: string) => {
    const result = await searchSaeAbonados(credentials, {
      cedula: digits,
      franquiciaNombre,
      limit: 20,
    });
    return result.data.map(readAbonado).filter((item) => matchesCedulaInFranchise(item, digits));
  };

  try {
    const scoped = await collect(SAE_IMPORT_FRANCHISE);
    if (scoped.length) return scoped;
  } catch {
    // La búsqueda con franquicia puede fallar; se reintenta solo con cédula.
  }

  return collect();
};

const matchesNombreInFranchise = (item: SaeAbonadoListItem, query: string) => {
  const franchise = String(item.franquiciaNombre || "").trim();
  if (franchise && !isSaeImportFranchise(franchise)) return false;

  const haystack = foldSearchText(String(item.nombreAbonado || ""));
  const tokens = nameSearchTokens(query);
  if (!tokens.length) return haystack.includes(foldSearchText(query));
  return tokens.every((token) => haystack.includes(token));
};

export const searchFranchiseNombre = async (
  credentials: SaeCredentials,
  nombre: string,
) => {
  const trimmed = nombre.trim();
  if (!looksLikeClientNameQuery(trimmed)) return [] as SaeAbonadoListItem[];

  const collect = async (franquiciaNombre?: string) => {
    const result = await searchSaeAbonados(credentials, {
      nombre: trimmed,
      franquiciaNombre,
      limit: 20,
    });
    return result.data
      .map(readAbonado)
      .filter((item) => matchesNombreInFranchise(item, trimmed));
  };

  try {
    const scoped = await collect(SAE_IMPORT_FRANCHISE);
    if (scoped.length) return scoped;
  } catch {
    // La búsqueda con franquicia puede fallar; se reintenta solo con nombre.
  }

  return collect();
};

const uniqueAbonados = (items: SaeAbonadoListItem[]) => {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = String(item.abonadoId || item.nroContrato || "").trim();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/** Busca por abonado, cédula o nombre, empezando por el criterio más probable. */
export const searchFranchiseClientQuery = async (
  credentials: SaeCredentials,
  query: string,
) => {
  const trimmed = query.trim();
  if (!trimmed) return [] as SaeAbonadoListItem[];

  const attempts: Array<() => Promise<SaeAbonadoListItem[]>> = [];
  if (looksLikeSubscriberQuery(trimmed)) {
    attempts.push(
      () => searchFranchiseSubscriber(credentials, trimmed),
      () => searchFranchiseCedula(credentials, trimmed),
      () => searchFranchiseNombre(credentials, trimmed),
    );
  } else if (looksLikeCedulaQuery(trimmed)) {
    attempts.push(
      () => searchFranchiseCedula(credentials, trimmed),
      () => searchFranchiseSubscriber(credentials, trimmed),
      () => searchFranchiseNombre(credentials, trimmed),
    );
  } else {
    attempts.push(
      () => searchFranchiseNombre(credentials, trimmed),
      () => searchFranchiseSubscriber(credentials, trimmed),
      () => searchFranchiseCedula(credentials, trimmed),
    );
  }

  const collected: SaeAbonadoListItem[] = [];
  for (const attempt of attempts) {
    const matches = await attempt();
    collected.push(...matches);
    if (collected.length) return uniqueAbonados(collected);
  }

  return [] as SaeAbonadoListItem[];
};

/** Primero el número de abonado; si no hay resultado, prueba cédula y nombre. */
export const searchFranchiseSubscriberOrCedula = async (
  credentials: SaeCredentials,
  query: string,
) => searchFranchiseClientQuery(credentials, query);
