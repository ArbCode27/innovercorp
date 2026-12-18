import type { SupabaseClient } from "@supabase/supabase-js";
import { claimWhatsappIdentity } from "@/app/crm/_lib/client-identity";
import { collapseOpenThreadsForPhone } from "@/app/crm/_lib/conversation-thread";
import { getColorByIndex, getInitials } from "@/app/crm/_lib/formatters";
import {
  digitsOnly,
  directoryAccountStatus,
  isSaeImportFranchise,
  pickSaePerson,
  readAbonado,
  readSaldoActual,
  SAE_IMPORT_FRANCHISE,
  saeContractStatus,
  type SaeAbonadoListItem,
  type SaeCredentials,
} from "./contract";
import { SaeApiError, saeRequest, searchSaeAbonados } from "./http";
import { isMissingNroContratoColumn, withoutNroContrato } from "./nro-contrato";
import { loadSaeCredentials } from "./store";

export type SaeIdentifyResult = {
  ok: boolean;
  linked: boolean;
  created: boolean;
  message: string;
  clientId: number | null;
  name: string | null;
  cedula: string | null;
  status: string | null;
  account: string | null;
  plan: string | null;
  debt: number | null;
  hasDebt: boolean;
  zone: string | null;
  contracts: number;
};

type ClientRow = {
  id: number;
  name: string | null;
  phone: string | null;
  whatsapp_id: string | null;
  zone: string | null;
  plan: string | null;
  account: string | null;
  cedula: string | null;
  sae_abonado_id: string | null;
  franquicia: string | null;
  organization_id: string | null;
};

const blank = (value: unknown) => !String(value ?? "").trim();

const phoneDigits = (value: string | null | undefined) => {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length >= 8 ? digits : "";
};

const resolveConnectedSae = async (supabase: SupabaseClient) => {
  const { data, error } = await supabase
    .from("organization_integrations")
    .select("organization_id")
    .eq("provider", "sae")
    .eq("status", "connected");

  if (error || !data?.length) return null;

  for (const row of data) {
    const organizationId = String(row.organization_id || "");
    if (!organizationId) continue;
    const loaded = await loadSaeCredentials(supabase, organizationId);
    if (loaded.credentials) {
      return { organizationId, credentials: loaded.credentials };
    }
  }

  return null;
};

const searchByCedula = async (credentials: SaeCredentials, cedula: string) => {
  try {
    const scoped = await searchSaeAbonados(credentials, {
      cedula,
      franquiciaNombre: SAE_IMPORT_FRANCHISE,
      limit: 20,
    });
    const scopedItems = scoped.data.map(readAbonado);
    if (pickSaePerson(scopedItems, cedula)) return scopedItems;
  } catch {
    // La búsqueda con franquicia puede fallar; se reintenta solo con cédula.
  }

  const open = await searchSaeAbonados(credentials, { cedula, limit: 20 });
  return open.data.map(readAbonado);
};

const eligible = (row: ClientRow, organizationId: string) => {
  const org = row.organization_id ? String(row.organization_id) : "";
  return !org || org === organizationId;
};

const findClients = async (
  supabase: SupabaseClient,
  organizationId: string,
  cedula: string,
  saeIds: string[],
) => {
  const byId = new Map<number, ClientRow>();
  const select =
    "id, name, phone, whatsapp_id, zone, plan, account, cedula, sae_abonado_id, franquicia, organization_id";

  if (saeIds.length) {
    const { data, error } = await supabase
      .from("clients")
      .select(select)
      .in("sae_abonado_id", saeIds)
      .limit(20);
    if (error) throw new Error(error.message);
    for (const row of (data || []) as ClientRow[]) {
      if (eligible(row, organizationId)) byId.set(row.id, row);
    }
  }

  const { data, error } = await supabase
    .from("clients")
    .select(select)
    .eq("cedula", cedula)
    .limit(20);
  if (error) throw new Error(error.message);
  for (const row of (data || []) as ClientRow[]) {
    if (eligible(row, organizationId)) byId.set(row.id, row);
  }

  return [...byId.values()];
};

const fillExisting = (
  existing: ClientRow,
  person: SaeAbonadoListItem,
  organizationId: string,
  phone: string,
) => {
  const next: Record<string, unknown> = {};
  const name = String(person.nombreAbonado || "").trim();
  const cedula = digitsOnly(person.cedula);
  const saeId = String(person.abonadoId || "").trim();
  if (blank(existing.organization_id)) next.organization_id = organizationId;
  if (blank(existing.name) && name) next.name = name;
  if (blank(existing.cedula) && cedula) next.cedula = cedula;
  if (blank(existing.zone) && person.direccionServicio) next.zone = person.direccionServicio;
  if (blank(existing.plan)) next.plan = "Sin asignar";
  if (blank(existing.account)) next.account = directoryAccountStatus(person.estado);
  if (blank(existing.sae_abonado_id) && saeId) next.sae_abonado_id = saeId;
  if (person.nroContrato) next.nro_contrato = person.nroContrato;
  if (person.franquiciaNombre) next.franquicia = person.franquiciaNombre;
  if (blank(existing.phone) && phone) next.phone = phone;
  if (blank(existing.whatsapp_id) && phone) next.whatsapp_id = phone;
  return next;
};

