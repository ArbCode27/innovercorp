import { NextRequest, NextResponse } from "next/server";
import { purgeWisproFromClients } from "@/lib/purge-wispro-clients";
import { requireCrmSession } from "../../_lib/crm-session";

export const dynamic = "force-dynamic";

/**
 * Elimina wispro_id / envoicing de los clientes de la organización.
 * Solo admin. No toca sae_abonado_id ni WhatsApp.
 */
export const POST = async (request: NextRequest) => {
  const body = await request.json().catch(() => ({}));
  const session = await requireCrmSession(request, {
    body,
    admin: true,
    adminMessage: "Solo un administrador puede limpiar datos Wispro",
  });
  if ("error" in session) return session.error;

  try {
    const result = await purgeWisproFromClients(session.supabase, {
      organizationId: session.organizationId,
    });
    console.info("[PURGE_WISPRO] completed", {
      organizationId: session.organizationId,
      agentId: session.agent.id,
      ...result,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "No se pudieron limpiar los datos Wispro",
      },
      { status: 500 },
    );
  }
};
