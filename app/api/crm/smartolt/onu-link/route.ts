import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { advanceOnuLinkRun, listOnuLinkItems, retryMissingOnuLinks } from "@/lib/smartolt/onu-link";
import { requireCrmSession } from "../../_lib/crm-session";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const advanceSchema = z.object({
  agent_id: z.coerce.number().int().positive().optional(),
  action: z.enum(["advance", "retry_missing"]).default("advance"),
  runId: z.string().uuid().nullable().optional(),
  client_ids: z.array(z.coerce.number().int().positive()).max(200).optional(),
});

export const GET = async (request: NextRequest) => {
  const session = await requireCrmSession(request, {
    admin: true,
    adminMessage: "Solo un administrador puede ver la cola de ONU",
  });
  if ("error" in session) return session.error;

  const status = request.nextUrl.searchParams.get("status") || "pendiente";
  const page = Number(request.nextUrl.searchParams.get("page") || "1");

  try {
    const result = await listOnuLinkItems({
      supabase: session.supabase,
      organizationId: session.organizationId,
      status,
      page,
    });
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "No se pudo leer la cola" },
      { status: 400 },
    );
  }
};

export const POST = async (request: NextRequest) => {
  const body = await request.json().catch(() => null);
  const parsed = advanceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Datos inválidos" },
      { status: 400 },
    );
  }

  const session = await requireCrmSession(request, {
    body,
    admin: true,
    adminMessage: "Solo un administrador puede vincular ONU",
  });
  if ("error" in session) return session.error;

  try {
    if (parsed.data.action === "retry_missing") {
      const result = await retryMissingOnuLinks({
        supabase: session.supabase,
        organizationId: session.organizationId,
        clientIds: parsed.data.client_ids,
      });
      return NextResponse.json({ ok: true, ...result });
    }

    const result = await advanceOnuLinkRun({
      supabase: session.supabase,
      organizationId: session.organizationId,
      runId: parsed.data.runId,
    });
    if (!result.ok) {
      return NextResponse.json(result, { status: 502 });
    }
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "No se pudo vincular las ONU" },
      { status: 400 },
    );
  }
};