const insertClient = async (
  supabase: SupabaseClient,
  person: SaeAbonadoListItem,
  organizationId: string,
  phone: string,
) => {
  const name = String(person.nombreAbonado || "").trim() || "Cliente SAE";
  const { count } = await supabase.from("clients").select("*", { count: "exact", head: true });
  const color = getColorByIndex(count ?? 0);
  const payload = {
    name,
    phone: phone || null,
    whatsapp_id: phone || null,
    zone: person.direccionServicio || "Sin asignar",
    plan: "Sin asignar",
    account: directoryAccountStatus(person.estado),
    cedula: digitsOnly(person.cedula) || null,
    sae_abonado_id: String(person.abonadoId || "").trim() || null,
    nro_contrato: person.nroContrato,
    franquicia: person.franquiciaNombre,
    organization_id: organizationId,
    color: color.color,
    bg: color.bg,
    initials: getInitials(name),
  };

  let first = await supabase.from("clients").insert(payload).select("id").single<{ id: number }>();
  if (first.error && isMissingNroContratoColumn(first.error.message)) {
    first = await supabase
      .from("clients")
      .insert(withoutNroContrato(payload))
      .select("id")
      .single<{ id: number }>();
  }
  if (!first.error && first.data) return first.data.id;
  if (String(first.error?.message || "").toLowerCase().includes("phone")) {
    const retry = await supabase
      .from("clients")
      .insert({ ...payload, phone: phone || "" })
      .select("id")
      .single<{ id: number }>();
    if (retry.error || !retry.data) throw new Error(retry.error?.message || "No se pudo crear el cliente");
    return retry.data.id;
  }
  throw new Error(first.error?.message || "No se pudo crear el cliente");
};

const attachConversation = async (
  supabase: SupabaseClient,
  conversationId: number,
  clientId: number,
  whatsappPhone?: string | null,
) => {
  const { error } = await supabase
    .from("conversations")
    .update({ client_id: clientId, updated_at: new Date().toISOString() })
    .eq("id", conversationId);
  if (error) throw new Error(error.message);

  const phone = String(whatsappPhone || "").trim();
  if (!phone) return;

  const { data: client } = await supabase
    .from("clients")
    .select("*")
    .eq("id", clientId)
    .maybeSingle();
  if (client) {
    try {
      await claimWhatsappIdentity(supabase, client, phone);
    } catch (claimError) {
      console.warn("[SAE_IDENTIFY] whatsapp_claim_failed", {
        clientId,
        error: claimError instanceof Error ? claimError.message : "unknown_error",
      });
    }
  }

  await collapseOpenThreadsForPhone(supabase, phone, {
    preferredId: conversationId,
    clientId,
  });
};

const readDebt = async (credentials: SaeCredentials, person: SaeAbonadoListItem) => {
  const abonadoId = String(person.abonadoId || person.nroContrato || "").trim();
  if (!abonadoId) return null;
  try {
    const payload = await saeRequest(
      credentials,
      `/v1/abonados/${encodeURIComponent(abonadoId)}/saldo`,
    );
    return readSaldoActual(payload);
  } catch {
    return null;
  }
};

export const linkChosenSaeAbonado = async (input: {
  supabase: SupabaseClient;
  person: SaeAbonadoListItem;
  clientId?: number | null;
  conversationId?: number | null;
  phone?: string | null;
}) => {
  const connection = await resolveConnectedSae(input.supabase);
  if (!connection) throw new Error("SAE no está conectado");

  const person = input.person;
  const cedula = digitsOnly(person.cedula);
  const saeId = String(person.abonadoId || "").trim();
  const phone = phoneDigits(input.phone);
  const select =
    "id, name, phone, whatsapp_id, zone, plan, account, cedula, sae_abonado_id, franquicia, organization_id";

  const applyLink = async (row: ClientRow) => {
    const patch: Record<string, unknown> = {
      ...fillExisting(row, person, connection.organizationId, phone),
    };
    if (saeId) patch.sae_abonado_id = saeId;
    if (cedula) patch.cedula = cedula;
    if (person.franquiciaNombre) patch.franquicia = person.franquiciaNombre;
    if (!Object.keys(patch).length) return;
    let { error } = await input.supabase.from("clients").update(patch).eq("id", row.id);
    if (error && isMissingNroContratoColumn(error.message)) {
      const retry = await input.supabase
        .from("clients")
        .update(withoutNroContrato(patch))
        .eq("id", row.id);
      error = retry.error;
    }
    if (error && !String(error.message || "").toLowerCase().includes("whatsapp")) {
      const { whatsapp_id: _whatsapp, phone: _phone, ...withoutIdentity } = patch;
      void _whatsapp;
      void _phone;
      if (Object.keys(withoutIdentity).length) {
        await input.supabase.from("clients").update(withoutIdentity).eq("id", row.id);
      }
    }
  };

  let clientId = input.clientId ?? null;
  let created = false;

  if (clientId) {
    const { data, error } = await input.supabase
      .from("clients")
      .select(select)
      .eq("id", clientId)
      .maybeSingle<ClientRow>();
    if (error || !data) throw new Error(error?.message || "Cliente no encontrado");
    await applyLink(data);
  } else {
    const existing = await findClients(
      input.supabase,
      connection.organizationId,
      cedula,
      saeId ? [saeId] : [],
    );
    if (existing[0]) {
      clientId = existing[0].id;
      await applyLink(existing[0]);
    } else {
      clientId = await insertClient(input.supabase, person, connection.organizationId, phone);
      created = true;
    }
  }

  if (input.conversationId && clientId) {
    await attachConversation(
      input.supabase,
      input.conversationId,
      clientId,
      input.phone,
    );
  }

  return { clientId, created, cedula: cedula || null, name: String(person.nombreAbonado || "").trim() || null };
};

