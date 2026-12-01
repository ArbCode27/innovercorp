import { NextRequest, NextResponse } from "next/server";
import { listActiveSaeAccounts, loadSaeChannelAccounts, loadSaeCredentials } from "@/lib/sae/store";
import { requireCrmSession } from "../../_lib/crm-session";

export const dynamic = "force-dynamic";

export const GET = async (request: NextRequest) => {
  const session = await requireCrmSession(request);
  if ("error" in session) return session.error;

  const loaded = await loadSaeCredentials(session.supabase, session.organizationId);
  if (!loaded.credentials || loaded.row?.status !== "connected") {
    return NextResponse.json({ error: "SAE no está conectado" }, { status: 409 });
  }

  try {
    const [accounts, channelAccounts] = await Promise.all([
      listActiveSaeAccounts(session.supabase, session.organizationId),
      loadSaeChannelAccounts(session.supabase, session.organizationId),
    ]);
    return NextResponse.json({
      success: true,
      channel_accounts: channelAccounts,
      data: accounts.map((account) => ({
        id_cuba: account.id_cuba,
        banco: account.banco || "",
        numero_cuenta: account.numero_cuenta || "",
        receptor_bank: account.receptor_bank,
      })),
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "No se devolvieron las cuentas bancarias",
      },
      { status: 502 },
    );
  }
};
