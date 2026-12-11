import type { SupabaseClient } from "@supabase/supabase-js";
import { officialReceptorBank } from "@/app/crm/_lib/payments";
import {
  decryptIntegrationSecret,
  encryptIntegrationSecret,
} from "@/lib/integration-secrets";
import {
  asRecord,
  parseSaeSecret,
  readChannelAccounts,
  readSaePublicConfig,
  SAE_ASSIGNABLE_CHANNELS,
  type SaeAssignableChannel,
  SAE_DEFAULT_BASE_URL,
  type SaeBankAccount,
} from "./contract";
import { fetchSaeBankAccounts, type SaeCredentials } from "./http";

export type SaeIntegrationRow = {
  id: string;
  organization_id: string;
  provider: string;
  status: string;
  config: unknown;
  encrypted_secret: string | null;
  last_verified_at: string | null;
  last_error: string | null;
  configured_by: number | null;
};

export type SaePublicIntegration = {
  id: string;
  organization_id: string;
  provider: "sae";
  status: string;
  config: {
    base_url: string;
    test_contract_id: string | null;
    channel_accounts: Partial<Record<SaeAssignableChannel, string>>;
  };
  has_credentials: boolean;
  last_verified_at: string | null;
  last_error: string | null;
  configured_by: number | null;
};

export type SaeAccountRow = {
  id_cuba: string;
  banco: string | null;
  numero_cuenta: string | null;
  receptor_bank: string | null;
  is_active: boolean;
  sort_order: number;
};

const toPublicIntegration = (row: SaeIntegrationRow | null): SaePublicIntegration | null => {
  if (!row) return null;
  return {
    id: String(row.id),
    organization_id: String(row.organization_id),
    provider: "sae",
    status: String(row.status || ""),
    config: readSaePublicConfig(row.config),
    has_credentials: Boolean(row.encrypted_secret),
    last_verified_at: row.last_verified_at,
    last_error: row.last_error,
    configured_by: row.configured_by == null ? null : Number(row.configured_by),
  };
};

export const loadSaeIntegrationRow = async (
  supabase: SupabaseClient,
  organizationId: string,
) => {
  const { data, error } = await supabase
    .from("organization_integrations")
    .select(
      "id, organization_id, provider, status, config, encrypted_secret, last_verified_at, last_error, configured_by",
    )
    .eq("organization_id", organizationId)
    .eq("provider", "sae")
    .maybeSingle<SaeIntegrationRow>();

  if (error) throw new Error(error.message);
  return data;
};

export const loadSaeCredentials = async (
  supabase: SupabaseClient,
  organizationId: string,
) => {
  const row = await loadSaeIntegrationRow(supabase, organizationId);
  if (!row?.encrypted_secret) {
    return { row, credentials: null as SaeCredentials | null, secretError: null as string | null };
  }

  try {
    const parsed = parseSaeSecret(decryptIntegrationSecret(row.encrypted_secret));
    const config = readSaePublicConfig(row.config);
    return {
      row,
      credentials: {
        apiToken: parsed.apiToken,
        apiConnect: parsed.apiConnect,
        baseUrl: config.base_url || SAE_DEFAULT_BASE_URL,
        testContractId: config.test_contract_id,
      } satisfies SaeCredentials,
      secretError: null,
    };
  } catch (error) {
    return {
      row,
      credentials: null,
      secretError:
        error instanceof Error
          ? error.message
          : "No se pudieron leer las credenciales",
    };
  }
};

export const saveSaeIntegration = async (
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    agentId: number;
    apiToken: string;
    apiConnect: string;
    baseUrl: string;
    testContractId: string | null;
  },
) => {
  const now = new Date().toISOString();
  const existing = await loadSaeIntegrationRow(supabase, input.organizationId);
  const payload = {
    organization_id: input.organizationId,
    provider: "sae",
    status: "connected",
    config: {
      base_url: input.baseUrl,
      test_contract_id: input.testContractId,
      channel_accounts: readChannelAccounts(existing?.config),
    },
    encrypted_secret: encryptIntegrationSecret(
      JSON.stringify({
        apiToken: input.apiToken,
        apiConnect: input.apiConnect,
      }),
    ),
    last_verified_at: now,
    last_error: null,
    configured_by: input.agentId,
    updated_at: now,
  };

  const { data, error } = await supabase
    .from("organization_integrations")
    .upsert(payload, { onConflict: "organization_id,provider" })
    .select(
      "id, organization_id, provider, status, config, encrypted_secret, last_verified_at, last_error, configured_by",
    )
    .maybeSingle<SaeIntegrationRow>();

  if (error) throw new Error(error.message);
  return toPublicIntegration(data);
};

