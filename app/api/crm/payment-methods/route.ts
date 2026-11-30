import { NextRequest, NextResponse } from "next/server";
import {
  listActiveSaeAccounts,
  loadSaeIntegrationRow,
  toPaymentInstruction,
} from "@/lib/sae/store";
import { requireCrmSession } from "../_lib/crm-session";

export const dynamic = "force-dynamic";

export const GET = async (request: NextRequest) => {
  const session = await requireCrmSession(request);
  if ("error" in session) return session.error;

  const integration = await loadSaeIntegrationRow(
    session.supabase,
    session.organizationId,
  );
  const accounts = await listActiveSaeAccounts(
    session.supabase,
    session.organizationId,
  );
  const saeConnected =
    integration?.status === "connected" && Boolean(integration.encrypted_secret);

  return NextResponse.json({
    sae_connected: saeConnected,
    sae_accounts: accounts,
    methods: saeConnected
    ? accounts
        .map(toPaymentInstruction)
        .filter((method): method is NonNullable<typeof method> => Boolean(method))
    : [],
  });
};
