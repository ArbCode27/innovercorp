import { NextRequest, NextResponse } from "next/server";
import { fetchSaeAbonadoCollection } from "@/lib/sae/http";
import { loadSaeCredentials } from "@/lib/sae/store";
import { requireCrmSession } from "../../../../_lib/crm-session";

export const dynamic = "force-dynamic";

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
  try {
    const result = await fetchSaeAbonadoCollection(loaded.credentials, id, "pagos", {
      fechaDesde: search.get("fechaDesde"),
      fechaHasta: search.get("fechaHasta"),
      incluirAnulados: search.get("incluirAnulados"),
      limit: search.get("limit"),
      cursor: search.get("cursor"),
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "No se pudieron leer los pagos" },
      { status: 502 },
    );
  }
};
