import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifySmartOltCredentials } from "@/lib/smartolt/http";
import {
  loadSmartOltCredentials,
  loadSmartOltIntegrationRow,
  publicSmartOltIntegration,
  saveSmartOltIntegration,
} from "@/lib/smartolt/store";
import { requireCrmSession } from "../../_lib/crm-session";

export const dynamic = "force-dynamic";

const saveSchema = z.object({
  agent_id: z.coerce.number().int().positive().optional(),
  baseUrl: z.string().trim().min(8).max(300),
  apiToken: z.string().trim().max(500).optional(),
});

export const GET = async (request: NextRequest) => {
  const session = await requireCrmSession(request);
  if ("error" in session) return session.error;

  const row = await loadSmartOltIntegrationRow(session.supabase, session.organizationId);
  return NextResponse.json({ integration: publicSmartOltIntegration(row) });
};

export const PUT = async (request: NextRequest) => {
  const body = await request.json().catch(() => null);
  const parsed = saveSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Datos inválidos" },
      { status: 400 },
    );
  }

  const session = await requireCrmSession(request, {
    body,
    admin: true,
    adminMessage: "Solo un administrador puede conectar SmartOLT",
  });
  if ("error" in session) return session.error;

  const baseUrl = parsed.data.baseUrl;
  if (!/^https:\/\/[a-z0-9-]+\.smartolt\.com$/i.test(baseUrl.replace(/\/+$/, "").replace(/\/api$/i, ""))) {
    return NextResponse.json(
      { error: "La URL debe ser https://<subdominio>.smartolt.com" },
      { status: 400 },
    );
  }

  try {
    const saved = await saveSmartOltIntegration(session.supabase, {
      organizationId: session.organizationId,
      agentId: session.agent.id,
      apiToken: parsed.data.apiToken?.trim() || null,
      baseUrl,
    });
    const loaded = await loadSmartOltCredentials(session.supabase, session.organizationId);
    if (!loaded.credentials) {
      return NextResponse.json(
        { error: loaded.secretError || "No se guardó la API key", integration: saved },
        { status: 400 },
      );
    }
    const verified = await verifySmartOltCredentials(loaded.credentials);
    if (!verified.ok) {
      await session.supabase
        .from("organization_integrations")
        .update({ status: "error", last_error: verified.message, updated_at: new Date().toISOString() })
        .eq("organization_id", session.organizationId)
        .eq("provider", "smartolt");
      return NextResponse.json({ error: verified.message, integration: saved }, { status: 400 });
    }
    return NextResponse.json({ integration: saved });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "No se pudo guardar SmartOLT" },
      { status: 400 },
    );
  }
};
