import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  keepAbonadoForFranchise,
  readAbonado,
  SAE_IMPORT_FRANCHISE,
  validateSaeSearchInput,
} from "@/lib/sae/contract";
import { searchSaeAbonados } from "@/lib/sae/http";
import { searchSaeLinkCandidates } from "@/lib/sae/link-search";
import { loadSaeCredentials } from "@/lib/sae/store";
import { requireCrmSession } from "../../_lib/crm-session";

export const dynamic = "force-dynamic";

const searchSchema = z.object({
  agent_id: z.coerce.number().int().positive().optional(),
  query: z.string().trim().max(200).optional(),
  cedula: z.string().trim().max(40).optional(),
  nombre: z.string().trim().max(200).optional(),
  nroContrato: z.string().trim().max(80).optional(),
  nroCuentaPago: z.string().trim().max(80).optional(),
  franquiciaNombre: z.string().trim().max(80).optional(),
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

  const unifiedQuery = parsed.data.query?.trim() || "";
  const criteria = validateSaeSearchInput(parsed.data);
  if (!unifiedQuery && !criteria.ok) {
    return NextResponse.json(
      {
        error:
          "Indica el número de abonado (por ejemplo CU001625), una cédula o un nombre.",
      },
      { status: 400 },
    );
  }
  if (unifiedQuery && unifiedQuery.length < 2) {
    return NextResponse.json(
      { error: "Escribe al menos 2 caracteres para buscar." },
      { status: 400 },
    );
  }

  const loaded = await loadSaeCredentials(session.supabase, session.organizationId);
  if (!loaded.credentials || loaded.row?.status !== "connected") {
    return NextResponse.json({ error: "SAE no está conectado" }, { status: 409 });
  }

  try {
    const franchise = parsed.data.franquiciaNombre?.trim() || SAE_IMPORT_FRANCHISE;
    const candidateQuery =
      unifiedQuery ||
      (criteria.nroContrato && !criteria.cedula && !criteria.nombre && !criteria.nroCuentaPago
        ? criteria.nroContrato
        : "");
    if (candidateQuery) {
      const matches = await searchSaeLinkCandidates({
        credentials: loaded.credentials,
        query: candidateQuery,
        supabase: session.supabase,
        organizationId: session.organizationId,
      });
      return NextResponse.json({
        success: true,
        data: matches,
        pagination: null,
      });
    }

    const result = await searchSaeAbonados(loaded.credentials, {
      cedula: criteria.cedula || null,
      nombre: criteria.nombre || null,
      nroContrato: criteria.nroContrato || null,
      nroCuentaPago: criteria.nroCuentaPago || null,
      franquiciaNombre: franchise,
      limit: parsed.data.limit || 20,
      cursor: parsed.data.cursor,
    });

    return NextResponse.json({
      success: true,
      data: result.data
        .map(readAbonado)
        .filter((item) => keepAbonadoForFranchise(item.franquiciaNombre, franchise)),
      pagination: result.pagination,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "No se pudo buscar en SAE" },
      { status: error && typeof error === "object" && "status" in error ? Number((error as { status: number }).status) || 502 : 502 },
    );
  }
};
