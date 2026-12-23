import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/app/api/crm/_lib/supabase-admin";
import {
  CLIENT_IDENTITY_SEARCH_MIN_LENGTH,
  buildClientIdentityOrFilter,
  sanitizeClientSearchValue,
} from "@/lib/crm-client-search";
import { isMissingNroContratoColumn } from "@/lib/sae/nro-contrato";
import type { WisproClientHit } from "@/lib/wispro-types";

export const dynamic = "force-dynamic";

const digitsOnly = (value: string) => value.replace(/\D/g, "");

const CLIENT_SEARCH_SELECT =
  "id, name, phone, cedula, nro_contrato, sae_abonado_id, wispro_id";
const CLIENT_SEARCH_SELECT_FALLBACK =
  "id, name, phone, cedula, sae_abonado_id, wispro_id";

export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id")?.trim() || "";
  const query = sanitizeClientSearchValue(
    request.nextUrl.searchParams.get("q") || "",
  );

  if (!id && query.length < CLIENT_IDENTITY_SEARCH_MIN_LENGTH) {
    return NextResponse.json({ clients: [] });
  }

  try {
    const supabase = getSupabaseAdmin();

    const runSearch = async (includeNroContrato: boolean) => {
      let requestQuery = supabase
        .from("clients")
        .select(includeNroContrato ? CLIENT_SEARCH_SELECT : CLIENT_SEARCH_SELECT_FALLBACK)
        .limit(20);

      if (id && /^\d+$/.test(id)) {
        requestQuery = requestQuery.eq("id", Number(id));
      } else if (id) {
        const identity = includeNroContrato
          ? `sae_abonado_id.eq.${id},wispro_id.eq.${id},nro_contrato.eq.${id}`
          : `sae_abonado_id.eq.${id},wispro_id.eq.${id}`;
        requestQuery = requestQuery.or(identity);
      } else {
        requestQuery = requestQuery.or(
          buildClientIdentityOrFilter(query, { includeNroContrato }),
        );
      }

      return requestQuery;
    };

    let { data, error } = await runSearch(true);
    if (error && isMissingNroContratoColumn(error.message)) {
      ({ data, error } = await runSearch(false));
    }

    if (error) {
      console.error("[CRM_CLIENT_SEARCH] failed", error);
      return NextResponse.json(
        { error: "No se pudieron buscar clientes" },
        { status: 500 },
      );
    }

    const clients: WisproClientHit[] = ((data || []) as unknown as Array<Record<string, unknown>>).map(
      (row) => ({
        id: String(row.sae_abonado_id || row.wispro_id || row.id),
        name: String(row.name || "Cliente"),
        national_identification_number:
          digitsOnly(typeof row.cedula === "string" ? row.cedula : "") || null,
        phone_mobile: typeof row.phone === "string" ? row.phone : null,
        nro_contrato:
          typeof row.nro_contrato === "string" && row.nro_contrato.trim()
            ? row.nro_contrato.trim()
            : null,
      }),
    );

    return NextResponse.json({ clients });
  } catch (error) {
    console.error("[CRM_CLIENT_SEARCH] unexpected", error);
    return NextResponse.json(
      { error: "No se pudieron buscar clientes" },
      { status: 500 },
    );
  }
}
