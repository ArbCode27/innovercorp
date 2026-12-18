import type { SupabaseClient } from "@supabase/supabase-js";
import { buildPhoneOrFilter } from "./client-identity";
import { phoneLast10, phonesMatch } from "@/lib/phone-match";

const ACTIVE_STATUSES = ["abierto", "proceso"] as const;

const RELATED_TABLES = [
  "messages",
  "crm_payments",
  "crm_wispro_casos",
  "crm_technician_events",
  "crm_technician_challenges",
  "crm_installation_orders",
  "ai_runs",
] as const;

export type OpenThread = {
  id: number;
  client_id: number | null;
  status: string | null;
  human_mode: boolean | null;
  label_ids: number[] | null;
  preview: string | null;
  unread: number | null;
  agent_id: number | null;
  agent_control: string | null;
  customer_phone: string | null;
  wa_phone_number_id: string | null;
  last_message_at: string | null;
  updated_at: string | null;
  created_at: string | null;
};

const activityTime = (row: OpenThread) => {
  const value = Date.parse(row.last_message_at || row.updated_at || row.created_at || "");
  return Number.isFinite(value) ? value : 0;
};

export const pickThreadSurvivor = (
  rows: OpenThread[],
  preferredId?: number | null,
) => {
  if (!rows.length) return null;
  if (preferredId) {
    const preferred = rows.find((row) => row.id === preferredId);
    if (preferred) return preferred;
  }

  return [...rows].sort((left, right) => {
    const delta = activityTime(right) - activityTime(left);
    if (delta !== 0) return delta;
    return left.id - right.id;
  })[0];
};

export const mergeThreadState = (survivor: OpenThread, others: OpenThread[]) => {
  const labels = new Set<number>(survivor.label_ids || []);
  let unread = Number(survivor.unread || 0);
  let humanMode = Boolean(survivor.human_mode);
  let agentId = survivor.agent_id;
  let agentControl = survivor.agent_control;
  let lastMessageAt = survivor.last_message_at;
  let phone = survivor.customer_phone;
  let waPhoneNumberId = survivor.wa_phone_number_id;
  let latestActivity = activityTime(survivor);
  let preview = survivor.preview;

  for (const row of others) {
    for (const labelId of row.label_ids || []) labels.add(labelId);
    unread += Number(row.unread || 0);
    humanMode = humanMode || Boolean(row.human_mode);
    if (!agentId && row.agent_id) agentId = row.agent_id;
    if (!agentControl && row.agent_control) agentControl = row.agent_control;
    if (!phone && row.customer_phone) phone = row.customer_phone;
    if (!waPhoneNumberId && row.wa_phone_number_id) {
      waPhoneNumberId = row.wa_phone_number_id;
    }
    const activity = activityTime(row);
    if (activity >= latestActivity) {
      latestActivity = activity;
      if (row.preview) preview = row.preview;
      if (row.last_message_at) lastMessageAt = row.last_message_at;
    }
  }

  return {
    label_ids: [...labels],
    unread,
    human_mode: humanMode,
    agent_id: agentId,
    agent_control: agentControl,
    customer_phone: phone,
    wa_phone_number_id: waPhoneNumberId,
    last_message_at: lastMessageAt,
    preview,
    updated_at: new Date().toISOString(),
  };
};

const isMissingRelation = (message: string) =>
  /does not exist|schema cache|could not find/i.test(message);

export const listOpenConversationsForPhone = async (
  supabase: SupabaseClient,
  phone: string,
) => {
  const orFilter = buildPhoneOrFilter(["customer_phone"], phone);
  if (!orFilter || !phoneLast10(phone)) return [] as OpenThread[];

  const { data, error } = await supabase
    .from("conversations")
    .select(
      "id, client_id, status, human_mode, label_ids, preview, unread, agent_id, agent_control, customer_phone, wa_phone_number_id, last_message_at, updated_at, created_at",
    )
    .in("status", [...ACTIVE_STATUSES])
    .or(orFilter)
    .order("updated_at", { ascending: false })
    .limit(50);

  if (error) throw new Error(error.message);

  return ((data || []) as OpenThread[]).filter((row) =>
    phonesMatch(row.customer_phone, phone),
  );
};

