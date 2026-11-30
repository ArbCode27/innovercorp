import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { importSaeDirectoryPage } from "@/lib/sae/directory";
import { requireCrmSession } from "../../_lib/crm-session";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const syncSchema = z.object({
  agent_id: z.coerce.number().int().positive().optional(),
  provider: z.literal("sae"),
  cursor: z.string().trim().max(500).nullable().optional(),
  runId: z.string().uuid().nullable().optional(),
  franchise: z.string().trim().max(80).nullable().optional(),
});

export const POST = async (request: NextRequest) => {
  const body = await request.json().catch(() => null);
  const parsed = syncSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Datos inválidos" },
      { status: 400 },
    );
  }

  const session = await requireCrmSession(request, {
    body,
    admin: true,
    adminMessage: "Solo un administrador puede importar contratos",
  });
  if ("error" in session) return session.error;

  try {
    const result = await importSaeDirectoryPage({
      supabase: session.supabase,
      organizationId: session.organizationId,
      cursor: parsed.data.cursor,
      runId: parsed.data.runId,
      franchiseId: parsed.data.franchise,
    });

    if (!result.ok) {
      return NextResponse.json(result, { status: 502 });
    }

    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "No se pudo importar el padrón" },
      { status: 400 },
    );
  }
};
