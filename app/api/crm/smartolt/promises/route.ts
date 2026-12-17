import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  deletePaymentPromise,
  disablePaymentPromise,
  listPaymentPromises,
  retryPaymentPromise,
} from "@/lib/smartolt/payment-promise";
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

const mutationSchema = z.object({
  agent_id: z.coerce.number().int().positive().optional(),
  promise_id: z.string().uuid(),
  action: z.enum(["retry", "disable", "delete"]).default("retry"),
});

export const POST = async (request: NextRequest) => {
  const body = await request.json().catch(() => null);
  const parsed = mutationSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Datos inválidos" },
      { status: 400 },
    );
  }

  const session = await requireCrmSession(request, { body });
  if ("error" in session) return session.error;

  const input = {
    organizationId: session.organizationId,
    promiseId: parsed.data.promise_id,
    requestedBy: session.agent.id,
  };

  try {
    if (parsed.data.action === "disable") {
      const result = await disablePaymentPromise(session.supabase, input);
      return NextResponse.json({ ok: true, ...result });
    }
    if (parsed.data.action === "delete") {
      const result = await deletePaymentPromise(session.supabase, input);
      return NextResponse.json({ ok: true, ...result });
    }

    const promise = await retryPaymentPromise(session.supabase, input);
    return NextResponse.json({ ok: true, promise });
  } catch (error) {
    const fallback =
      parsed.data.action === "disable"
        ? "No se pudo inhabilitar la promesa"
        : parsed.data.action === "delete"
          ? "No se pudo eliminar la promesa"
          : "No se pudo reintentar la promesa";
    return NextResponse.json(
      { error: error instanceof Error ? error.message : fallback },
      { status: 400 },
    );
  }
};
