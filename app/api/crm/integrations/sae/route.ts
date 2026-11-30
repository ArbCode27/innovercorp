import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { importSaeDirectoryPage } from "@/lib/sae/directory";
import { normalizeSaeBaseUrl, SAE_DEFAULT_BASE_URL } from "@/lib/sae/contract";
import { verifySaeCredentials } from "@/lib/sae/http";
import {
  disconnectSaeIntegration,
  listActiveSaeAccounts,
  listChildFranchises,
  loadSaeCredentials,
  loadSaeIntegrationRow,
  markSaeIntegrationVerified,
  publicIntegrationFromRow,
  saveSaeIntegration,
  syncSaeAccounts,
} from "@/lib/sae/store";
import { requireCrmSession } from "../../_lib/crm-session";

export const dynamic = "force-dynamic";

const connectSchema = z.object({
  agent_id: z.coerce.number().int().positive().optional(),
  apiToken: z.string().trim().min(4).max(500),
  apiConnect: z.string().trim().min(1).max(100),
  baseUrl: z.string().trim().max(300).optional(),
  testContractId: z.string().trim().max(100).nullable().optional(),
});

const kickoffDirectory = async (
  supabase: Parameters<typeof importSaeDirectoryPage>[0]["supabase"],
  organizationId: string,
) => {
  try {
    await importSaeDirectoryPage({
      supabase,
      organizationId,
      cursor: "start",
    });
  } catch (error) {
    console.error(
      "[SAE] directory_kickoff_failed",
      error instanceof Error ? error.message : error,
    );
  }
};

export const GET = async (request: NextRequest) => {
  const session = await requireCrmSession(request);
  if ("error" in session) return session.error;

  const row = await loadSaeIntegrationRow(session.supabase, session.organizationId);
  const accounts = await listActiveSaeAccounts(session.supabase, session.organizationId);
  const children = await listChildFranchises(session.supabase, session.organizationId);
  const franchises = await Promise.all(
    children.map(async (child) => {
      const integration = await loadSaeIntegrationRow(session.supabase, String(child.id));
      return {
        id: String(child.id),
        name: child.name,
        sae_franchise_name: child.sae_franchise_name,
        connected: integration?.status === "connected" && Boolean(integration.encrypted_secret),
      };
    }),
  );

  return NextResponse.json({
    integration: publicIntegrationFromRow(row),
    sae_accounts: accounts,
    franchises,
  });
};

export const POST = async (request: NextRequest) => {
  const body = await request.json().catch(() => ({}));
  const session = await requireCrmSession(request, { body });
  if ("error" in session) return session.error;

  const loaded = await loadSaeCredentials(session.supabase, session.organizationId);
  if (!loaded.credentials) {
    return NextResponse.json(
      { error: loaded.secretError || "SAE no está conectado" },
      { status: 400 },
    );
  }

  const verified = await verifySaeCredentials(loaded.credentials);
  if (!verified.ok) {
    const integration = await markSaeIntegrationVerified(
      session.supabase,
      session.organizationId,
      { status: "error", lastError: verified.message },
    );
    return NextResponse.json({ error: verified.message, integration }, { status: 400 });
  }

  const integration = await markSaeIntegrationVerified(
    session.supabase,
    session.organizationId,
    { status: "connected", lastError: null },
  );
  const saeAccounts = await syncSaeAccounts(
    session.supabase,
    session.organizationId,
    loaded.credentials,
  );
  await kickoffDirectory(session.supabase, session.organizationId);

  return NextResponse.json({
    integration,
    sae_accounts: saeAccounts,
  });
};

export const PUT = async (request: NextRequest) => {
  const body = await request.json().catch(() => null);
  const parsed = connectSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Datos inválidos" },
      { status: 400 },
    );
  }

  const session = await requireCrmSession(request, {
    body,
    admin: true,
    adminMessage: "Solo un administrador puede conectar o desconectar",
  });
  if ("error" in session) return session.error;

  let baseUrl = SAE_DEFAULT_BASE_URL;
  try {
    baseUrl = normalizeSaeBaseUrl(parsed.data.baseUrl || SAE_DEFAULT_BASE_URL);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "La URL base no es válida" },
      { status: 400 },
    );
  }

  const credentials = {
    apiToken: parsed.data.apiToken,
    apiConnect: parsed.data.apiConnect,
    baseUrl,
  };
  const verified = await verifySaeCredentials(credentials);
  if (!verified.ok) {
    return NextResponse.json({ error: verified.message }, { status: 400 });
  }

  const integration = await saveSaeIntegration(session.supabase, {
    organizationId: session.organizationId,
    agentId: Number(session.agent.id),
    apiToken: credentials.apiToken,
    apiConnect: credentials.apiConnect,
    baseUrl,
    testContractId: parsed.data.testContractId?.trim() || null,
  });
  const saeAccounts = await syncSaeAccounts(
    session.supabase,
    session.organizationId,
    credentials,
  );
  await kickoffDirectory(session.supabase, session.organizationId);

  return NextResponse.json({
    integration,
    sae_accounts: saeAccounts,
  });
};

export const DELETE = async (request: NextRequest) => {
  const body = await request.json().catch(() => ({}));
  const session = await requireCrmSession(request, {
    body,
    admin: true,
    adminMessage: "Solo un administrador puede conectar o desconectar",
  });
  if ("error" in session) return session.error;

  await disconnectSaeIntegration(session.supabase, session.organizationId);
  return NextResponse.json({ ok: true });
};
