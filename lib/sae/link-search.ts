import type { SupabaseClient } from "@supabase/supabase-js";
import { digitsOnly, type SaeAbonadoListItem } from "./contract";
import type { SaeCredentials } from "./http";
import { isMissingNroContratoColumn } from "./nro-contrato";
import {
  looksLikeCedulaQuery,
  searchFranchiseCedula,
  searchFranchiseSubscriber,
  searchFranchiseSubscriberOrCedula,
  subscriberNumbersMatch,
} from "./subscriber-number";

type LocalClientHint = {
  cedula: string | null;
  nro_contrato: string | null;
  sae_abonado_id: string | null;
  organization_id: string | null;
};

const eligible = (row: LocalClientHint, organizationId: string) => {
  const org = row.organization_id ? String(row.organization_id) : "";
  return !org || org === organizationId;
};

const unique = (values: Array<string | null | undefined>) => [
  ...new Set(values.map((value) => String(value || "").trim()).filter(Boolean)),
];

const readLocalHints = async (
  supabase: SupabaseClient,
  organizationId: string,
  query: string,
) => {
  const trimmed = query.trim().replace(/[^A-Za-z0-9-]/g, "");
  const digits = digitsOnly(trimmed);
  const filters = trimmed ? [`nro_contrato.eq.${trimmed}`] : [];
  if (digits.length >= 5) filters.push(`cedula.eq.${digits}`);
  if (trimmed) filters.push(`sae_abonado_id.eq.${trimmed}`);
  if (!filters.length) return [];

  const load = async (select: string) =>
    supabase.from("clients").select(select).or(filters.join(",")).limit(10);

  const primary = await load(
    "cedula, nro_contrato, sae_abonado_id, organization_id",
  );
  let rows = (primary.data || []) as unknown as LocalClientHint[];
  let errorMessage = primary.error?.message || null;
  if (errorMessage && isMissingNroContratoColumn(errorMessage)) {
    const fallback = await supabase
      .from("clients")
      .select("cedula, sae_abonado_id, organization_id")
      .or(
        [
          digits.length >= 5 ? `cedula.eq.${digits}` : "",
          trimmed ? `sae_abonado_id.eq.${trimmed}` : "",
        ]
          .filter(Boolean)
          .join(","),
      )
      .limit(10);
    rows = ((fallback.data || []) as Array<Partial<LocalClientHint>>).map((row) => ({
      cedula: row.cedula ?? null,
      nro_contrato: null,
      sae_abonado_id: row.sae_abonado_id ?? null,
      organization_id: row.organization_id ?? null,
    }));
    errorMessage = fallback.error?.message || null;
  }
  if (errorMessage) throw new Error(errorMessage);

  return rows.filter((row) => eligible(row, organizationId));
};

const searchFromLocalHints = async (
  credentials: SaeCredentials,
  hints: LocalClientHint[],
  query: string,
) => {
  const contracts = unique(hints.map((row) => row.nro_contrato));
  for (const contract of contracts) {
    if (subscriberNumbersMatch(contract, query)) continue;
    const matches = await searchFranchiseSubscriber(credentials, contract);
    if (matches.length) return matches;
  }

  const cedulas = unique(hints.map((row) => digitsOnly(row.cedula)));
  for (const cedula of cedulas) {
    if (cedula === digitsOnly(query) && looksLikeCedulaQuery(query)) continue;
    const matches = await searchFranchiseCedula(credentials, cedula);
    if (matches.length) return matches;
  }

  return [] as SaeAbonadoListItem[];
};

/** Busca en SAE por abonado o cédula y, si hace falta, usa la ficha local del CRM. */
export const searchSaeLinkCandidates = async (input: {
  credentials: SaeCredentials;
  query: string;
  supabase?: SupabaseClient;
  organizationId?: string;
}) => {
  const query = input.query.trim();
  if (!query) return [] as SaeAbonadoListItem[];

  const direct = await searchFranchiseSubscriberOrCedula(input.credentials, query);
  if (direct.length) return direct;
  if (!input.supabase || !input.organizationId) return direct;

  const hints = await readLocalHints(input.supabase, input.organizationId, query);
  if (!hints.length) return direct;
  return searchFromLocalHints(input.credentials, hints, query);
};
