import { NextRequest, NextResponse } from "next/server";
import { listActiveSaeAccounts, loadSaeCredentials } from "@/lib/sae/store";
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
    const accounts = await listActiveSaeAccounts(session.supabase, session.organizationId);
    return NextResponse.json({
      success: true,
      data: accounts.map((account) => ({
        id_cuba: account.id_cuba,
        banco: account.banco || "",
        numero_cuenta: account.numero_cuenta || "",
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
