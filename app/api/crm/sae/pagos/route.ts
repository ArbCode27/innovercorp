import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getBcvRate } from "@/app/api/crm/_lib/dolarvzla-rate";
import { buildSaePaymentBody, formatSaeCambio, parseSaeMoney } from "@/lib/sae/contract";
import { postSaePayment } from "@/lib/sae/http";
import { loadSaeCredentials, readStoredResult } from "@/lib/sae/store";
import { requireCrmSession } from "../../_lib/crm-session";

export const dynamic = "force-dynamic";

const paymentSchema = z.object({
  agent_id: z.coerce.number().int().positive().optional(),
  modo: z.enum(["reportes", "conciliados"]).optional(),
  id_contrato: z.string().trim().min(1).max(80),
  id_cuba: z.string().trim().min(1).max(80),
  monto: z.union([z.number(), z.string()]),
  referencia: z.string().trim().min(1).max(80),
  fecha: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
  observacion: z.string().trim().max(500).nullable().optional(),
  telefono: z.string().trim().max(30).nullable().optional(),
  cambio: z.union([z.number(), z.string()]).nullable().optional(),
});

const resolveCambio = async (raw: unknown) => {
  const fromBody = formatSaeCambio(raw);
  if (fromBody) return { cambio: fromBody, source: "request" as const };

  const rate = await getBcvRate();
  const cambio = formatSaeCambio(rate.rate);
  if (!cambio) {
    throw new Error("No se pudo obtener la tasa de cambio (BCV) para SAE");
  }
  return { cambio, source: "bcv" as const };
};

export const POST = async (request: NextRequest) => {
  const body = await request.json().catch(() => null);
  const parsed = paymentSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Datos inválidos" },
      { status: 400 },
    );
  }

  const monto = parseSaeMoney(parsed.data.monto);
  if (!monto) {
    return NextResponse.json({ error: "El monto debe ser mayor a 0" }, { status: 400 });
  }

  const session = await requireCrmSession(request, { body });
  if ("error" in session) return session.error;

  const loaded = await loadSaeCredentials(session.supabase, session.organizationId);
  if (!loaded.credentials || loaded.row?.status !== "connected") {
    return NextResponse.json({ error: "SAE no está conectado" }, { status: 409 });
  }

  let cambioResolved: { cambio: string; source: "request" | "bcv" };
  try {
    cambioResolved = await resolveCambio(parsed.data.cambio);
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "No se pudo obtener la tasa de cambio (BCV) para SAE",
      },
      { status: 502 },
    );
  }

  const modo = parsed.data.modo || "reportes";
  const payload = buildSaePaymentBody({
    modo,
    id_contrato: parsed.data.id_contrato,
    id_cuba: parsed.data.id_cuba,
    monto,
    referencia: parsed.data.referencia,
    fecha: parsed.data.fecha,
    observacion: parsed.data.observacion?.trim() || null,
    cambio: cambioResolved.cambio,
    telefono: parsed.data.telefono?.trim() || null,
  });

  console.info("[SAE] pagos_proxy_request", {
    modo,
    id_contrato: payload.id_contrato,
    id_cuba: payload.id_cuba,
    monto: payload.monto,
    referencia: payload.referencia,
    fecha: payload.fecha,
    cambio: payload.cambio,
    cambio_source: cambioResolved.source,
  });

  try {
    const response = await postSaePayment(loaded.credentials, modo, payload);
    return NextResponse.json({
      success: true,
      data: readStoredResult(response),
      cambio: cambioResolved.cambio,
      cambio_source: cambioResolved.source,
    });
  } catch (error) {
    const status =
      error && typeof error === "object" && "status" in error
        ? Number((error as { status: number }).status) || 502
        : 502;
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "La facturación rechazó el pago" },
      { status: status >= 400 && status < 600 ? status : 502 },
    );
  }
};
