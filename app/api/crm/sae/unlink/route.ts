import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getInitials } from "@/app/crm/_lib/formatters";
import type { Client } from "@/app/crm/_lib/types";
import { requireCrmSession } from "../../_lib/crm-session";

export const dynamic = "force-dynamic";

const unlinkSchema = z.object({
  agent_id: z.coerce.number().int().positive().optional(),
  clientId: z.coerce.number().int().positive(),
});

export const POST = async (request: NextRequest) => {
  const body = await request.json().catch(() => null);
  const parsed = unlinkSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Datos inválidos" },
      { status: 400 },
    );
  }

  const session = await requireCrmSession(request, { body });
  if ("error" in session) return session.error;

  const { data: currentClient, error: lookupError } = await session.supabase
    .from("clients")
    .select("*")
    .eq("id", parsed.data.clientId)
    .maybeSingle<Client>();

  if (lookupError) {
    return NextResponse.json({ error: lookupError.message }, { status: 500 });
  }
  if (!currentClient) {
    return NextResponse.json({ error: "El cliente no existe" }, { status: 404 });
  }

  const hasSae = Boolean(String(currentClient.sae_abonado_id || "").trim());
  const hasWispro = Boolean(String(currentClient.wispro_id || "").trim());
  if (!hasSae && !hasWispro) {
    return NextResponse.json({ ok: true, client: currentClient });
  }

  const displayName =
    currentClient.wa_name?.trim() ||
    currentClient.name?.trim() ||
    "Número desconocido";

  const { data, error } = await session.supabase
    .from("clients")
    .update({
      sae_abonado_id: null,
      franquicia: null,
      cedula: null,
      wispro_id: null,
      envoicing: null,
      account: "Prospecto",
      zone: "Sin asignar",
      plan: "Sin asignar",
      name: displayName,
      initials: getInitials(displayName),
    })
    .eq("id", parsed.data.clientId)
    .select()
    .single<Client>();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, client: data });
};
