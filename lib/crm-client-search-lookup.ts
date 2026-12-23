import type { SupabaseClient } from "@supabase/supabase-js";
import {
  buildClientIdentityOrFilter,
  sanitizeClientSearchValue,
} from "./crm-client-search";
import { isMissingNroContratoColumn } from "./sae/nro-contrato";

export type ClientIdentityLookupRow = {
  id: number;
  name: string | null;
  cedula: string | null;
  nro_contrato: string | null;
  sae_abonado_id: string | null;
};

const CLIENT_IDENTITY_LOOKUP_LIMIT = 50;

const mapLookupRow = (row: Record<string, unknown>): ClientIdentityLookupRow => ({
  id: Number(row.id),
  name: row.name ? String(row.name) : null,
  cedula: row.cedula ? String(row.cedula) : null,
  nro_contrato: row.nro_contrato ? String(row.nro_contrato) : null,
  sae_abonado_id: row.sae_abonado_id ? String(row.sae_abonado_id) : null,
});

export const findClientsByIdentityQuery = async (
  supabase: SupabaseClient,
  query: string,
) => {
  const sanitized = sanitizeClientSearchValue(query);
  if (sanitized.length < 2) return [] as ClientIdentityLookupRow[];

  const run = async (includeNroContrato: boolean) => {
    const filter = buildClientIdentityOrFilter(sanitized, { includeNroContrato });
    const select = includeNroContrato
      ? "id, name, cedula, nro_contrato, sae_abonado_id"
      : "id, name, cedula, sae_abonado_id";
    return supabase.from("clients").select(select).or(filter).limit(CLIENT_IDENTITY_LOOKUP_LIMIT);
  };

  const primary = await run(true);
  if (!primary.error) {
    return ((primary.data || []) as unknown as Record<string, unknown>[]).map(mapLookupRow);
  }

  if (!isMissingNroContratoColumn(primary.error.message)) {
    throw new Error(primary.error.message);
  }

  const fallback = await run(false);
  if (fallback.error) throw new Error(fallback.error.message);
  return ((fallback.data || []) as unknown as Record<string, unknown>[]).map(mapLookupRow);
};
