import type { SupabaseClient } from "@supabase/supabase-js";
import { digitsOnly } from "@/lib/sae/contract";

type ClientRow = {
  id: number;
  wispro_id: string | null;
  envoicing: string | null;
  cedula: string | null;
  sae_abonado_id: string | null;
  name: string | null;
  wa_name: string | null;
  account: string | null;
  zone: string | null;
  plan: string | null;
};

export type PurgeWisproResult = {
  scanned: number;
  updated: number;
  preservedCedulas: number;
  clearedWisproOnly: number;
  clearedMigrated: number;
};

const hasText = (value: string | null | undefined) =>
  Boolean(String(value || "").trim());

const extractCedulaFromEnvoicing = (envoicing: string | null | undefined) => {
  if (!envoicing?.trim()) return null;
  try {
    const parsed = JSON.parse(envoicing) as {
      cedula?: unknown;
      wisproCustomer?: { national_identification_number?: unknown };
    };
    return (
      digitsOnly(parsed.wisproCustomer?.national_identification_number) ||
      digitsOnly(parsed.cedula) ||
      null
    );
  } catch {
    return null;
  }
};

/**
 * Elimina ficha/cache Wispro de clients.
 * Conserva WhatsApp e identidad; preserva cédula desde envoicing si faltaba.
 * Si no hay SAE, resetea account/zone/plan heredados de Wispro.
 */
export const purgeWisproFromClients = async (
  supabase: SupabaseClient,
  input?: { organizationId?: string | null; limit?: number },
): Promise<PurgeWisproResult> => {
  let query = supabase
    .from("clients")
    .select(
      "id, wispro_id, envoicing, cedula, sae_abonado_id, name, wa_name, account, zone, plan",
    )
    .order("id", { ascending: true })
    .limit(input?.limit && input.limit > 0 ? Math.min(input.limit, 5000) : 5000);

  if (input?.organizationId) {
    query = query.eq("organization_id", input.organizationId);
  }

  const { data, error } = await query;
  if (error) throw new Error(error.message);

  const rows = ((data || []) as ClientRow[]).filter(
    (row) => hasText(row.wispro_id) || hasText(row.envoicing),
  );

  let updated = 0;
  let preservedCedulas = 0;
  let clearedWisproOnly = 0;
  let clearedMigrated = 0;

  for (const row of rows) {
    const hasSae = hasText(row.sae_abonado_id);
    const existingCedula = digitsOnly(row.cedula);
    const fromEnvoicing = extractCedulaFromEnvoicing(row.envoicing);
    const nextCedula = existingCedula || fromEnvoicing || null;
    if (!existingCedula && fromEnvoicing) preservedCedulas += 1;

    const patch: Record<string, unknown> = {
      wispro_id: null,
      envoicing: null,
    };

    if (!existingCedula && nextCedula) {
      patch.cedula = nextCedula;
    }

    if (!hasSae) {
      patch.account = "Prospecto";
      patch.zone = "Sin asignar";
      patch.plan = "Sin asignar";
      clearedWisproOnly += 1;
    } else {
      clearedMigrated += 1;
    }

    const { error: updateError } = await supabase
      .from("clients")
      .update(patch)
      .eq("id", row.id);

    if (updateError) {
      console.error("[PURGE_WISPRO] update_failed", {
        clientId: row.id,
        message: updateError.message,
      });
      continue;
    }
    updated += 1;
  }

  return {
    scanned: rows.length,
    updated,
    preservedCedulas,
    clearedWisproOnly,
    clearedMigrated,
  };
};
