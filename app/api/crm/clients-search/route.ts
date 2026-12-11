import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/app/api/crm/_lib/supabase-admin";
import type { WisproClientHit } from "@/lib/wispro-types";

export const dynamic = "force-dynamic";

const digitsOnly = (value: string) => value.replace(/\D/g, "");

export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id")?.trim() || "";
  const query = request.nextUrl.searchParams.get("q")?.trim() || "";

  if (!id && query.length < 2) {
    return NextResponse.json({ clients: [] });
  }

  try {
    const supabase = getSupabaseAdmin();
    let requestQuery = supabase
      .from("clients")
      .select("id, name, phone, cedula, sae_abonado_id, wispro_id")
      .limit(20);

    if (id && /^\d+$/.test(id)) {
      requestQuery = requestQuery.eq("id", Number(id));
    } else if (id) {
      requestQuery = requestQuery.or(
        `sae_abonado_id.eq.${id},wispro_id.eq.${id}`,
      );
    } else {
      const digits = digitsOnly(query);
      const pattern = `%${query.replace(/[%_]/g, "")}%`;
      requestQuery =
        digits.length >= 5
          ? requestQuery.ilike("cedula", `%${digits}%`)
          : requestQuery.ilike("name", pattern);
    }

    const { data, error } = await requestQuery;
    if (error) {
      console.error("[CRM_CLIENT_SEARCH] failed", error);
      return NextResponse.json(
        { error: "No se pudieron buscar clientes" },
        { status: 500 },
      );
    }

    const clients: WisproClientHit[] = (data || []).map((row) => ({
      id: String(row.sae_abonado_id || row.wispro_id || row.id),
      name: String(row.name || "Cliente"),
      national_identification_number:
        digitsOnly(typeof row.cedula === "string" ? row.cedula : "") || null,
      phone_mobile: typeof row.phone === "string" ? row.phone : null,
    }));

    return NextResponse.json({ clients });
  } catch (error) {
    console.error("[CRM_CLIENT_SEARCH] unexpected", error);
    return NextResponse.json(
      { error: "No se pudieron buscar clientes" },
      { status: 500 },
    );
  }
}
