import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { readAbonado, validateSaeSearchInput } from "@/lib/sae/contract";
import { searchSaeAbonados } from "@/lib/sae/http";
import { loadSaeCredentials } from "@/lib/sae/store";
import { requireCrmSession } from "../../_lib/crm-session";

export const dynamic = "force-dynamic";

const searchSchema = z.object({
  agent_id: z.coerce.number().int().positive().optional(),
  cedula: z.string().trim().max(40).optional(),
  nombre: z.string().trim().max(200).optional(),
  nroContrato: z.string().trim().max(80).optional(),
  nroCuentaPago: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().trim().max(500).nullable().optional(),
});

export const POST = async (request: NextRequest) => {
  const body = await request.json().catch(() => null);
  const parsed = searchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Datos inválidos" },
      { status: 400 },
    );
  }

  const session = await requireCrmSession(request, { body });
  if ("error" in session) return session.error;

  const criteria = validateSaeSearchInput(parsed.data);
  if (!criteria.ok) {
    return NextResponse.json(
      {
        error:
          "Indica al menos 4 dígitos de cédula, 3 letras de nombre, un contrato o una cuenta de pago.",
      },
      { status: 400 },
    );
  }

  const loaded = await loadSaeCredentials(session.supabase, session.organizationId);
  if (!loaded.credentials || loaded.row?.status !== "connected") {
    return NextResponse.json({ error: "SAE no está conectado" }, { status: 409 });
  }

  try {
    const result = await searchSaeAbonados(loaded.credentials, {
      cedula: criteria.cedula || null,
      nombre: criteria.nombre || null,
      nroContrato: criteria.nroContrato || null,
      nroCuentaPago: criteria.nroCuentaPago || null,
      limit: parsed.data.limit || 20,
      cursor: parsed.data.cursor,
    });

    return NextResponse.json({
      success: true,
      data: result.data.map(readAbonado),
      pagination: result.pagination,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "No se pudo buscar en SAE" },
      { status: error && typeof error === "object" && "status" in error ? Number((error as { status: number }).status) || 502 : 502 },
    );
  }
};
