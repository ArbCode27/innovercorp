import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { buildSaePaymentBody, parseSaeMoney } from "@/lib/sae/contract";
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
});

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

  const modo = parsed.data.modo || "reportes";
  const payload = buildSaePaymentBody({
    modo,
    id_contrato: parsed.data.id_contrato,
    id_cuba: parsed.data.id_cuba,
    monto,
    referencia: parsed.data.referencia,
    fecha: parsed.data.fecha,
    observacion: parsed.data.observacion?.trim() || null,
    cambio: null,
    telefono: parsed.data.telefono?.trim() || null,
  });

  try {
    const response = await postSaePayment(loaded.credentials, modo, payload);
    return NextResponse.json({
      success: true,
      data: readStoredResult(response),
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