export const markSaeIntegrationVerified = async (
  supabase: SupabaseClient,
  organizationId: string,
  patch: { status: string; lastError: string | null },
) => {
  const now = new Date().toISOString();
  const update: Record<string, unknown> = {
    status: patch.status,
    last_error: patch.lastError,
    updated_at: now,
  };
  if (patch.status === "connected") {
    update.last_verified_at = now;
  }

  const { data, error } = await supabase
    .from("organization_integrations")
    .update(update)
    .eq("organization_id", organizationId)
    .eq("provider", "sae")
    .select(
      "id, organization_id, provider, status, config, encrypted_secret, last_verified_at, last_error, configured_by",
    )
    .maybeSingle<SaeIntegrationRow>();

  if (error) throw new Error(error.message);
  return toPublicIntegration(data);
};

export const disconnectSaeIntegration = async (
  supabase: SupabaseClient,
  organizationId: string,
) => {
  const { error: accountsError } = await supabase
    .from("organization_sae_accounts")
    .update({ is_active: false })
    .eq("organization_id", organizationId);

  if (accountsError) throw new Error(accountsError.message);

  const { error } = await supabase
    .from("organization_integrations")
    .delete()
    .eq("organization_id", organizationId)
    .eq("provider", "sae");

  if (error) throw new Error(error.message);
};

const mapSaeAccountRow = (
  account: SaeBankAccount,
  index: number,
  isActive: boolean,
  syncedAt: string,
  organizationId: string,
) => ({
  organization_id: organizationId,
  id_cuba: account.id_cuba,
  banco: account.banco || null,
  numero_cuenta: account.numero_cuenta || null,
  receptor_bank: officialReceptorBank(account.banco),
  is_active: isActive,
  sort_order: index,
  synced_at: syncedAt,
});

export const syncSaeAccounts = async (
  supabase: SupabaseClient,
  organizationId: string,
  credentials: SaeCredentials,
) => {
  let accounts: SaeBankAccount[];
  try {
    accounts = await fetchSaeBankAccounts(credentials);
  } catch (error) {
    return {
      count: 0,
      accounts: [] as SaeAccountRow[],
      error: error instanceof Error ? error.message : "No se pudo sincronizar el catálogo",
    };
  }

  const { data: current, error: currentError } = await supabase
    .from("organization_sae_accounts")
    .select("id_cuba, is_active")
    .eq("organization_id", organizationId);

  if (currentError) {
    return { count: 0, accounts: [] as SaeAccountRow[], error: currentError.message };
  }

  const activeById = new Map(
    (current || []).map((row) => [String(row.id_cuba), Boolean(row.is_active)]),
  );
  const now = new Date().toISOString();
  const rows = accounts.map((account, index) =>
    mapSaeAccountRow(
      account,
      index,
      activeById.get(account.id_cuba) ?? false,
      now,
      organizationId,
    ),
  );

  for (let index = 0; index < rows.length; index += 200) {
    const slice = rows.slice(index, index + 200);
    const { error } = await supabase
      .from("organization_sae_accounts")
      .upsert(slice, { onConflict: "organization_id,id_cuba" });
    if (error) return { count: 0, accounts: [] as SaeAccountRow[], error: error.message };
  }

  const keep = new Set(rows.map((row) => row.id_cuba));
  const stale = (current || [])
    .map((row) => String(row.id_cuba))
    .filter((id) => !keep.has(id));

  if (stale.length) {
    const { error } = await supabase
      .from("organization_sae_accounts")
      .update({ is_active: false, synced_at: now })
      .eq("organization_id", organizationId)
      .in("id_cuba", stale);
    if (error) return { count: rows.length, accounts: [] as SaeAccountRow[], error: error.message };
  }

  return {
    count: rows.length,
    accounts: rows.map((row) => ({
      id_cuba: row.id_cuba,
      banco: row.banco,
      numero_cuenta: row.numero_cuenta,
      receptor_bank: row.receptor_bank,
      is_active: row.is_active,
      sort_order: row.sort_order,
    })),
    error: null as string | null,
  };
};

