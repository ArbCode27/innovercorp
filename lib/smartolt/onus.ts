import type { SupabaseClient } from "@supabase/supabase-js";

export type ClientOnuRow = {
  id: string;
  client_id: number | null;
  onu_external_id: string;
  sn: string | null;
  olt_name: string | null;
  administrative_status: string | null;
};

const cleanExternalId = (value: string) => value.trim();

export const assertOnuExternalId = (value: string) => {
  const id = cleanExternalId(value);
  if (!id || id.length > 191) {
    throw new Error("El identificador de la ONU no es válido");
  }
  if (id.includes(",")) {
    throw new Error("El identificador de la ONU no puede incluir comas");
  }
  return id;
};

export const listClientOnus = async (
  supabase: SupabaseClient,
  organizationId: string,
  clientId: number,
) => {
  const { data, error } = await supabase
    .from("client_onus")
    .select("id, client_id, onu_external_id, sn, olt_name, administrative_status")
    .eq("organization_id", organizationId)
    .eq("client_id", clientId)
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  return (data || []) as ClientOnuRow[];
};

export const linkClientOnu = async (
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    clientId: number;
    onuExternalId: string;
    sn?: string | null;
    oltName?: string | null;
    administrativeStatus?: string | null;
  },
) => {
  const onuExternalId = assertOnuExternalId(input.onuExternalId);
  const { data: existing, error: readError } = await supabase
    .from("client_onus")
    .select("id, client_id")
    .eq("organization_id", input.organizationId)
    .eq("onu_external_id", onuExternalId)
    .maybeSingle<{ id: string; client_id: number | null }>();
  if (readError) throw new Error(readError.message);
  if (existing && existing.client_id && existing.client_id !== input.clientId) {
    throw new Error("Esa ONU ya está vinculada a otro cliente");
  }

  const now = new Date().toISOString();
  const details: Record<string, string | null> = {};
  if (input.sn !== undefined) details.sn = input.sn;
  if (input.oltName !== undefined) details.olt_name = input.oltName;
  if (input.administrativeStatus !== undefined) {
    details.administrative_status = input.administrativeStatus;
  }

  if (existing) {
    const { data, error } = await supabase
      .from("client_onus")
      .update({ client_id: input.clientId, updated_at: now, ...details })
      .eq("id", existing.id)
      .select("id, client_id, onu_external_id, sn, olt_name, administrative_status")
      .maybeSingle<ClientOnuRow>();
    if (error || !data) throw new Error(error?.message || "No se pudo vincular la ONU");
    return data;
  }

  const { data, error } = await supabase
    .from("client_onus")
    .insert({
      organization_id: input.organizationId,
      client_id: input.clientId,
      onu_external_id: onuExternalId,
      updated_at: now,
      ...details,
    })
    .select("id, client_id, onu_external_id, sn, olt_name, administrative_status")
    .maybeSingle<ClientOnuRow>();
  if (error || !data) throw new Error(error?.message || "No se pudo vincular la ONU");
  return data;
};

export const updateClientOnuAdministrativeStatus = async (
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    onuExternalId: string;
    administrativeStatus: string;
  },
) => {
  const onuExternalId = assertOnuExternalId(input.onuExternalId);
  const { error } = await supabase
    .from("client_onus")
    .update({
      administrative_status: input.administrativeStatus,
      updated_at: new Date().toISOString(),
    })
    .eq("organization_id", input.organizationId)
    .eq("onu_external_id", onuExternalId);
  if (error) throw new Error(error.message);
};

export const unlinkClientOnu = async (
  supabase: SupabaseClient,
  input: { organizationId: string; clientId: number; onuExternalId: string },
) => {
  const onuExternalId = assertOnuExternalId(input.onuExternalId);
  const { error } = await supabase
    .from("client_onus")
    .delete()
    .eq("organization_id", input.organizationId)
    .eq("client_id", input.clientId)
    .eq("onu_external_id", onuExternalId);
  if (error) throw new Error(error.message);
};
