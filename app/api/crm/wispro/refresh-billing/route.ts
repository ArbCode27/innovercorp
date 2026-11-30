import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSupabaseAdmin } from "@/app/api/crm/_lib/supabase-admin";

const bodySchema = z.object({
  clientId: z.coerce.number().int().positive(),
  force: z.boolean().optional(),
});

export async function POST(req: NextRequest) {
  try {
    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Datos inválidos" },
        { status: 400 },
      );
    }

    const supabase = getSupabaseAdmin();
    const { data: client, error } = await supabase
      .from("clients")
      .select("id, name, account, wispro_id, envoicing, zone, plan")
      .eq("id", parsed.data.clientId)
      .maybeSingle();

    if (error) {
      return NextResponse.json(
        { error: "No se pudo cargar el cliente" },
        { status: 500 },
      );
    }

    if (!client) {
      return NextResponse.json(
        { error: "Cliente no encontrado" },
        { status: 404 },
      );
    }

    return NextResponse.json({
      ok: true,
      refreshed: false,
      skipped: true,
      reason: "disabled",
      client,
    });
  } catch (error) {
    console.error("[CRM_BILLING] unexpected", error);
    return NextResponse.json(
      { error: "No se pudo leer el cliente" },
      { status: 500 },
    );
  }
}
