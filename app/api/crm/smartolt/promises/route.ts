import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { listPaymentPromises, retryPaymentPromise } from "@/lib/smartolt/payment-promise";
import { requireCrmSession } from "../../_lib/crm-session";

export const dynamic = "force-dynamic";

export const GET = async (request: NextRequest) => {
  const session = await requireCrmSession(request);
  if ("error" in session) return session.error;

  try {
    const promises = await listPaymentPromises(session.supabase, session.organizationId);
    return NextResponse.json({ promises });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "No se pudieron leer las promesas" },
      { status: 500 },
    );
  }
};

const retrySchema = z.object({
  agent_id: z.coerce.number().int().positive().optional(),
  promise_id: z.string().uuid(),
});

export const POST = async (request: NextRequest) => {
  const body = await request.json().catch(() => null);
  const parsed = retrySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Datos inválidos" },
      { status: 400 },
    );
  }

  const session = await requireCrmSession(request, { body });
  if ("error" in session) return session.error;

  try {
    const promise = await retryPaymentPromise(session.supabase, {
      organizationId: session.organizationId,
      promiseId: parsed.data.promise_id,
      requestedBy: session.agent.id,
    });
    return NextResponse.json({ ok: true, promise });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "No se pudo reintentar la promesa" },
      { status: 400 },
    );
  }
};
