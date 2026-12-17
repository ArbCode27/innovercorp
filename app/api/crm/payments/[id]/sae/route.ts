import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { CrmPayment } from "@/app/api/crm/_lib/crm-payments";
import {
  SAE_ACCOUNT_NOT_IN_CATALOG_MESSAGE,
  SAE_BLOCKED_PAYMENT_MESSAGE,
} from "@/lib/sae/contract";
import { presentSaePayment, reconcilePaymentInSae } from "@/lib/sae/payments-flow";
import { loadOrganization, loadSaeCredentials } from "@/lib/sae/store";
import {
  promiseFailureNotice,
  shouldStartPaymentPromise,
  type PaymentPromiseNotice,
} from "@/lib/smartolt/coverage";
import { grantPaymentPromise } from "@/lib/smartolt/payment-promise";
import { requireCrmSession } from "../../../_lib/crm-session";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  agent_id: z.coerce.number().int().positive().optional(),
  action: z.enum(["conciliar"]),
  id_cuba: z.string().trim().min(1).max(80),
});

const paymentBelongsToOrganization = async (
  supabase: Parameters<typeof loadOrganization>[0],
  payment: CrmPayment,
  organizationId: string,
) => {
  if (!payment.client_id) return true;
  const { data, error } = await supabase
    .from("clients")
    .select("organization_id")
    .eq("id", payment.client_id)
    .maybeSingle<{ organization_id: string | null }>();
  if (error || !data?.organization_id) return !error;
  if (String(data.organization_id) === organizationId) return true;
  const organization = await loadOrganization(supabase, String(data.organization_id));
  return String(organization?.parent_organization_id || "") === organizationId;
};

export const POST = async (
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) => {
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: "El pago no es válido" }, { status: 400 });
  }

  const body = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Datos inválidos" },
      { status: 400 },
    );
  }

  const session = await requireCrmSession(request, { body });
  if ("error" in session) return session.error;

  const { data: payment, error } = await session.supabase
    .from("crm_payments")
    .select("*")
    .eq("id", id)
    .maybeSingle<CrmPayment>();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  if (!payment) {
    return NextResponse.json({ error: "Pago no encontrado" }, { status: 404 });
  }

  const belongs = await paymentBelongsToOrganization(
    session.supabase,
    payment,
    session.organizationId,
  );
  if (!belongs) {
    return NextResponse.json({ error: "Pago no encontrado" }, { status: 404 });
  }

  if (payment.status === "RECHAZADO" || payment.status === "DUPLICADO") {
    return NextResponse.json({ error: SAE_BLOCKED_PAYMENT_MESSAGE }, { status: 400 });
  }

  const loaded = await loadSaeCredentials(session.supabase, session.organizationId);
  if (!loaded.credentials || loaded.row?.status !== "connected") {
    return NextResponse.json({ error: "SAE no está conectado" }, { status: 409 });
  }

  let result;
  try {
    result = await reconcilePaymentInSae({
      supabase: session.supabase,
      organizationId: session.organizationId,
      payment,
      credentials: loaded.credentials,
      idCuba: parsed.data.id_cuba,
    });
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : "No se pudo comunicar con SAE",
        payment: presentSaePayment(payment),
      },
      { status: 502 },
    );
  }

  const presented = presentSaePayment(result.payment);
  if (!result.ok) {
    const status = result.error === SAE_ACCOUNT_NOT_IN_CATALOG_MESSAGE ? 400 : 200;
    return NextResponse.json(
      {
        ok: false,
        error: result.error,
        payment: presented,
        sae_raw: result.detail?.sae_raw || null,
        reason_code: result.detail?.reason_code || null,
        request: result.detail?.request || null,
      },
      { status },
    );
  }

  let promise: PaymentPromiseNotice | null = null;
  if (shouldStartPaymentPromise(result)) {
    try {
      promise = await grantPaymentPromise(session.supabase, {
        organizationId: session.organizationId,
        payment: result.payment,
        requestedBy: session.agent.id,
      });
    } catch (error) {
      console.error(
        "[PROMISE] grant_failed",
        error instanceof Error ? error.message : error,
      );
      promise = promiseFailureNotice(
        error instanceof Error ? error.message : "onu_enable_failed",
      );
    }
  }

  return NextResponse.json({
    ok: true,
    payment: presented,
    already_in_sae: Boolean(result.alreadyInSae),
    newly_conciliado: Boolean(result.newlyConciliado),
    promise,
  });
};
