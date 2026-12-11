import { NextRequest, NextResponse } from "next/server";
import { getSaeAbonadoServicios, SaeApiError } from "@/lib/sae/http";
import { loadSaeCredentials } from "@/lib/sae/store";
import { requireCrmSession } from "../../../../_lib/crm-session";

export const dynamic = "force-dynamic";

/** `GET /v1/abonados/{abonadoId}/servicios` vía CRM. */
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

  const estadoServicio = new URL(request.url).searchParams.get("estadoServicio");

  try {
    const result = await getSaeAbonadoServicios(loaded.credentials, id, {
      estadoServicio,
    });
    return NextResponse.json({
      success: true,
      data: result.data || [],
      resumen: result.resumen || null,
    });
  } catch (error) {
    const status = error instanceof SaeApiError ? error.status : 502;
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "No se pudieron consultar los servicios",
      },
      { status: status >= 400 && status < 600 ? status : 502 },
    );
  }
};
