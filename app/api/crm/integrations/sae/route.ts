import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { importSaeDirectoryPage } from "@/lib/sae/directory";
import { normalizeSaeBaseUrl, SAE_ASSIGNABLE_CHANNELS, SAE_DEFAULT_BASE_URL } from "@/lib/sae/contract";
import { verifySaeCredentials } from "@/lib/sae/http";
import {
  disconnectSaeIntegration,
  listActiveSaeAccounts,
  listChildFranchises,
  loadSaeCredentials,
  loadSaeIntegrationRow,
  markSaeIntegrationVerified,
  publicIntegrationFromRow,
  saveSaeChannelAccounts,
  saveSaeIntegration,
  setActiveSaeAccounts,
  syncSaeAccounts,
} from "@/lib/sae/store";
import { requireCrmSession } from "../../_lib/crm-session";

export const dynamic = "force-dynamic";

const channelAccountSchema = z.string().trim().max(80).nullable().optional();

const channelAccountsSchema = z.object({
  agent_id: z.coerce.number().int().positive().optional(),
  channel_accounts: z.object({
    Binance: channelAccountSchema,
    "Tarjeta de Débito": channelAccountSchema,
    Zelle: channelAccountSchema,
    PayPal: channelAccountSchema,
  }),
});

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

  const action =
    body && typeof body === "object" && "action" in body ? String(body.action || "") : "";
  if (action === "preview_accounts" || action === "sync_accounts") {
    const saeAccounts = await syncSaeAccounts(
      session.supabase,
      session.organizationId,
      loaded.credentials,
    );
    return NextResponse.json({
      integration: publicIntegrationFromRow(loaded.row),
      sae_accounts: saeAccounts,
    });
  }

  if (action === "activate_accounts") {
    const admin = await requireCrmSession(request, {
      body,
      admin: true,
      adminMessage: "Solo un administrador puede activar cuentas",
    });
    if ("error" in admin) return admin.error;

    const ids = Array.isArray((body as { active_ids?: unknown }).active_ids)
      ? (body as { active_ids: unknown[] }).active_ids
          .map((id) => String(id || "").trim())
          .filter(Boolean)
      : null;
    if (!ids || ids.length > 200) {
      return NextResponse.json({ error: "Selecciona las cuentas a activar" }, { status: 400 });
    }

    try {
      const accounts = await setActiveSaeAccounts(
        session.supabase,
        session.organizationId,
        ids,
      );
      return NextResponse.json({ ok: true, sae_accounts: accounts });
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : "No se pudieron activar las cuentas" },
        { status: 400 },
      );
    }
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

export const PATCH = async (request: NextRequest) => {
  const body = await request.json().catch(() => null);
  const parsed = channelAccountsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Datos inválidos" },
      { status: 400 },
    );
  }

  const session = await requireCrmSession(request, {
    body,
    admin: true,
    adminMessage: "Solo un administrador puede asignar las cuentas",
  });
  if ("error" in session) return session.error;

  const accounts = await listActiveSaeAccounts(session.supabase, session.organizationId);
  const known = new Set(accounts.map((account) => account.id_cuba));
  for (const channel of SAE_ASSIGNABLE_CHANNELS) {
    const id = parsed.data.channel_accounts[channel];
    if (id && !known.has(id)) {
      return NextResponse.json(
        { error: `La cuenta de ${channel} no está en el catálogo importado` },
        { status: 400 },
      );
    }
  }

  const integration = await saveSaeChannelAccounts(
    session.supabase,
    session.organizationId,
    parsed.data.channel_accounts,
  );
  return NextResponse.json({ integration, sae_accounts: accounts });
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