const reassignConversationReferences = async (
  supabase: SupabaseClient,
  fromId: number,
  toId: number,
) => {
  for (const table of RELATED_TABLES) {
    const { error } = await supabase
      .from(table)
      .update({ conversation_id: toId })
      .eq("conversation_id", fromId);
    if (!error) continue;
    if (isMissingRelation(error.message)) continue;
    throw new Error(`${table}: ${error.message}`);
  }
};

/** Une los chats abiertos del mismo WhatsApp en uno solo. */
export const collapseOpenThreads = async (
  supabase: SupabaseClient,
  rows: OpenThread[],
  options?: { preferredId?: number | null; clientId?: number | null },
) => {
  const unique = new Map<number, OpenThread>();
  for (const row of rows) unique.set(row.id, row);
  const threads = [...unique.values()];
  const survivor = pickThreadSurvivor(threads, options?.preferredId);
  if (!survivor) return null;

  const others = threads.filter((row) => row.id !== survivor.id);
  if (!others.length && !options?.clientId) return survivor;

  const patch: Record<string, unknown> = others.length
    ? mergeThreadState(survivor, others)
    : { updated_at: new Date().toISOString() };
  if (options?.clientId) patch.client_id = options.clientId;

  for (const row of others) {
    await reassignConversationReferences(supabase, row.id, survivor.id);
  }

  const { data, error } = await supabase
    .from("conversations")
    .update(patch)
    .eq("id", survivor.id)
    .select(
      "id, client_id, status, human_mode, label_ids, preview, unread, agent_id, agent_control, customer_phone, wa_phone_number_id, last_message_at, updated_at, created_at",
    )
    .single<OpenThread>();
  if (error) throw new Error(error.message);

  if (others.length) {
    const { error: deleteError } = await supabase
      .from("conversations")
      .delete()
      .in(
        "id",
        others.map((row) => row.id),
      );
    if (deleteError) throw new Error(deleteError.message);
  }

  return data;
};

export const collapseOpenThreadsForPhone = async (
  supabase: SupabaseClient,
  phone: string,
  options?: { preferredId?: number | null; clientId?: number | null },
) => {
  const rows = await listOpenConversationsForPhone(supabase, phone);
  if (options?.preferredId && !rows.some((row) => row.id === options.preferredId)) {
    const { data, error } = await supabase
      .from("conversations")
      .select(
        "id, client_id, status, human_mode, label_ids, preview, unread, agent_id, agent_control, customer_phone, wa_phone_number_id, last_message_at, updated_at, created_at",
      )
      .eq("id", options.preferredId)
      .maybeSingle<OpenThread>();
    if (error) throw new Error(error.message);
    if (data && ACTIVE_STATUSES.includes(data.status as (typeof ACTIVE_STATUSES)[number])) {
      rows.push(data);
    }
  }
  if (!rows.length) return null;
  return collapseOpenThreads(supabase, rows, options);
};

export const repairFragmentedOpenConversations = async (
  supabase: SupabaseClient,
) => {
  const rows: OpenThread[] = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase
      .from("conversations")
      .select(
        "id, client_id, status, human_mode, label_ids, preview, unread, agent_id, agent_control, customer_phone, wa_phone_number_id, last_message_at, updated_at, created_at",
      )
      .in("status", [...ACTIVE_STATUSES])
      .not("customer_phone", "is", null)
      .order("id", { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw new Error(error.message);
    const page = (data || []) as OpenThread[];
    rows.push(...page);
    if (page.length < pageSize) break;
  }

  const groups = new Map<string, OpenThread[]>();
  for (const row of rows) {
    const key = phoneLast10(row.customer_phone);
    if (!key || key.length < 8) continue;
    const list = groups.get(key) || [];
    list.push(row);
    groups.set(key, list);
  }

  const merged: Array<{ phone: string; survivorId: number; removedIds: number[] }> = [];
  for (const [phone, rows] of groups) {
    if (rows.length < 2) continue;
    const survivor = await collapseOpenThreads(supabase, rows);
    if (!survivor) continue;
    merged.push({
      phone,
      survivorId: survivor.id,
      removedIds: rows.filter((row) => row.id !== survivor.id).map((row) => row.id),
    });
  }
  return merged;
};
