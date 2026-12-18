import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  digitsOnly,
  isSaeImportFranchise,
  keepAbonadoForFranchise,
  readAbonado,
  SAE_IMPORT_FRANCHISE,
} from "@/lib/sae/contract";
import { searchSaeAbonados } from "@/lib/sae/http";
import { linkChosenSaeAbonado } from "@/lib/sae/identify";
import { searchSaeLinkCandidates } from "@/lib/sae/link-search";
import { subscriberNumbersMatch } from "@/lib/sae/subscriber-number";
import { loadSaeCredentials } from "@/lib/sae/store";
import { requireCrmSession } from "../../_lib/crm-session";

export const dynamic = "force-dynamic";

const linkSchema = z.object({
  agent_id: z.coerce.number().int().positive().optional(),
  clientId: z.coerce.number().int().positive().optional().nullable(),
  conversationId: z.coerce.number().int().positive().optional().nullable(),
  abonadoId: z.string().trim().min(1).max(80),
  nroContrato: z.string().trim().max(80).optional().nullable(),
  cedula: z.string().trim().max(40).optional().nullable(),
  nombre: z.string().trim().max(200).optional().nullable(),
  estado: z.string().trim().max(80).optional().nullable(),
  franquicia: z.string().trim().max(80).optional().nullable(),
  direccion: z.string().trim().max(300).optional().nullable(),
  phone: z.string().trim().max(40).optional().nullable(),
});

export const POST = async (request: NextRequest) => {
  const body = await request.json().catch(() => null);
  const parsed = linkSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Datos inválidos" },
      { status: 400 },
    );
  }

  const session = await requireCrmSession(request, { body });
  if ("error" in session) return session.error;

  const loaded = await loadSaeCredentials(session.supabase, session.organizationId);
  if (!loaded.credentials || loaded.row?.status !== "connected") {
    return NextResponse.json({ error: "SAE no está conectado" }, { status: 409 });
  }

  const cedula = digitsOnly(parsed.data.cedula);
  const nroContrato = parsed.data.nroContrato?.trim() || "";
  const subscriberNumber = nroContrato || parsed.data.abonadoId;
  let matches: ReturnType<typeof readAbonado>[] = [];
  try {
    if (subscriberNumber) {
      matches = await searchSaeLinkCandidates({
        credentials: loaded.credentials,
        query: subscriberNumber,
        supabase: session.supabase,
        organizationId: session.organizationId,
      });
    }
    if (!matches.length && cedula) {
      const result = await searchSaeAbonados(loaded.credentials, {
        cedula,
        franquiciaNombre: SAE_IMPORT_FRANCHISE,
        limit: 20,
      });
      matches = result.data
        .map(readAbonado)
        .filter((item) => keepAbonadoForFranchise(item.franquiciaNombre, SAE_IMPORT_FRANCHISE));
    }
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "No se pudo confirmar el abonado" },
      { status: 502 },
    );
  }

  const person =
    matches.find((item) => item.abonadoId === parsed.data.abonadoId) ||
    matches.find((item) =>
      subscriberNumbersMatch(item.nroContrato, nroContrato || parsed.data.abonadoId),
    ) ||
    (matches.length === 1 ? matches[0] : null);

  if (!person || (person.franquiciaNombre && !isSaeImportFranchise(person.franquiciaNombre))) {
    return NextResponse.json(
      { error: "Ese abonado no está en la franquicia CUA" },
      { status: 404 },
    );
  }

  try {
    const linked = await linkChosenSaeAbonado({
      supabase: session.supabase,
      person,
      clientId: parsed.data.clientId,
      conversationId: parsed.data.conversationId,
      phone: parsed.data.phone,
    });
    return NextResponse.json({
      ok: true,
      clientId: linked.clientId,
      created: linked.created,
      cedula: linked.cedula,
      name: linked.name,
      abonadoId: person.abonadoId,
      nroContrato: person.nroContrato,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "No se pudo vincular el abonado" },
      { status: 500 },
    );
  }
};
