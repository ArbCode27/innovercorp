import { NextRequest, NextResponse } from "next/server";
import { SaeApiError } from "@/lib/sae/http";
import { loadSaeAbonadoBundle } from "@/lib/sae/profile";
import { loadSaeCredentials } from "@/lib/sae/store";
import { requireCrmSession } from "../../../_lib/crm-session";

export const dynamic = "force-dynamic";

/**
 * Ficha de abonado (solo lectura).
 * Usa GET /v1/abonados/{id} + /saldo + /servicios (+ /estado-cuenta si se pide).
 * No expone Api-Token / Api-Connect.
 */
export const GET = async (
  request: NextRequest,
  context: { params: Promise<{ abonadoId: string }> },
) => {
  const session = await requireCrmSession(request);
  if ("error" in session) return session.error;

  const { abonadoId } = await context.params;
  const id = decodeURIComponent(abonadoId || "").trim();
  if (!id) {
    return NextResponse.json({ error: "Abonado inválido" }, { status: 400 });
  }

  const loaded = await loadSaeCredentials(session.supabase, session.organizationId);
  if (!loaded.credentials || loaded.row?.status !== "connected") {
    return NextResponse.json({ error: "SAE no está conectado" }, { status: 409 });
  }

  const includeEstadoCuenta =
    new URL(request.url).searchParams.get("include_estado_cuenta") === "true";

  try {
    const bundle = await loadSaeAbonadoBundle(
      loaded.credentials,
      id,
      includeEstadoCuenta,
    );
    return NextResponse.json({ success: true, ...bundle });
  } catch (error) {
    if (error instanceof SaeApiError && error.status === 404) {
      return NextResponse.json({ error: "No se encontró el abonado" }, { status: 404 });
    }
    const status = error instanceof SaeApiError ? error.status : 502;
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "No se pudo consultar el abonado",
      },
      { status: status >= 400 && status < 600 ? status : 502 },
    );
  }
};
