import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSupabaseAdmin } from "@/app/api/crm/_lib/supabase-admin";
import type { WisproSearchResult } from "@/app/crm/_lib/types";

const searchSchema = z.object({
  query: z.string().trim().optional(),
  cedula: z.string().trim().optional(),
});

const digitsOnly = (value: string) => value.replace(/\D/g, "");

const accountStatus = (
  value: string | null,
): WisproSearchResult["invoicing"]["accountStatus"] => {
  if (
    value === "Al día" ||
    value === "Con deuda" ||
    value === "Suspendido" ||
    value === "Prospecto"
  ) {
    return value;
  }
  return "Al día";
};

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = searchSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Datos inválidos" },
        { status: 400 },
      );
    }

    const raw = (parsed.data.query || parsed.data.cedula || "").trim();
    if (raw.length < 2) {
      return NextResponse.json(
        { error: "Ingresa al menos 2 caracteres para buscar" },
        { status: 400 },
      );
    }

    const supabase = getSupabaseAdmin();
    const digits = digitsOnly(raw);
    const pattern = `%${raw.replace(/[%_]/g, "")}%`;
    let query = supabase
      .from("clients")
      .select("id, name, phone, zone, account, cedula, wispro_id")
      .limit(20);

    query =
      digits.length >= 5
        ? query.ilike("cedula", `%${digits}%`)
        : query.ilike("name", pattern);

    const { data, error } = await query;
    if (error) {
      console.error("[CRM_CLIENT_SEARCH] failed", error);
      return NextResponse.json(
        { error: "No se pudo buscar el cliente en el CRM" },
        { status: 500 },
      );
    }

    const results: WisproSearchResult[] = (data || []).map((row) => {
      const status = accountStatus(
        typeof row.account === "string" ? row.account : null,
      );
      const cedula =
        digitsOnly(typeof row.cedula === "string" ? row.cedula : "") || "";
      return {
        customer: {
          id: String(row.wispro_id || row.id),
          name: String(row.name || "Cliente"),
          national_identification_number: cedula,
          phone_mobile: typeof row.phone === "string" ? row.phone : null,
          zone_name: typeof row.zone === "string" ? row.zone : null,
        },
        invoicing: {
          debt: 0,
          hasDebt: status === "Con deuda" || status === "Suspendido",
          accountStatus: status,
          serviceSuspended: status === "Suspendido",
          contractState: null,
          snapshot: null,
        },
      };
    });

    return NextResponse.json({ data: results });
  } catch (error) {
    console.error("[CRM_CLIENT_SEARCH] unexpected_error", error);
    return NextResponse.json(
      { error: "Error interno al buscar el cliente" },
      { status: 500 },
    );
  }
}
