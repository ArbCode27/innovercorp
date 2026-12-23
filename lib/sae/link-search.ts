import type { SupabaseClient } from "@supabase/supabase-js";
import { digitsOnly, type SaeAbonadoListItem } from "./contract";
import type { SaeCredentials } from "./http";
import { isMissingNroContratoColumn } from "./nro-contrato";
import { findClientsByIdentityQuery } from "../crm-client-search-lookup";
import {
  looksLikeCedulaQuery,
  searchFranchiseCedula,
  searchFranchiseClientQuery,
  searchFranchiseSubscriber,
  subscriberNumbersMatch,
} from "./subscriber-number";

type LocalClientHint = {
  cedula: string | null;
  nro_contrato: string | null;
  sae_abonado_id: string | null;
  organization_id: string | null;
  name?: string | null;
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
  const matches = await findClientsByIdentityQuery(supabase, query);
  if (!matches.length) return [] as LocalClientHint[];

  const ids = matches.map((row) => row.id).filter((id) => Number.isInteger(id) && id > 0);
  if (!ids.length) return [] as LocalClientHint[];

  const load = async (select: string) =>
    supabase.from("clients").select(select).in("id", ids).limit(10);

  const primary = await load(
    "name, cedula, nro_contrato, sae_abonado_id, organization_id",
  );
  let rows = (primary.data || []) as unknown as LocalClientHint[];
  let errorMessage = primary.error?.message || null;
  if (errorMessage && isMissingNroContratoColumn(errorMessage)) {
    const fallback = await load("name, cedula, sae_abonado_id, organization_id");
    rows = ((fallback.data || []) as Array<Partial<LocalClientHint>>).map((row) => ({
      name: row.name ?? null,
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

/** Busca en SAE por abonado, cédula o nombre y, si hace falta, usa la ficha local del CRM. */
export const searchSaeLinkCandidates = async (input: {
  credentials: SaeCredentials;
  query: string;
  supabase?: SupabaseClient;
  organizationId?: string;
}) => {
  const query = input.query.trim();
  if (!query) return [] as SaeAbonadoListItem[];

  const direct = await searchFranchiseClientQuery(input.credentials, query);
  if (direct.length) return direct;
  if (!input.supabase || !input.organizationId) return direct;

  const hints = await readLocalHints(input.supabase, input.organizationId, query);
  if (!hints.length) return direct;
  return searchFromLocalHints(input.credentials, hints, query);
};
