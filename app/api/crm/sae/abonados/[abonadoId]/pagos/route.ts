import { NextRequest, NextResponse } from "next/server";
import { getSaeAbonadoPagos, SaeApiError } from "@/lib/sae/http";
import { loadSaeCredentials } from "@/lib/sae/store";
import { requireCrmSession } from "../../../../_lib/crm-session";

export const dynamic = "force-dynamic";

/** `GET /v1/abonados/{abonadoId}/pagos` vía CRM. */
export const GET = async (
  request: NextRequest,
  context: { params: Promise<{ abonadoId: string }> },
) => {
  const session = await requireCrmSession(request);
  if ("error" in session) return session.error;

  const { abonadoId } = await context.params;
  const id = decodeURIComponent(abonadoId || "").trim();
  if (!id) return NextResponse.json({ error: "Abonado inválido" }, { status: 400 });

  const loaded = await loadSaeCredentials(session.supabase, session.organizationId);
  if (!loaded.credentials || loaded.row?.status !== "connected") {
    return NextResponse.json({ error: "SAE no está conectado" }, { status: 409 });
  }

  const search = new URL(request.url).searchParams;
  const limitRaw = search.get("limit");
  const limit = limitRaw ? Number(limitRaw) : undefined;
  const incluirAnuladosRaw = search.get("incluirAnulados");
  const incluirAnulados =
    incluirAnuladosRaw === "true"
      ? true
      : incluirAnuladosRaw === "false"
        ? false
        : null;

  try {
    const result = await getSaeAbonadoPagos(loaded.credentials, id, {
      fechaDesde: search.get("fechaDesde"),
      fechaHasta: search.get("fechaHasta"),
      incluirAnulados,
      limit: Number.isFinite(limit) ? limit : null,
      cursor: search.get("cursor"),
    });
    return NextResponse.json({
      success: true,
      data: result.data || [],
      pagination: result.pagination || null,
    });
  } catch (error) {
    const status = error instanceof SaeApiError ? error.status : 502;
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "No se pudieron leer los pagos",
      },
      { status: status >= 400 && status < 600 ? status : 502 },
    );
  }
};
