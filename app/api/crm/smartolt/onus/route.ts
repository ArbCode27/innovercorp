import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { linkClientOnu, listClientOnus, unlinkClientOnu } from "@/lib/smartolt/onus";
import { refreshPromisesOnRead } from "@/lib/smartolt/payment-promise";
import { enqueueOnuAction } from "@/lib/smartolt/tasks";
import { requireCrmSession } from "../../_lib/crm-session";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  agent_id: z.coerce.number().int().positive().optional(),
  action: z.enum(["link", "unlink", "enable", "disable"]),
  client_id: z.coerce.number().int().positive(),
  onu_external_id: z.string().trim().min(1).max(191),
});

const clientInOrganization = async (
  supabase: Parameters<typeof listClientOnus>[0],
  clientId: number,
  organizationId: string,
) => {
  const { data, error } = await supabase
    .from("clients")
    .select("id, organization_id")
    .eq("id", clientId)
    .maybeSingle<{ id: number; organization_id: string | null }>();
  if (error) throw new Error(error.message);
  if (!data) return false;
  return !data.organization_id || String(data.organization_id) === organizationId;
};

export const GET = async (request: NextRequest) => {
  const session = await requireCrmSession(request);
  if ("error" in session) return session.error;
  const clientId = Number(request.nextUrl.searchParams.get("client_id"));
  if (!Number.isInteger(clientId) || clientId <= 0) {
    return NextResponse.json({ error: "Cliente inválido" }, { status: 400 });
  }

  try {
    const allowed = await clientInOrganization(session.supabase, clientId, session.organizationId);
    if (!allowed) return NextResponse.json({ error: "Cliente no encontrado" }, { status: 404 });
    await refreshPromisesOnRead(session.supabase, session.organizationId, clientId);
    const onus = await listClientOnus(session.supabase, session.organizationId, clientId);
    return NextResponse.json({ onus });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "No se pudieron leer las ONUs" },
      { status: 500 },
    );
  }
};

export const POST = async (request: NextRequest) => {
  const body = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Datos inválidos" },
      { status: 400 },
    );
  }

  const session = await requireCrmSession(request, { body });
  if ("error" in session) return session.error;

  try {
    const allowed = await clientInOrganization(
      session.supabase,
      parsed.data.client_id,
      session.organizationId,
    );
    if (!allowed) return NextResponse.json({ error: "Cliente no encontrado" }, { status: 404 });

    if (parsed.data.action === "link") {
      const onu = await linkClientOnu(session.supabase, {
        organizationId: session.organizationId,
        clientId: parsed.data.client_id,
        onuExternalId: parsed.data.onu_external_id,
      });
      return NextResponse.json({ ok: true, onu });
    }

    if (parsed.data.action === "unlink") {
      await unlinkClientOnu(session.supabase, {
        organizationId: session.organizationId,
        clientId: parsed.data.client_id,
        onuExternalId: parsed.data.onu_external_id,
      });
      return NextResponse.json({ ok: true });
    }

    const queued = await enqueueOnuAction(session.supabase, {
      organizationId: session.organizationId,
      action: parsed.data.action,
      externalIds: [parsed.data.onu_external_id],
      clientIdByOnu: new Map([[parsed.data.onu_external_id.trim(), parsed.data.client_id]]),
      source: "manual",
      requestedBy: session.agent.id,
    });
    if (!queued.ok) {
      const message =
        queued.reason === "onu_busy"
          ? "Esa ONU ya tiene una operación en curso"
          : queued.reason === "smartolt_no_conectado"
            ? "SmartOLT no está conectado"
            : queued.reason || "SmartOLT no aceptó la operación";
      return NextResponse.json({ ok: false, error: message, task_id: queued.taskId }, { status: 409 });
    }
    return NextResponse.json({ ok: true, task_id: queued.taskId, queued: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "No se pudo actualizar la ONU" },
      { status: 400 },
    );
  }
};
