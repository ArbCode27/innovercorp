import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/app/api/crm/_lib/supabase-admin";
import { sweepAllPaymentPromises } from "@/lib/smartolt/payment-promise";

export const dynamic = "force-dynamic";

const isAuthorizedCron = (request: NextRequest) => {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const header = request.headers.get("authorization") || "";
  return header === `Bearer ${secret}`;
};

const runSweep = async (request: NextRequest) => {
  if (!process.env.CRON_SECRET?.trim()) {
    return NextResponse.json(
      { error: "CRON_SECRET no está configurado" },
      { status: 503 },
    );
  }
  if (!isAuthorizedCron(request)) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }

  try {
    const result = await sweepAllPaymentPromises(getSupabaseAdmin());
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "No se pudieron revisar las promesas vencidas",
      },
      { status: 500 },
    );
  }
};

export const GET = runSweep;
export const POST = runSweep;