export const setActiveSaeAccounts = async (
  supabase: SupabaseClient,
  organizationId: string,
  activeIds: string[],
) => {
  const selected = [...new Set(activeIds.map((id) => id.trim()).filter(Boolean))];
  const { data: existing, error: listError } = await supabase
    .from("organization_sae_accounts")
    .select("id_cuba")
    .eq("organization_id", organizationId);

  if (listError) throw new Error(listError.message);

  const known = new Set((existing || []).map((row) => String(row.id_cuba)));
  const unknown = selected.filter((id) => !known.has(id));
  if (unknown.length) {
    throw new Error("Hay cuentas que no están en el catálogo importado");
  }

  const now = new Date().toISOString();
  const { error: clearError } = await supabase
    .from("organization_sae_accounts")
    .update({ is_active: false, synced_at: now })
    .eq("organization_id", organizationId);

  if (clearError) throw new Error(clearError.message);

  if (selected.length) {
    const { error } = await supabase
      .from("organization_sae_accounts")
      .update({ is_active: true, synced_at: now })
      .eq("organization_id", organizationId)
      .in("id_cuba", selected);
    if (error) throw new Error(error.message);
  }

  return listActiveSaeAccounts(supabase, organizationId);
};

export const loadSaeChannelAccounts = async (
  supabase: SupabaseClient,
  organizationId: string,
) => {
  const row = await loadSaeIntegrationRow(supabase, organizationId);
  return readChannelAccounts(row?.config);
};

export const saveSaeChannelAccounts = async (
  supabase: SupabaseClient,
  organizationId: string,
  channelAccounts: Partial<Record<SaeAssignableChannel, string | null>>,
) => {
  const row = await loadSaeIntegrationRow(supabase, organizationId);
  if (!row) throw new Error("SAE no está conectado");

  const nextAccounts: Partial<Record<SaeAssignableChannel, string>> = {};
  for (const channel of SAE_ASSIGNABLE_CHANNELS) {
    const id = String(channelAccounts[channel] || "").trim();
    if (id) nextAccounts[channel] = id;
  }

  const config = {
    ...(asRecord(row.config) || {}),
    channel_accounts: nextAccounts,
  };
  const { data, error } = await supabase
    .from("organization_integrations")
    .update({ config, updated_at: new Date().toISOString() })
    .eq("organization_id", organizationId)
    .eq("provider", "sae")
    .select(
      "id, organization_id, provider, status, config, encrypted_secret, last_verified_at, last_error, configured_by",
    )
    .maybeSingle<SaeIntegrationRow>();

  if (error) throw new Error(error.message);
  return toPublicIntegration(data);
};

export const listActiveSaeAccounts = async (
  supabase: SupabaseClient,
  organizationId: string,
) => {
  const { data, error } = await supabase
    .from("organization_sae_accounts")
    .select("id_cuba, banco, numero_cuenta, receptor_bank, is_active, sort_order")
    .eq("organization_id", organizationId)
    .eq("is_active", true)
    .order("sort_order", { ascending: true });

  if (error) throw new Error(error.message);
  return (data || []) as SaeAccountRow[];
};

export const toPaymentInstruction = (account: SaeAccountRow) => {
  const number = String(account.numero_cuenta || "").trim();
  if (!number) return null;
  const title = String(account.receptor_bank || account.banco || "").trim();
  return {
    id: `sae:${account.id_cuba}`,
    title,
    currency: "VES" as const,
    read_only: true,
    fields: [
      { label: "Banco", value: title },
      { label: "Número de cuenta", value: number },
    ],
  };
};

export const resolveRootOrganizationId = async (supabase: SupabaseClient) => {
  const { data, error } = await supabase
    .from("organizations")
    .select("id, parent_organization_id")
    .limit(50);

  if (error) throw new Error(error.message);
  const rows = data || [];
  const root = rows.find((row) => !row.parent_organization_id) || rows[0];
  return root?.id ? String(root.id) : null;
};

export const loadOrganization = async (
  supabase: SupabaseClient,
  organizationId: string,
) => {
  const { data, error } = await supabase
    .from("organizations")
    .select("id, name, parent_organization_id, sae_franchise_name")
    .eq("id", organizationId)
    .maybeSingle<{
      id: string;
      name: string | null;
      parent_organization_id: string | null;
      sae_franchise_name: string | null;
    }>();

  if (error) throw new Error(error.message);
  return data;
};

export const listChildFranchises = async (
  supabase: SupabaseClient,
  organizationId: string,
) => {
  const { data, error } = await supabase
    .from("organizations")
    .select("id, name, parent_organization_id, sae_franchise_name")
    .eq("parent_organization_id", organizationId);

  if (error) throw new Error(error.message);
  return data || [];
};

export const publicIntegrationFromRow = toPublicIntegration;

export const readStoredResult = (payload: unknown) => {
  const record = asRecord(payload);
  const data = asRecord(record?.data);
  if (!data) return payload ?? null;
  return {
    resultado: data.resultado ?? null,
    info: data.info ?? null,
  };
};