export const identifySaeClientByCedula = async (input: {
  supabase: SupabaseClient;
  cedula: string;
  conversationId: number;
  conversationPhone?: string | null;
  whatsappId?: string | null;
}): Promise<SaeIdentifyResult> => {
  const cedula = digitsOnly(input.cedula);
  const empty = (message: string): SaeIdentifyResult => ({
    ok: false,
    linked: false,
    created: false,
    message,
    clientId: null,
    name: null,
    cedula: cedula || null,
    status: null,
    account: null,
    plan: null,
    debt: null,
    hasDebt: false,
    zone: null,
    contracts: 0,
  });

  if (!/^[0-9]{5,20}$/.test(cedula)) {
    return empty("La cédula debe tener entre 5 y 20 dígitos.");
  }

  const connection = await resolveConnectedSae(input.supabase);
  if (!connection) return empty("SAE no está conectado.");

  let items: SaeAbonadoListItem[] = [];
  try {
    items = await searchByCedula(connection.credentials, cedula);
  } catch (error) {
    const message =
      error instanceof SaeApiError
        ? error.message
        : error instanceof Error
          ? error.message
          : "No se pudo consultar SAE";
    return empty(message);
  }

  const matches = items.filter(
    (item) =>
      digitsOnly(item.cedula) === cedula && isSaeImportFranchise(item.franquiciaNombre),
  );
  const person = pickSaePerson(matches, cedula);
  if (!person) {
    return empty("No se encontró un abonado de la franquicia CUA con esa cédula.");
  }

  const phone =
    phoneDigits(input.whatsappId) || phoneDigits(input.conversationPhone) || "";
  const saeIds = [
    ...new Set(
      matches.map((item) => String(item.abonadoId || "").trim()).filter(Boolean),
    ),
  ];
  const existing = await findClients(
    input.supabase,
    connection.organizationId,
    cedula,
    saeIds,
  );

  let clientId: number;
  let created = false;
  if (existing.length) {
    const current = existing[0];
    clientId = current.id;
    const patch = fillExisting(current, person, connection.organizationId, phone);
    if (Object.keys(patch).length) {
      let { error } = await input.supabase.from("clients").update(patch).eq("id", current.id);
      if (error && isMissingNroContratoColumn(error.message)) {
        const retry = await input.supabase
          .from("clients")
          .update(withoutNroContrato(patch))
          .eq("id", current.id);
        error = retry.error;
      }
      if (error && !String(error.message || "").toLowerCase().includes("whatsapp")) {
        const { whatsapp_id: _whatsapp, phone: _phone, ...withoutIdentity } = patch;
        void _whatsapp;
        void _phone;
        if (Object.keys(withoutIdentity).length) {
          await input.supabase.from("clients").update(withoutIdentity).eq("id", current.id);
        }
      }
    }
  } else {
    clientId = await insertClient(
      input.supabase,
      person,
      connection.organizationId,
      phone,
    );
    created = true;
  }

  await attachConversation(
    input.supabase,
    input.conversationId,
    clientId,
    input.whatsappId || input.conversationPhone || phone,
  );
  const debt = await readDebt(connection.credentials, person);
  const status = saeContractStatus(person.estado);
  const account = directoryAccountStatus(person.estado);

  return {
    ok: true,
    linked: true,
    created,
    message: created
      ? "Cliente creado y asociado a la conversación."
      : "Cliente existente asociado a la conversación.",
    clientId,
    name: String(person.nombreAbonado || "").trim() || null,
    cedula,
    status,
    account,
    plan: null,
    debt,
    hasDebt: (debt || 0) > 0,
    zone: person.direccionServicio,
    contracts: matches.length,
  };
};
