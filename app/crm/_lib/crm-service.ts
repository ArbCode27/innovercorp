"use client";

import { CRM_COLORS } from "./constants";
import { createTicketId, getColorByIndex, getInitials } from "./formatters";
import { getSupabaseClient } from "./supabase";
import type {
  Agent,
  AgentStatus,
  Conversation,
  CreateClientInput,
  UpdateClientInput,
  CreateLabelInput,
  CreateQuickReplyInput,
  CreateTicketInput,
  CrmData,
  CrmSettings,
  Label,
  Message,
  QuickReply,
  Ticket,
  Client,
  ConversationHistory,
  HistoryMessage,
  UpdateQuickReplyInput,
  UpsertAgentInput,
  Supervisor,
  UpsertSupervisorInput,
  Technician,
  UpsertTechnicianInput,
} from "./types";
import {
  EMPTY_AI_RECOVERY_MESSAGES,
  parseAiRecoveryMessages,
} from "./ai-recovery-messages";
import { DEFAULT_AI_MODEL } from "./ai-models";
import { DEFAULT_BOT_ENGINE, normalizeBotEngine } from "./bot-engine";
import {
  DEFAULT_AFTER_HOURS_PAYMENTS,
  DEFAULT_OFFICE_HOURS,
  parseAfterHoursPaymentsConfig,
  parseOfficeHoursConfig,
} from "./office-hours";
import { DEFAULT_CRM_ACCENT, parseCrmAccentId } from "./crm-accents";
import type { CrmAccentId, CrmColorMode } from "./crm-accents";

const db = () => getSupabaseClient();

const POSTGREST_MAX_ROWS = 1000;
const CLIENT_IN_CHUNK = 100;

const throwIfError = (error: unknown) => {
  if (error) throw error;
};

const fetchAllRows = async <T>(
  loadPage: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> => {
  const rows: T[] = [];
  let offset = 0;

  for (;;) {
    const to = offset + POSTGREST_MAX_ROWS - 1;
    const { data, error } = await loadPage(offset, to);
    throwIfError(error);
    const page = data ?? [];
    rows.push(...page);
    if (page.length < POSTGREST_MAX_ROWS) break;
    offset += POSTGREST_MAX_ROWS;
  }

  return rows;
};

const fetchClientsByIds = async (ids: number[]): Promise<Client[]> => {
  const unique = [
    ...new Set(
      ids
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && id > 0),
    ),
  ];
  const rows: Client[] = [];

  for (let index = 0; index < unique.length; index += CLIENT_IN_CHUNK) {
    const slice = unique.slice(index, index + CLIENT_IN_CHUNK);
    const { data, error } = await db()
      .from("clients")
      .select("*")
      .in("id", slice);

    throwIfError(error);
    rows.push(...((data || []) as Client[]));
  }

  return rows;
};

const ensureData = <T,>(data: T | null, message: string) => {
  if (!data) throw new Error(message);
  return data;
};

const normalizeShortcut = (value?: string) => {
  const trimmed = value?.trim().toLowerCase() ?? "";
  if (!trimmed) return null;

  const normalized = trimmed
    .replace(/^\/+/, "")
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9_-]/g, "");

  return normalized || null;
};

