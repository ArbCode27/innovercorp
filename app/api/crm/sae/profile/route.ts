import { NextRequest, NextResponse } from "next/server";
import { digitsOnly } from "@/lib/sae/contract";
import { buildSaeChatProfile } from "@/lib/sae/profile";
import { loadSaeCredentials } from "@/lib/sae/store";
import { requireCrmSession } from "../../_lib/crm-session";

export const dynamic = "force-dynamic";

export const GET = async (request: NextRequest) => {
  const session = await requireCrmSession(request);
  if ("error" in session) return session.error;

  const cedula = digitsOnly(new URL(request.url).searchParams.get("cedula"));
  if (cedula.length < 4) {
    return NextResponse.json(
      { error: "La cédula debe tener al menos 4 dígitos" },
      { status: 400 },
    );
  }

  const loaded = await loadSaeCredentials(session.supabase, session.organizationId);
  if (!loaded.credentials || loaded.row?.status !== "connected") {
    return NextResponse.json({ ok: true, connected: false, profile: null });
  }

  try {
    const result = await buildSaeChatProfile(loaded.credentials, cedula);
    return NextResponse.json({
      ok: true,
      connected: true,
      profile: result.profile,
      message: result.message,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "No se pudo armar el perfil SAE",
      },
      { status: 502 },
    );
  }
};
