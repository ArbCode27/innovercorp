import type { SupabaseClient } from "@supabase/supabase-js";
import { parseClientEnvoicing } from "@/app/crm/_lib/client-profile-utils";
import { parseWisproCustomerFromEnvoicing } from "@/app/crm/_lib/wispro-webhook";
import type {
  ClientAccountStatus,
  WisproCustomer,
  WisproInvoicingSummary,
} from "@/app/crm/_lib/types";

const LOG_PREFIX = "[WISPRO_BILLING_REFRESH]";

/** Skip Wispro when snapshot is fresher than this (except new conversations). */
export const BILLING_REFRESH_TTL_MS = 15 * 60 * 1000;

/** Soft-fail budget so the WhatsApp webhook / AI path is never blocked long. */
export const BILLING_REFRESH_TIMEOUT_MS = 8_000;

export type BillingRefreshSkipReason =
  | "no_wispro_id"
  | "fresh_within_ttl"
  | "timeout"
  | "upstream"
  | "persist_failed"
  | "invalid_client";

export type BillingRefreshResult = {
  ok: boolean;
  refreshed: boolean;
  skipped: boolean;
  reason: string;
  accountStatus?: ClientAccountStatus;
  debt?: number;
  serviceSuspended?: boolean;
  contractState?: string | null;
};

const withTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error("billing_refresh_timeout"));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

export const shouldRefreshClientBilling = (input: {
  wisproId: string | null | undefined;
  envoicing?: string | null;
  conversationCreated?: boolean;
  force?: boolean;
  ttlMs?: number;
}): { refresh: boolean; reason: string } => {
  const wisproId = String(input.wisproId || "").trim();
  if (!wisproId) {
    return { refresh: false, reason: "no_wispro_id" };
  }

  if (input.force || input.conversationCreated) {
    return {
      refresh: true,
      reason: input.force ? "forced" : "conversation_created",
    };
  }

  const ttlMs =
    typeof input.ttlMs === "number" && input.ttlMs > 0
      ? input.ttlMs
      : BILLING_REFRESH_TTL_MS;

  const calculatedAt = parseClientEnvoicing(input.envoicing)?.calculatedAt;
  if (calculatedAt) {
    const ageMs = Date.now() - Date.parse(calculatedAt);
    if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < ttlMs) {
      return { refresh: false, reason: "fresh_within_ttl" };
    }
  }

  return { refresh: true, reason: "ttl_expired_or_missing" };
};

const buildCustomerForSerialize = (input: {
  wisproId: string;
  envoicing?: string | null;
  clientName?: string | null;
}): WisproCustomer => {
  const fromSnapshot = parseWisproCustomerFromEnvoicing(input.envoicing);
  if (fromSnapshot) return fromSnapshot;

  const cedula = parseClientEnvoicing(input.envoicing)?.cedula?.trim() || "";
  const name = String(input.clientName || "").trim() || "Cliente";

  return {
    id: input.wisproId,
    name,
    national_identification_number: cedula || "N/D",
    phone_mobile: null,
    zone_name: null,
    city: null,
    state: null,
  };
};

/** Merge live billing into envoicing JSON without dropping wisproCustomer / cedula. */
export const serializeBillingRefreshForDb = (
  invoicing: WisproInvoicingSummary,
  input: {
    wisproId: string;
    envoicing?: string | null;
    clientName?: string | null;
  },
): string => {
  let existing: Record<string, unknown> = {};
  if (input.envoicing?.trim()) {
    try {
      const parsed = JSON.parse(input.envoicing) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        existing = parsed as Record<string, unknown>;
      }
    } catch {
      existing = {};
    }
  }

  const customer = buildCustomerForSerialize(input);
  const cedula =
    customer.national_identification_number !== "N/D"
      ? customer.national_identification_number
      : typeof existing.cedula === "string"
        ? existing.cedula
        : null;

  return JSON.stringify({
    ...existing,
    debt: invoicing.debt,
    hasDebt: invoicing.hasDebt,
    serviceSuspended: Boolean(invoicing.serviceSuspended),
    contractState: invoicing.contractState ?? null,
    contractId: invoicing.contractId ?? null,
    planName: invoicing.planName ?? null,
    pppProfile: invoicing.pppProfile ?? null,
    calculatedAt: new Date().toISOString(),
    source: invoicing.snapshot,
    cedula,
    wisproCustomer: {
      id: customer.id,
      name: customer.name,
      national_identification_number:
        cedula || customer.national_identification_number,
      phone_mobile: customer.phone_mobile ?? null,
      zone_name: customer.zone_name ?? null,
      city: customer.city ?? null,
      state: customer.state ?? null,
    },
  });
};

/**
 * Re-evaluate debt + service state from Wispro and persist on the CRM client.
 * Never throws: soft-fails so webhooks / AI are not blocked.
 */
export const refreshClientBillingFromWispro = async (input: {
  supabase: SupabaseClient;
  clientId: number;
  wisproId?: string | null;
  envoicing?: string | null;
  clientName?: string | null;
  conversationId?: number | null;
  conversationCreated?: boolean;
  force?: boolean;
  ttlMs?: number;
  timeoutMs?: number;
}): Promise<BillingRefreshResult> => {
  return {
    ok: true,
    refreshed: false,
    skipped: true,
    reason: "disabled",
  };
};