export const crmService = {
  async loginAgent(email: string, password: string) {
    const { data, error } = await db()
      .from("agents")
      .select("*")
      .eq("email", email)
      .eq("password", password)
      .single<Agent>();

    throwIfError(error);
    const agent = ensureData(data, "Correo o contraseña incorrectos");

    if (agent.status === "inactive") {
      throw new Error("Tu cuenta está inactiva. Contacta al administrador.");
    }

    await this.updateAgentStatus(agent.id, "online");
    return { ...agent, status: "online" as const };
  },

  async updateAgentStatus(id: number, status: AgentStatus) {
    const { error } = await db()
      .from("agents")
      .update({ status, updated_at: new Date().toISOString() })
      .eq("id", id);

    throwIfError(error);
  },

  async loadAll(currentAgent: Agent): Promise<CrmData> {
    const [labels, tickets, conversationRows, agents, quickReplies, settings, clientRows] =
      await Promise.all([
        db().from("labels").select("*").order("created_at"),
        db().from("tickets").select("*").order("created_at", { ascending: false }),
        fetchAllRows<Conversation>((from, to) =>
          db()
            .from("conversations")
            .select("*")
            .order("updated_at", { ascending: false })
            .range(from, to),
        ).then((data) => ({ data, error: null })),
        db().from("agents").select("*").order("created_at"),
        db().from("quick_replies").select("*").order("title"),
        db().from("crm_settings").select("*").eq("id", 1).maybeSingle(),
        fetchAllRows<Client>((from, to) =>
          db().from("clients").select("*").order("created_at").range(from, to),
        ).then((data) => ({ data, error: null })),
      ]);

    [labels, tickets, agents, quickReplies].forEach((result) =>
      throwIfError(result.error)
    );

    // Settings table may not exist until migration; soft-fail to AI default.
    if (settings.error) {
      console.warn("[crm_settings] load_failed", settings.error.message);
    }

    const rawConversations = (conversationRows.data || []).map(
      (conversation) => ({
        ...conversation,
        label_ids: conversation.label_ids || [],
        human_mode: Boolean(conversation.human_mode),
        bot_engine: conversation.bot_engine
          ? normalizeBotEngine(conversation.bot_engine)
          : null,
      })
    );

    const loadedClients = [...(clientRows.data || [])];
    const loadedClientIds = new Set(
      loadedClients.map((client) => Number(client.id)),
    );
    const missingClientIds = rawConversations
      .map((conversation) => Number(conversation.client_id || 0))
      .filter((clientId) => clientId > 0 && !loadedClientIds.has(clientId));

    if (missingClientIds.length) {
      const extraClients = await fetchClientsByIds(missingClientIds);
      loadedClients.push(...extraClients);
    }

    const settingsRow = settings.data as Record<string, unknown> | null;
    const crmSettings: CrmSettings = settingsRow
      ? {
          id: Number(settingsRow.id) || 1,
          bot_engine: normalizeBotEngine(settingsRow.bot_engine),
          ai_model:
            typeof (settingsRow.ai_model ?? settingsRow.gemini_model) ===
              "string" &&
            String(settingsRow.ai_model ?? settingsRow.gemini_model).trim()
              ? String(settingsRow.ai_model ?? settingsRow.gemini_model).trim()
              : DEFAULT_AI_MODEL,
          ai_system_prompt:
            typeof settingsRow.ai_system_prompt === "string"
              ? settingsRow.ai_system_prompt
              : null,
          payment_success_message:
            typeof settingsRow.payment_success_message === "string"
              ? settingsRow.payment_success_message
              : null,
          payment_approved_label_ids: Array.isArray(
            settingsRow.payment_approved_label_ids,
          )
            ? settingsRow.payment_approved_label_ids
                .map((id: unknown) => Number(id))
                .filter((id: number) => Number.isFinite(id) && id > 0)
            : [],
          ai_recovery_messages: parseAiRecoveryMessages(
            settingsRow.ai_recovery_messages,
          ),
          office_hours:
            settingsRow.office_hours !== undefined &&
            settingsRow.office_hours !== null
              ? parseOfficeHoursConfig(settingsRow.office_hours)
              : DEFAULT_OFFICE_HOURS,
          after_hours_payments:
            settingsRow.after_hours_payments !== undefined &&
            settingsRow.after_hours_payments !== null
              ? parseAfterHoursPaymentsConfig(settingsRow.after_hours_payments)
              : DEFAULT_AFTER_HOURS_PAYMENTS,
          ui_accent: parseCrmAccentId(settingsRow.ui_accent),
          updated_at:
            typeof settingsRow.updated_at === "string"
              ? settingsRow.updated_at
              : null,
          updated_by:
            typeof settingsRow.updated_by === "number"
              ? settingsRow.updated_by
              : settingsRow.updated_by
                ? Number(settingsRow.updated_by)
                : null,
        }
      : {
          id: 1,
          bot_engine: DEFAULT_BOT_ENGINE,
          ai_model: DEFAULT_AI_MODEL,
          ai_system_prompt: null,
          payment_success_message: null,
          payment_approved_label_ids: [],
          ai_recovery_messages: { ...EMPTY_AI_RECOVERY_MESSAGES },
          office_hours: DEFAULT_OFFICE_HOURS,
          after_hours_payments: DEFAULT_AFTER_HOURS_PAYMENTS,
          ui_accent: DEFAULT_CRM_ACCENT,
          updated_at: null,
          updated_by: null,
        };

    return {
      labels: (labels.data || []) as Label[],
      clients: loadedClients,
      tickets: (tickets.data || []) as Ticket[],
      quickReplies: (quickReplies.data || []) as QuickReply[],
      conversations:
        currentAgent.role === "agent"
          ? rawConversations.filter((conversation) => {
              const ownerId = Number(conversation.agent_id);
              return (
                !Number.isFinite(ownerId) ||
                ownerId <= 0 ||
                ownerId === Number(currentAgent.id)
              );
            })
          : rawConversations,
      agents: (agents.data || []) as Agent[],
      settings: crmSettings,
    };
  },

  async updateCrmSettings(
    agentId: number,
    patch: {
      ai_model?: string;
      ai_system_prompt?: string | null;
      payment_success_message?: string | null;
      payment_approved_label_ids?: number[];
      ai_recovery_messages?: import("./ai-recovery-messages").AiRecoveryMessages;
      office_hours?: import("./office-hours").OfficeHoursConfig;
      after_hours_payments?: import("./office-hours").AfterHoursPaymentsConfig;
    },
  ) {
    const response = await fetch("/api/crm/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent_id: agentId,
        ...patch,
      }),
    });

    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || "No se pudieron guardar los ajustes");
    }

    return data.settings as CrmSettings;
  },

  async updateAppearance(
    agentId: number,
    patch: {
      ui_accent?: CrmAccentId;
      ui_mode?: CrmColorMode;
      office_ui_accent?: CrmAccentId;
    },
  ) {
    const response = await fetch("/api/crm/appearance", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent_id: agentId,
        ...patch,
      }),
    });

    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || "No se pudo guardar la apariencia");
    }

    return data as {
      ui_accent?: CrmAccentId;
      ui_mode?: CrmColorMode | null;
      office_ui_accent: CrmAccentId;
    };
  },

  async loadMessages(conversationId: number) {
    const { data, error } = await db()
      .from("messages")
      .select("*")
      .eq("conversation_id", conversationId)
      .order("created_at");

    throwIfError(error);
    return (data || []) as Message[];
  },

  async clearUnread(conversationId: number) {
    const { error } = await db()
      .from("conversations")
      .update({ unread: 0 })
      .eq("id", conversationId);

    throwIfError(error);
  },

  async sendMessage(conversationId: number, content: string, senderType: "agent" | "bot") {
    const now = new Date().toISOString();
    const { data, error } = await db()
      .from("messages")
      .insert({
        conversation_id: conversationId,
        type: "out",
        content,
        sender_type: senderType,
      })
      .select()
      .single<Message>();

    throwIfError(error);

    const { error: conversationError } = await db()
      .from("conversations")
      .update({ preview: content, updated_at: now })
      .eq("id", conversationId);

    throwIfError(conversationError);
    return ensureData(data, "No se pudo guardar el mensaje");
  },

  async addNote(conversationId: number, content: string) {
    const { data, error } = await db()
      .from("messages")
      .insert({
        conversation_id: conversationId,
        type: "note",
        content,
        sender_type: "agent",
      })
      .select()
      .single<Message>();

    throwIfError(error);
    return ensureData(data, "No se pudo guardar la nota");
  },

  async updateConversation(
    conversationId: number,
    payload: Partial<
      Pick<
        Conversation,
        "human_mode" | "status" | "label_ids" | "agent_id" | "agent_control"
      >
    >
  ) {
    const { error } = await db()
      .from("conversations")
      .update({ ...payload, updated_at: new Date().toISOString() })
      .eq("id", conversationId);

    throwIfError(error);
  },

  async bulkUpdateConversations(
    conversationIds: number[],
    payload: Partial<
      Pick<
        Conversation,
        "human_mode" | "status" | "label_ids" | "agent_id" | "agent_control"
      >
    >,
  ): Promise<void> {
    if (!conversationIds.length) return;

    const { error } = await db()
      .from("conversations")
      .update({ ...payload, updated_at: new Date().toISOString() })
      .in("id", conversationIds);

    throwIfError(error);
  },

  async bulkUpdateConversationLabels(
    updates: { id: number; label_ids: number[] }[],
  ): Promise<void> {
    if (!updates.length) return;

    const CHUNK_SIZE = 10;
    for (let i = 0; i < updates.length; i += CHUNK_SIZE) {
      const chunk = updates.slice(i, i + CHUNK_SIZE);
      await Promise.all(
        chunk.map((item) =>
          db()
            .from("conversations")
            .update({
              label_ids: item.label_ids,
              updated_at: new Date().toISOString(),
            })
            .eq("id", item.id),
        ),
      );
    }
  },

  async takeControlConversation(conversationId: number, agent: Pick<Agent, "id" | "name">) {
    const { data, error } = await db()
      .from("conversations")
      .update({
        human_mode: true,
        agent_id: agent.id,
        agent_control: agent.name,
        updated_at: new Date().toISOString(),
      })
      .eq("id", conversationId)
      .or(`agent_id.is.null,agent_id.eq.${agent.id}`)
      .select("*")
      .maybeSingle<Conversation>();

    throwIfError(error);

    if (!data) {
      throw new Error("La conversación ya está asignada a otro asesor");
    }

    return {
      ...data,
      label_ids: data.label_ids || [],
      human_mode: Boolean(data.human_mode),
    } as Conversation;
  },

  async resolveTicketForClient(clientId: number | null) {
    if (!clientId) return;

    const { data } = await db()
      .from("tickets")
      .select("*")
      .eq("client_id", clientId)
      .neq("status", "Resuelto")
      .limit(1)
      .maybeSingle<Ticket>();

    if (!data) return;

    const { error } = await db()
      .from("tickets")
      .update({ status: "Resuelto" })
      .eq("id", data.id);

    throwIfError(error);
  },

  async archiveAndResolveConversation(
    conversationId: number,
    resolvedBy: number,
  ): Promise<number> {
    const response = await fetch("/api/crm/conversations/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversationId, resolvedBy }),
    });

    const payload = (await response.json()) as {
      historyId?: number;
      error?: string;
    };

    if (!response.ok) {
      throw new Error(payload.error || "No se pudo archivar la conversación");
    }

    if (!payload.historyId) {
      throw new Error("No se recibió el historial de la conversación");
    }

    return payload.historyId;
  },

  async archiveAndResolveConversations(
    conversationIds: number[],
    resolvedBy: number,
  ): Promise<{
    resolvedIds: number[];
    failedIds: { id: number; error: string }[];
  }> {
    if (!conversationIds.length) {
      return { resolvedIds: [], failedIds: [] };
    }

    const response = await fetch("/api/crm/conversations/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversationIds, resolvedBy }),
    });

    const payload = (await response.json()) as {
      resolvedIds?: number[];
      failedIds?: { id: number; error: string }[];
      error?: string;
    };

    if (!response.ok) {
      throw new Error(
        payload.error || "No se pudieron resolver las conversaciones",
      );
    }

    return {
      resolvedIds: payload.resolvedIds || [],
      failedIds: payload.failedIds || [],
    };
  },

  async loadConversationHistory(input?: {
    limit?: number;
    offset?: number;
    from?: string | null;
    to?: string | null;
    q?: string | null;
  }): Promise<{
    entries: ConversationHistory[];
    total: number;
    limit: number;
    offset: number;
  }> {
    const params = new URLSearchParams();
    if (input?.limit) params.set("limit", String(input.limit));
    if (input?.offset) params.set("offset", String(input.offset));
    if (input?.from) params.set("from", input.from);
    if (input?.to) params.set("to", input.to);
    if (input?.q) params.set("q", input.q);

    const query = params.toString();
    const response = await fetch(
      `/api/crm/conversations/history${query ? `?${query}` : ""}`,
    );

    const payload = (await response.json()) as {
      entries?: ConversationHistory[];
      total?: number;
      limit?: number;
      offset?: number;
      error?: string;
    };

    if (!response.ok) {
      throw new Error(
        payload.error || "No se pudo cargar el historial de conversaciones",
      );
    }

    return {
      entries: payload.entries ?? [],
      total: payload.total ?? payload.entries?.length ?? 0,
      limit: payload.limit ?? 20,
      offset: payload.offset ?? 0,
    };
  },

  async loadHistoryMessages(
    historyId: number,
    input?: { before?: string | null; limit?: number },
  ): Promise<{ messages: HistoryMessage[]; hasMore: boolean }> {
    const params = new URLSearchParams();
    if (input?.before) params.set("before", input.before);
    if (input?.limit) params.set("limit", String(input.limit));
    const query = params.toString();
    const response = await fetch(
      `/api/crm/conversations/history/${historyId}/messages${query ? `?${query}` : ""}`,
    );

    const payload = (await response.json()) as {
      messages?: HistoryMessage[];
      hasMore?: boolean;
      error?: string;
    };

    if (!response.ok) {
      throw new Error(
        payload.error || "No se pudieron cargar los mensajes del historial",
      );
    }

    return {
      messages: payload.messages ?? [],
      hasMore: Boolean(payload.hasMore),
    };
  },

  async createClient(input: CreateClientInput, existingClients: number) {
    const color = getColorByIndex(existingClients);
    const { data, error } = await db()
      .from("clients")
      .insert({
        name: input.name,
        phone: input.phone,
        plan: input.plan,
        zone: input.zone,
        account: input.account,
        franquicia: input.franquicia?.trim() || null,
        color: color.color,
        bg: color.bg,
        initials: getInitials(input.name),
      })
      .select()
      .single<Client>();

    throwIfError(error);
    return ensureData(data, "No se pudo crear el cliente");
  },

  async updateClient(clientId: number, input: UpdateClientInput) {
    const { data, error } = await db()
      .from("clients")
      .update({
        name: input.name,
        phone: input.phone,
        plan: input.plan,
        zone: input.zone,
        account: input.account,
        franquicia: input.franquicia.trim() || null,
        initials: getInitials(input.name),
      })
      .eq("id", clientId)
      .select()
      .single<Client>();

    throwIfError(error);
    return ensureData(data, "No se pudo actualizar el cliente");
  },

  async deleteClient(clientId: number) {
    const { error } = await db().from("clients").delete().eq("id", clientId);
    if (!error) return;

    const code =
      typeof error === "object" && error && "code" in error
        ? String((error as { code?: unknown }).code || "")
        : "";
    if (code === "23503") {
      throw new Error(
        "No se puede eliminar este cliente porque tiene conversaciones, pagos u otros registros asociados.",
      );
    }

    const message =
      typeof error === "object" && error && "message" in error
        ? String((error as { message?: unknown }).message || "").trim()
        : "";
    throw new Error(message || "No se pudo eliminar el cliente");
  },

  async getClientById(clientId: number) {
    const { data, error } = await db()
      .from("clients")
      .select("*")
      .eq("id", clientId)
      .maybeSingle<Client>();

    throwIfError(error);
    return data;
  },

  async getClientsByIds(clientIds: number[]) {
    return fetchClientsByIds(clientIds);
  },

  async createTicket(input: CreateTicketInput) {
    const { data, error } = await db()
      .from("tickets")
      .insert({
        id: createTicketId(),
        client_id: input.clientId,
        type: input.type,
        status: "Abierto",
        agent: input.agent,
        description: input.description,
      })
      .select()
      .single<Ticket>();

    throwIfError(error);
    return ensureData(data, "No se pudo crear el ticket");
  },

  async createLabel(input: CreateLabelInput) {
    const { data, error } = await db()
      .from("labels")
      .insert(input)
      .select()
      .single<Label>();

    throwIfError(error);
    return ensureData(data, "No se pudo crear la etiqueta");
  },

  async createQuickReply(input: CreateQuickReplyInput, createdBy: number) {
    const title = input.title.trim();
    const content = input.content.trim();
    if (!title) throw new Error("El título es requerido");
    if (!content) throw new Error("El contenido es requerido");

    const shortcut = normalizeShortcut(input.shortcut);
    const category = input.category?.trim() || null;

    const { data, error } = await db()
      .from("quick_replies")
      .insert({
        title,
        content,
        shortcut,
        category,
        is_active: true,
        created_by: createdBy,
      })
      .select()
      .single<QuickReply>();

    throwIfError(error);
    return ensureData(data, "No se pudo crear la respuesta rápida");
  },

  async updateQuickReply(id: number, input: UpdateQuickReplyInput) {
    const title = input.title.trim();
    const content = input.content.trim();
    if (!title) throw new Error("El título es requerido");
    if (!content) throw new Error("El contenido es requerido");

    const shortcut = normalizeShortcut(input.shortcut);
    const category = input.category?.trim() || null;

    const payload = {
      title,
      content,
      shortcut,
      category,
      ...(typeof input.is_active === "boolean"
        ? { is_active: input.is_active }
        : {}),
      updated_at: new Date().toISOString(),
    };

    const { data, error } = await db()
      .from("quick_replies")
      .update(payload)
      .eq("id", id)
      .select()
      .single<QuickReply>();

    throwIfError(error);
    return ensureData(data, "No se pudo actualizar la respuesta rápida");
  },

  async toggleQuickReplyStatus(id: number, isActive: boolean) {
    const { data, error } = await db()
      .from("quick_replies")
      .update({
        is_active: isActive,
        updated_at: new Date().toISOString(),
      })
      .eq("id", id)
      .select()
      .single<QuickReply>();

    throwIfError(error);
    return ensureData(data, "No se pudo actualizar el estado de la respuesta rápida");
  },

  async deleteQuickReply(id: number) {
    const { error } = await db()
      .from("quick_replies")
      .delete()
      .eq("id", id);

    throwIfError(error);
  },

  async deleteLabel(labelId: number, conversations: Conversation[]) {
    const { error } = await db().from("labels").delete().eq("id", labelId);
    throwIfError(error);

    const affected = conversations.filter((conversation) =>
      conversation.label_ids.includes(labelId)
    );

    await Promise.all(
      affected.map((conversation) =>
        this.updateConversation(conversation.id, {
          label_ids: conversation.label_ids.filter((id) => id !== labelId),
        })
      )
    );
  },

  async upsertAgent(input: UpsertAgentInput, existingAgents: number) {
    const color = CRM_COLORS[existingAgents % CRM_COLORS.length];
    const payload = {
      name: input.name,
      email: input.email,
      role: input.role,
      max_conversations: input.maxConversations,
      initials: input.initials,
      updated_at: new Date().toISOString(),
      ...(input.password ? { password: input.password } : {}),
    };

    if (input.id) {
      const { error } = await db().from("agents").update(payload).eq("id", input.id);
      throwIfError(error);
      return;
    }

    const { error } = await db()
      .from("agents")
      .insert({
        ...payload,
        avatar_color: color.color,
        avatar_bg: color.bg,
        status: "offline",
      });

    throwIfError(error);
  },

  async listSupervisors(agentId: number): Promise<Supervisor[]> {
    const response = await fetch(`/api/crm/supervisors?agent_id=${agentId}`);
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || "No se pudieron cargar los gerentes");
    }
    return (data.supervisors || []) as Supervisor[];
  },

  async upsertSupervisor(
    input: UpsertSupervisorInput,
    agentId: number,
  ): Promise<Supervisor> {
    const isEditing = Boolean(input.id);
    const method = isEditing ? "PATCH" : "POST";
    const response = await fetch("/api/crm/supervisors", {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent_id: agentId,
        id: input.id,
        name: input.name,
        phone: input.phone,
        wispro_employee_id: input.wisproEmployeeId,
        active: input.active,
      }),
    });

    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || "No se pudo guardar el gerente");
    }
    return data.supervisor as Supervisor;
  },

  async toggleSupervisorStatus(
    supervisor: Supervisor,
    agentId: number,
  ): Promise<Supervisor> {
    const response = await fetch("/api/crm/supervisors", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent_id: agentId,
        id: supervisor.id,
        active: !supervisor.active,
      }),
    });

    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || "No se pudo cambiar el estado del gerente");
    }
    return data.supervisor as Supervisor;
  },

  async listTechnicians(agentId: number): Promise<Technician[]> {
    const response = await fetch(`/api/crm/technicians?agent_id=${agentId}`);
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || "No se pudieron cargar los técnicos");
    }
    return (data.technicians || []) as Technician[];
  },

  async upsertTechnician(
    input: UpsertTechnicianInput,
    agentId: number,
  ): Promise<Technician> {
    const isEditing = Boolean(input.id);
    const method = isEditing ? "PATCH" : "POST";
    const response = await fetch("/api/crm/technicians", {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent_id: agentId,
        id: input.id,
        name: input.name,
        whatsapp_phone: input.whatsappPhone,
        document: input.document,
        notes: input.notes,
        active: input.active,
      }),
    });

    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || "No se pudo guardar el técnico");
    }
    return data.technician as Technician;
  },

  async toggleTechnicianStatus(
    technician: Technician,
    agentId: number,
  ): Promise<Technician> {
    const response = await fetch("/api/crm/technicians", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent_id: agentId,
        id: technician.id,
        active: !technician.active,
      }),
    });

    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || "No se pudo cambiar el estado del técnico");
    }
    return data.technician as Technician;
  },

  async deleteTechnician(
    technicianId: string,
    agentId: number,
  ): Promise<void> {
    const response = await fetch("/api/crm/technicians", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent_id: agentId,
        id: technicianId,
      }),
    });

    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || "No se pudo eliminar el técnico");
    }
  },
};
