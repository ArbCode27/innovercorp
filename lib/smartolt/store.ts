import type { SupabaseClient } from "@supabase/supabase-js";
import {
  decryptIntegrationSecret,
  encryptIntegrationSecret,
} from "@/lib/integration-secrets";
import { normalizeSmartOltBaseUrl, type SmartOltCredentials } from "./http";

const PROVIDER = "smartolt";

type SmartOltIntegrationRow = {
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

export type SmartOltPublicIntegration = {
  id: string;
  organization_id: string;
  provider: "smartolt";
  status: string;
  config: { base_url: string };
  has_credentials: boolean;
  last_verified_at: string | null;
  last_error: string | null;
};

const asRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
};

const readBaseUrl = (config: unknown) => {
  const record = asRecord(config);
  const base = typeof record?.base_url === "string" ? record.base_url.trim() : "";
  return base ? normalizeSmartOltBaseUrl(base) : "";
};

const toPublic = (row: SmartOltIntegrationRow | null): SmartOltPublicIntegration | null => {
  if (!row) return null;
  return {
    id: String(row.id),
    organization_id: String(row.organization_id),
    provider: "smartolt",
    status: String(row.status || ""),
    config: { base_url: readBaseUrl(row.config) },
    has_credentials: Boolean(row.encrypted_secret),
    last_verified_at: row.last_verified_at,
    last_error: row.last_error,
  };
};

export const loadSmartOltIntegrationRow = async (
  supabase: SupabaseClient,
  organizationId: string,
) => {
  const { data, error } = await supabase
    .from("organization_integrations")
    .select(
      "id, organization_id, provider, status, config, encrypted_secret, last_verified_at, last_error, configured_by",
    )
    .eq("organization_id", organizationId)
    .eq("provider", PROVIDER)
    .maybeSingle<SmartOltIntegrationRow>();

  if (error) throw new Error(error.message);
  return data;
};

export const loadSmartOltCredentials = async (
  supabase: SupabaseClient,
  organizationId: string,
) => {
  const row = await loadSmartOltIntegrationRow(supabase, organizationId);
  if (!row?.encrypted_secret) {
    return { row, credentials: null as SmartOltCredentials | null, secretError: null as string | null };
  }

  try {
    const secret = asRecord(JSON.parse(decryptIntegrationSecret(row.encrypted_secret)));
    const apiToken = typeof secret?.apiToken === "string" ? secret.apiToken.trim() : "";
    const baseUrl = readBaseUrl(row.config);
    if (!apiToken || !baseUrl) {
      return {
        row,
        credentials: null,
        secretError: "Falta el subdominio o la API key de SmartOLT",
      };
    }
    return {
      row,
      credentials: { apiToken, baseUrl } satisfies SmartOltCredentials,
      secretError: null,
    };
  } catch (error) {
    return {
      row,
      credentials: null,
      secretError: error instanceof Error ? error.message : "No se pudieron leer las credenciales",
    };
  }
};

export const saveSmartOltIntegration = async (
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    agentId: number;
    apiToken: string | null;
    baseUrl: string;
  },
) => {
  const existing = await loadSmartOltIntegrationRow(supabase, input.organizationId);
  const now = new Date().toISOString();
  const nextToken = input.apiToken?.trim() || "";
  let encrypted = existing?.encrypted_secret || null;
  if (nextToken) {
    encrypted = encryptIntegrationSecret(JSON.stringify({ apiToken: nextToken }));
  }
  if (!encrypted) {
    throw new Error("Indica la API key de SmartOLT");
  }

  const payload = {
    organization_id: input.organizationId,
    provider: PROVIDER,
    status: "connected",
    config: { base_url: normalizeSmartOltBaseUrl(input.baseUrl) },
    encrypted_secret: encrypted,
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
    .maybeSingle<SmartOltIntegrationRow>();

  if (error) throw new Error(error.message);
  return toPublic(data);
};

export const publicSmartOltIntegration = toPublic;
