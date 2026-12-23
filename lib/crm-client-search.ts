import { digitsOnly } from "./phone-match";
import {
  looksLikeCedulaQuery,
  looksLikeSubscriberQuery,
  subscriberDigits,
  subscriberNumbersMatch,
} from "./sae/subscriber-number";
import { foldSearchText, nameSearchTokens } from "./wispro-client-search";

export {
  looksLikeCedulaQuery,
  looksLikeClientNameQuery,
  looksLikeSubscriberQuery,
} from "./sae/subscriber-number";

export const CLIENT_IDENTITY_SEARCH_PLACEHOLDER =
  "Nombre, cédula o número de abonado";

export const CLIENT_IDENTITY_SEARCH_MIN_LENGTH = 2;

export type SearchableClientIdentity = {
  name?: string | null;
  cedula?: string | null;
  nro_contrato?: string | null;
  nroContrato?: string | null;
  sae_abonado_id?: string | null;
  saeAbonadoId?: string | null;
  phone?: string | null;
  whatsapp_id?: string | null;
};

const compactSearchValue = (value: string) => value.trim().replace(/[\s.-]/g, "");

export const sanitizeClientSearchValue = (value: string) =>
  value
    .trim()
    .replace(/[%_,()]/g, " ")
    .replace(/\s+/g, " ")
    .slice(0, 80);

export const clientNameMatchesQuery = (
  name: string | null | undefined,
  query: string,
) => {
  const needle = foldSearchText(query.trim());
  if (!needle) return false;

  const haystack = foldSearchText(String(name || ""));
  if (haystack.includes(needle)) return true;

  const tokens = nameSearchTokens(query);
  return tokens.length > 0 && tokens.every((token) => haystack.includes(token));
};

export const clientCedulaMatchesQuery = (
  cedula: string | null | undefined,
  query: string,
) => {
  const queryDigits = digitsOnly(query);
  const clientDigits = digitsOnly(cedula);
  if (queryDigits.length < 3 || !clientDigits) return false;
  return clientDigits.includes(queryDigits) || queryDigits.includes(clientDigits);
};

const subscriberCandidates = (client: SearchableClientIdentity) =>
  [
    client.nro_contrato,
    client.nroContrato,
    client.sae_abonado_id,
    client.saeAbonadoId,
  ]
    .map((value) => String(value || "").trim())
    .filter(Boolean);

export const clientSubscriberMatchesQuery = (
  client: SearchableClientIdentity,
  query: string,
) => {
  const compactQuery = compactSearchValue(query).toUpperCase();
  if (!compactQuery) return false;

  return subscriberCandidates(client).some((candidate) => {
    if (subscriberNumbersMatch(candidate, query)) return true;

    const compactCandidate = compactSearchValue(candidate).toUpperCase();
    if (compactCandidate.includes(compactQuery)) return true;

    const queryDigits = subscriberDigits(compactQuery).replace(/^0+/, "");
    const candidateDigits = subscriberDigits(compactCandidate).replace(/^0+/, "");
    return queryDigits.length >= 3 && candidateDigits.includes(queryDigits);
  });
};

export const clientIdentityMatchesQuery = (
  client: SearchableClientIdentity,
  query: string,
) => {
  const trimmed = query.trim();
  if (!trimmed) return false;

  return (
    clientNameMatchesQuery(client.name, trimmed) ||
    clientCedulaMatchesQuery(client.cedula, trimmed) ||
    clientSubscriberMatchesQuery(client, trimmed)
  );
};

const phoneMatchesQuery = (client: SearchableClientIdentity, query: string) => {
  const foldedQuery = foldSearchText(query.trim());
  const phoneHaystack = foldSearchText(
    `${client.phone || ""} ${client.whatsapp_id || ""}`.trim(),
  );
  if (foldedQuery && phoneHaystack.includes(foldedQuery)) return true;

  const queryDigits = digitsOnly(query);
  if (queryDigits.length < 3) return false;
  const phoneDigits = `${client.phone || ""}${client.whatsapp_id || ""}`.replace(
    /\D/g,
    "",
  );
  return phoneDigits.includes(queryDigits);
};

export const clientRecordMatchesQuery = (
  client: SearchableClientIdentity,
  query: string,
  extraValues: Array<string | null | undefined> = [],
) => {
  const trimmed = query.trim();
  if (!trimmed) return true;
  if (clientIdentityMatchesQuery(client, trimmed)) return true;
  if (phoneMatchesQuery(client, trimmed)) return true;

  const needle = foldSearchText(trimmed);
  return extraValues.some((value) => foldSearchText(String(value || "")).includes(needle));
};

export const buildClientIdentityOrFilter = (
  query: string,
  options: { includeNroContrato?: boolean } = {},
) => {
  const sanitized = sanitizeClientSearchValue(query);
  if (!sanitized) return "";

  const includeNroContrato = options.includeNroContrato ?? true;
  const digits = digitsOnly(sanitized);
  const compact = compactSearchValue(sanitized);
  const clauses = [`name.ilike.%${sanitized}%`];

  if (digits.length >= 3) {
    clauses.push(`cedula.ilike.%${digits}%`);
    clauses.push(`sae_abonado_id.ilike.%${digits}%`);
    if (includeNroContrato) clauses.push(`nro_contrato.ilike.%${digits}%`);
  }

  if (compact && compact !== sanitized) {
    clauses.push(`sae_abonado_id.ilike.%${compact}%`);
    if (includeNroContrato) clauses.push(`nro_contrato.ilike.%${compact}%`);
  } else if (compact && /[A-Za-z]/.test(compact)) {
    clauses.push(`sae_abonado_id.ilike.%${compact}%`);
    if (includeNroContrato) clauses.push(`nro_contrato.ilike.%${compact}%`);
  }

  return [...new Set(clauses)].join(",");
};

export const shouldAutoSelectClientHit = (query: string) =>
  looksLikeCedulaQuery(query) || looksLikeSubscriberQuery(query);
