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

/** Primero el número de abonado; si no hay resultado y el dato es cédula, busca por cédula. */
export const searchFranchiseSubscriberOrCedula = async (
  credentials: SaeCredentials,
  query: string,
) => {
  const bySubscriber = await searchFranchiseSubscriber(credentials, query);
  if (bySubscriber.length) return bySubscriber;
  if (!looksLikeCedulaQuery(query)) return [] as SaeAbonadoListItem[];
  return searchFranchiseCedula(credentials, query);
};
