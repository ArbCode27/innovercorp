"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { createClient } from "@supabase/supabase-js";
import { crmService } from "../_lib/crm-service";
import {
  filterConversations,
  getConversationFilterCounts,
  matchesConversationLabel,
  matchesConversationSearch,
} from "../_lib/conversation-filter-utils";
import { resolveRecipientPhone } from "../_lib/conversation-recipient";
import {
  applyInboundMessageToConversation,
  sortConversationsForInbox,
} from "../_lib/conversation-inbox-utils";
import { isAdminRole } from "../_lib/agent-role-utils";
import { getManualPaymentBlockReason } from "../_lib/client-profile-utils";
import { upsertClientInList } from "../_lib/client-realtime-utils";
import { clientBillingOrigin } from "../_lib/client-origin";
import {
  saeLinkService,
  type SaeLinkCandidate,
} from "../_lib/sae-link-service";
import { useSendMessage } from "./use-send-message";
import type {
  Agent,
  Client,
  Conversation,
  ConversationFilter,
  CreateClientInput,
  UpdateClientInput,
  CreateLabelInput,
  CreateQuickReplyInput,
  CreateTicketInput,
  CrmData,
  Label,
  Message,
  QuickReply,
  Ticket,
  UpdateQuickReplyInput,
  UpsertAgentInput,
} from "../_lib/types";
import { DEFAULT_BOT_ENGINE } from "../_lib/bot-engine";
import { DEFAULT_AI_MODEL } from "../_lib/ai-models";

// ── Supabase client para Realtime ─────────────────────────
const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
);

const emptyData: CrmData = {
  agents: [],
  clients: [],
  conversations: [],
  labels: [],
  quickReplies: [],
  tickets: [],
  settings: {
    id: 1,
    bot_engine: DEFAULT_BOT_ENGINE,
    ai_model: DEFAULT_AI_MODEL,
    ai_system_prompt: null,
    payment_success_message: null,
    payment_approved_label_ids: [],
    ai_recovery_messages: undefined,
    office_hours: undefined,
    after_hours_payments: undefined,
    ui_accent: undefined,
    updated_at: null,
    updated_by: null,
  },
};

const MAX_WHATSAPP_AUDIO_BYTES = 16 * 1024 * 1024;
const MAX_WHATSAPP_IMAGE_BYTES = 5 * 1024 * 1024;
const formatVoiceNotePreview = (durationMs: number) => {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return `🎤 Nota de voz (${minutes}:${seconds})`;
};

export const useCrmData = (agent: Agent | null) => {
  const [data, setData] = useState<CrmData>(emptyData);
  const [messages, setMessages] = useState<Message[]>([]);
  const [selectedConversationId, setSelectedConversationId] = useState<
    number | null
  >(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isMessagesLoading, setIsMessagesLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [conversationFilter, setConversationFilter] =
    useState<ConversationFilter>("all");
  const [selectedLabelId, setSelectedLabelId] = useState<number | null>(null);
  const [myAssignedSearchTerm, setMyAssignedSearchTerm] = useState("");
  const [myAssignedIncludeResolved, setMyAssignedIncludeResolved] =
    useState(false);
  const [myAssignedSelectedLabelId, setMyAssignedSelectedLabelId] = useState<
    number | null
  >(null);
  const {
    sendMessage: sendWhatsAppMessage,
    sendVoiceNote: sendWhatsAppVoiceNote,
    sendImageMessage: sendWhatsAppImageMessage,
    processPaymentReceipt: processPaymentReceiptRequest,
    resendMessage: resendWhatsAppMessage,
    isSending: isSendingMessage,
  } = useSendMessage();
  const [isResolvingConversation, setIsResolvingConversation] = useState(false);
  const [isBulkProcessing, setIsBulkProcessing] = useState(false);

  // Ref para acceder al selectedConversationId dentro de los listeners de Realtime
  const selectedConversationIdRef = useRef<number | null>(null);
  const conversationsRef = useRef<Conversation[]>([]);
  const clientsRef = useRef<Client[]>([]);

  useEffect(() => {
    selectedConversationIdRef.current = selectedConversationId;
  }, [selectedConversationId]);

  useEffect(() => {
    conversationsRef.current = data.conversations;
  }, [data.conversations]);

  useEffect(() => {
    clientsRef.current = data.clients;
  }, [data.clients]);

  const applyClientRealtimeRow = useCallback(
    (incoming: Client, options?: { previous?: Client | null }) => {
      const previous =
        options?.previous ??
        clientsRef.current.find(
          (client) => Number(client.id) === Number(incoming.id),
        ) ??
        null;

      clientsRef.current = upsertClientInList(clientsRef.current, incoming);

      setData((current) => ({
        ...current,
        clients: upsertClientInList(current.clients, incoming),
      }));

      const selectedId = selectedConversationIdRef.current;
      if (!selectedId) return;

      const openConversation = conversationsRef.current.find(
        (conversation) => conversation.id === selectedId,
      );
      if (!openConversation || openConversation.client_id !== incoming.id) {
        return;
      }

      const hadSaeLink = Boolean(String(previous?.sae_abonado_id || "").trim());
      const hasSaeLink = Boolean(String(incoming.sae_abonado_id || "").trim());
      if (!hadSaeLink && hasSaeLink) {
        toast.success(
          incoming.name
            ? `Cliente vinculado: ${incoming.name}`
            : "Cliente vinculado a SAE",
        );
      }
    },
    [],
  );

  const ensureClientInMemory = useCallback(
    async (clientId: number) => {
      const normalizedId = Number(clientId);
      if (!normalizedId) return;
      if (
        clientsRef.current.some((client) => Number(client.id) === normalizedId)
      ) {
        return;
      }

      try {
        const client = await crmService.getClientById(normalizedId);
        if (!client) return;
        applyClientRealtimeRow(client);
      } catch (error) {
        console.warn("[CRM_REALTIME] ensure_client_failed", {
          clientId: normalizedId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [applyClientRealtimeRow],
  );

  // ── REALTIME: mensajes nuevos ──────────────────────────
  useEffect(() => {
    const channel = supabase
      .channel("realtime:messages")
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "messages",
        },
        (payload) => {
          const newMessage = payload.new as Message;
          const isOpenConversation =
            newMessage.conversation_id === selectedConversationIdRef.current;

          if (isOpenConversation) {
            setMessages((current) => {
              const exists = current.some((m) => m.id === newMessage.id);
              if (exists) return current;
              return [...current, newMessage];
            });
            return;
          }

          if (newMessage.type !== "in") return;

          setData((current) => ({
            ...current,
            conversations: current.conversations.map((conversation) =>
              conversation.id === newMessage.conversation_id
                ? applyInboundMessageToConversation(conversation, newMessage, {
                    incrementUnread: true,
                  })
                : conversation,
            ),
          }));
        },
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          console.log("✅ Realtime mensajes conectado");
        }
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  // ── REALTIME: conversaciones ───────────────────────────
  useEffect(() => {
    const channel = supabase
      .channel("realtime:conversations")
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "conversations",
        },
        (payload) => {
          const newConv = payload.new as Conversation;
          setData((current) => ({
            ...current,
            conversations: [newConv, ...current.conversations],
          }));
          const clientId = Number(newConv.client_id || 0);
          if (clientId) void ensureClientInMemory(clientId);
        },
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "conversations",
        },
        (payload) => {
          const updated = payload.new as Conversation;
          const previous = conversationsRef.current.find(
            (conversation) => conversation.id === updated.id,
          );

          setData((current) => ({
            ...current,
            conversations: current.conversations.map((conv) =>
              conv.id === updated.id ? { ...conv, ...updated } : conv,
            ),
          }));

          const nextClientId = Number(updated.client_id || 0);
          const prevClientId = Number(previous?.client_id || 0);
          if (nextClientId && nextClientId !== prevClientId) {
            void ensureClientInMemory(nextClientId);
          }
        },
      )
      .on(
        "postgres_changes",
        {
          event: "DELETE",
          schema: "public",
          table: "conversations",
        },
        (payload) => {
          const deletedId = (payload.old as { id?: number }).id;
          if (!deletedId) return;

          setData((current) => ({
            ...current,
            conversations: current.conversations.filter(
              (conv) => conv.id !== deletedId,
            ),
          }));

          if (selectedConversationIdRef.current === deletedId) {
            setSelectedConversationId(null);
            setMessages([]);
          }
        },
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          console.log("✅ Realtime conversaciones conectado");
        }
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [ensureClientInMemory]);

  // ── REALTIME: clientes ─────────────────────────────────
  useEffect(() => {
    const channel = supabase
      .channel("realtime:clients")
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "clients",
        },
        (payload) => {
          applyClientRealtimeRow(payload.new as Client);
        },
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "clients",
        },
        (payload) => {
          const updatedClient = payload.new as Client;
          const previous = clientsRef.current.find(
            (client) => client.id === updatedClient.id,
          );
          applyClientRealtimeRow(updatedClient, { previous });
        },
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          console.log("✅ Realtime clientes conectado");
        }
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [applyClientRealtimeRow]);

  const loadData = useCallback(async () => {
    if (!agent) return;

    setIsLoading(true);
    try {
      const nextData = await crmService.loadAll(agent);
      setData(nextData);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "No se pudo cargar el CRM",
      );
    } finally {
      setIsLoading(false);
    }
  }, [agent]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Una vez por sesión: limpia wispro_id/envoicing de clientes (solo admin).
  useEffect(() => {
    if (!agent?.id || !isAdminRole(agent.role)) return;
    const storageKey = `crm_purge_wispro_v1_${agent.id}`;
    try {
      if (typeof window !== "undefined" && window.sessionStorage.getItem(storageKey)) {
        return;
      }
    } catch {
      // sessionStorage puede fallar en modo privado
    }

    let cancelled = false;
    const run = async () => {
      try {
        const response = await fetch("/api/crm/clients/purge-wispro", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ agent_id: agent.id }),
        });
        const payload = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          updated?: number;
          error?: string;
        };
        if (!response.ok || !payload.ok) return;
        try {
          window.sessionStorage.setItem(storageKey, "1");
        } catch {
          // ignore
        }
        if (!cancelled && (payload.updated || 0) > 0) {
          toast.success(
            `Se limpiaron ${payload.updated} fichas Wispro. Ahora solo se usa SAE.`,
          );
          await loadData();
        }
      } catch {
        // La limpieza es best-effort; el admin también puede lanzarla en Ajustes SAE.
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [agent, loadData]);

  const selectedConversation = useMemo(
    () =>
      data.conversations.find(
        (conversation) => conversation.id === selectedConversationId,
      ) || null,
    [data.conversations, selectedConversationId],
  );

  const clientsById = useMemo(() => {
    const map = new Map<number, Client>();
    for (const client of data.clients) {
      map.set(Number(client.id), client);
    }
    return map;
  }, [data.clients]);

  const selectedClient = useMemo(() => {
    const clientId = Number(selectedConversation?.client_id || 0);
    if (!clientId) return null;
    return clientsById.get(clientId) ?? null;
  }, [clientsById, selectedConversation?.client_id]);

  const myAssignedConversations = useMemo(() => {
    if (!agent) return [];

    const agentId = Number(agent.id);
    return data.conversations.filter(
      (conversation) => Number(conversation.agent_id) === agentId,
    );
  }, [agent, data.conversations]);

  const filteredMyAssignedConversations = useMemo(() => {
    return sortConversationsForInbox(
      myAssignedConversations.filter((conversation) => {
        if (
          !myAssignedIncludeResolved &&
          conversation.status === "resuelto"
        ) {
          return false;
        }

        if (
          !matchesConversationLabel(conversation, myAssignedSelectedLabelId)
        ) {
          return false;
        }

        return matchesConversationSearch(
          conversation,
          clientsById,
          myAssignedSearchTerm,
        );
      }),
    );
  }, [
    clientsById,
    myAssignedConversations,
    myAssignedIncludeResolved,
    myAssignedSearchTerm,
    myAssignedSelectedLabelId,
  ]);

  const myActiveAssignedCount = useMemo(
    () =>
      myAssignedConversations.filter(
        (conversation) => conversation.status !== "resuelto",
      ).length,
    [myAssignedConversations],
  );

  const unassignedConversations = useMemo(
    () => data.conversations.filter((conversation) => !conversation.agent_id),
    [data.conversations],
  );

  const filteredConversations = useMemo(
    () =>
      sortConversationsForInbox(
        filterConversations(unassignedConversations, clientsById, {
          searchTerm,
          selectedLabelId,
          modeFilter: conversationFilter,
        }),
      ),
    [
      clientsById,
      conversationFilter,
      searchTerm,
      selectedLabelId,
      unassignedConversations,
    ],
  );

  const conversationFilterCounts = useMemo(
    () =>
      getConversationFilterCounts(
        unassignedConversations,
        clientsById,
        searchTerm,
        selectedLabelId,
      ),
    [clientsById, searchTerm, selectedLabelId, unassignedConversations],
  );

  const selectConversation = async (conversationId: number | null) => {
    if (conversationId === null) {
      setSelectedConversationId(null);
      setMessages([]);
      return;
    }

    setSelectedConversationId(conversationId);

    const conversation = data.conversations.find(
      (item) => item.id === conversationId,
    );

    if (conversation?.unread) {
      setData((current) => ({
        ...current,
        conversations: current.conversations.map((item) =>
          item.id === conversationId ? { ...item, unread: 0 } : item,
        ),
      }));
    }

    setIsMessagesLoading(true);

    try {
      const clientId = Number(conversation?.client_id || 0);
      const tasks: Promise<unknown>[] = [
        crmService.loadMessages(conversationId),
      ];
      if (conversation?.unread) {
        tasks.push(crmService.clearUnread(conversationId));
      }
      if (clientId) {
        tasks.push(ensureClientInMemory(clientId));
      }

      const [loadedMessages] = await Promise.all(tasks);
      setMessages(loadedMessages as Message[]);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudo abrir la conversación",
      );
    } finally {
      setIsMessagesLoading(false);
    }
  };

  const sendMessage = async (content: string) => {
    if (!selectedConversation) return;

    const trimmedContent = content.trim();
    if (!trimmedContent) {
      throw new Error("El mensaje no puede estar vacío");
    }

    const to = resolveRecipientPhone(selectedClient, selectedConversation);
    if (!to) {
      console.warn("[WHATSAPP_CLIENT] send_skipped", {
        reason: "missing_recipient",
        conversationId: selectedConversation.id,
        clientId: selectedClient?.id ?? null,
      });
      throw new Error(
        "No hay un número de WhatsApp disponible para responder esta conversación",
      );
    }

    const response = await sendWhatsAppMessage({
      to,
      message: trimmedContent,
      conversation_id: selectedConversation.id,
      agent_id: selectedConversation.human_mode ? agent?.id : undefined,
    });

    // Agregar optimistamente — Realtime lo deduplicará si llega de nuevo
    setMessages((current) => {
      const exists = current.some((m) => m.id === response.message.id);
      if (exists) return current;
      return [...current, response.message];
    });

    setData((current) => ({
      ...current,
      conversations: current.conversations.map((conversation) =>
        conversation.id === selectedConversation.id
          ? {
              ...conversation,
              preview: trimmedContent,
              updated_at: new Date().toISOString(),
            }
          : conversation,
      ),
    }));
  };

  const sendVoiceNote = async (
    audioBlob: Blob,
    meta: { durationMs: number; mimeType: string },
  ) => {
    if (!selectedConversation) return;
    if (!agent) {
      throw new Error("Debes iniciar sesión como agente para enviar notas de voz");
    }
    if (!selectedConversation.human_mode) {
      throw new Error(
        "Toma control de la conversación antes de enviar una nota de voz",
      );
    }

    if (!audioBlob || audioBlob.size <= 0) {
      throw new Error("Graba una nota de voz válida antes de enviarla");
    }

    if (audioBlob.size > MAX_WHATSAPP_AUDIO_BYTES) {
      throw new Error("La nota de voz supera el límite de 16 MB");
    }

    const normalizedAudio = new Blob([audioBlob], {
      type: meta.mimeType || audioBlob.type || "audio/webm",
    });

    const to = resolveRecipientPhone(selectedClient, selectedConversation);
    if (!to) {
      throw new Error(
        "No hay un número de WhatsApp disponible para responder esta conversación",
      );
    }

    const response = await sendWhatsAppVoiceNote({
      to,
      audio: normalizedAudio,
      conversation_id: selectedConversation.id,
      duration_ms: meta.durationMs,
      agent_id: agent.id,
    });

    const preview = response.message.content || formatVoiceNotePreview(meta.durationMs);

    setMessages((current) => {
      const exists = current.some((message) => message.id === response.message.id);
      if (exists) return current;
      return [...current, response.message];
    });

    setData((current) => ({
      ...current,
      conversations: current.conversations.map((conversation) =>
        conversation.id === selectedConversation.id
          ? {
              ...conversation,
              preview,
              updated_at: new Date().toISOString(),
            }
          : conversation,
      ),
    }));
  };

  const sendImageMessage = async (imageFile: File, caption?: string) => {
    if (!selectedConversation) return;
    if (!agent) {
      throw new Error("Debes iniciar sesión como agente para enviar imágenes");
    }
    if (!selectedConversation.human_mode) {
      throw new Error(
        "Toma control de la conversación antes de enviar una imagen",
      );
    }

    if (!(imageFile instanceof File) || imageFile.size <= 0) {
      throw new Error("Selecciona una imagen válida antes de enviarla");
    }
    if (imageFile.size > MAX_WHATSAPP_IMAGE_BYTES) {
      throw new Error("La imagen supera el límite de 5 MB");
    }

    const to = resolveRecipientPhone(selectedClient, selectedConversation);
    if (!to) {
      throw new Error(
        "No hay un número de WhatsApp disponible para responder esta conversación",
      );
    }

    const trimmedCaption = caption?.trim();
    const response = await sendWhatsAppImageMessage({
      to,
      image: imageFile,
      conversation_id: selectedConversation.id,
      agent_id: agent.id,
      caption: trimmedCaption,
    });

    const preview = trimmedCaption || "Imagen";

    setMessages((current) => {
      const exists = current.some((message) => message.id === response.message.id);
      if (exists) return current;
      return [...current, response.message];
    });

    setData((current) => ({
      ...current,
      conversations: current.conversations.map((conversation) =>
        conversation.id === selectedConversation.id
          ? {
              ...conversation,
              preview,
              updated_at: new Date().toISOString(),
            }
          : conversation,
      ),
    }));
  };

  const processPaymentReceipt = async (messageId: number) => {
    if (!selectedConversation || !agent) {
      throw new Error("No hay una conversación activa para procesar el comprobante");
    }

    const message = messages.find((item) => item.id === messageId);
    if (!message) {
      throw new Error("No se encontró el mensaje del comprobante");
    }

    if (message.type !== "in" || message.media_type !== "image") {
      throw new Error("Solo se pueden procesar imágenes enviadas por clientes");
    }

    const blockReason = getManualPaymentBlockReason(selectedClient);
    if (blockReason) {
      throw new Error(blockReason);
    }

    await processPaymentReceiptRequest({
      message_id: messageId,
      conversation_id: selectedConversation.id,
      agent_id: agent.id,
    });

    setMessages((current) =>
      current.map((item) => {
        if (item.id !== messageId) return item;
        return {
          ...item,
          metadata: {
            ...(item.metadata || {}),
            payment_receipt_requested: true,
            payment_receipt_requested_at: new Date().toISOString(),
            payment_receipt_requested_by: agent.id,
          },
        };
      }),
    );
  };

  const handleManualPaymentSuccess = (info: {
    messageId: number;
    paymentId: string;
    amountUsd: number;
    amountBs?: number;
    bank: string;
    transactionCode: string;
    approvedInCrm: boolean;
  }) => {
    setMessages((current) =>
      current.map((item) => {
        if (item.id !== info.messageId) return item;
        return {
          ...item,
          metadata: {
            ...(item.metadata || {}),
            payment_registered: true,
            payment_registered_at: new Date().toISOString(),
            payment_registered_by: agent?.id,
            crm_payment_id: info.paymentId,
            payment_amount: info.amountUsd,
            payment_amount_bs: info.amountBs,
            payment_bank: info.bank,
            payment_transaction_code: info.transactionCode,
            payment_approved: info.approvedInCrm,
          },
        };
      }),
    );
  };

  const resendMessage = async (messageId: number) => {
    if (!selectedConversation || !agent) {
      throw new Error("No hay una conversación activa para reenviar el mensaje");
    }

    if (!selectedConversation.human_mode) {
      console.warn("[WHATSAPP_CLIENT] resend_skipped", {
        reason: "not_human_mode",
        conversationId: selectedConversation.id,
        messageId,
      });
      throw new Error("Toma control de la conversación antes de reenviar mensajes");
    }

    const message = messages.find((item) => item.id === messageId);
    if (!message) {
      throw new Error("No se encontró el mensaje a reenviar");
    }

    if (message.type !== "out" || message.status !== "failed") {
      throw new Error("Solo se pueden reenviar mensajes salientes fallidos");
    }

    if (message.media_type) {
      throw new Error("Por ahora solo se pueden reenviar mensajes de texto");
    }

    const response = await resendWhatsAppMessage({
      message_id: messageId,
      conversation_id: selectedConversation.id,
      agent_id: agent.id,
    });

    setMessages((current) =>
      current.map((item) =>
        item.id === messageId ? { ...item, ...response.message } : item,
      ),
    );

    setData((current) => ({
      ...current,
      conversations: current.conversations.map((conversation) =>
        conversation.id === selectedConversation.id
          ? {
              ...conversation,
              preview: response.message.content || conversation.preview,
              updated_at: new Date().toISOString(),
            }
          : conversation,
      ),
    }));
  };

  const addNote = async (content: string) => {
    if (!selectedConversation) return;

    const saved = await crmService.addNote(selectedConversation.id, content);
    setMessages((current) => [...current, saved]);
    toast.info("Nota agregada");
  };

  const updateConversationLocal = (conversation: Conversation) => {
    setData((current) => ({
      ...current,
      conversations: current.conversations.map((item) =>
        item.id === conversation.id ? conversation : item,
      ),
    }));
  };

  const takeControl = async () => {
    if (!selectedConversation || !agent) return;
    if (selectedConversation.agent_id && selectedConversation.agent_id !== agent.id) {
      toast.error("Esta conversación ya está asignada a otro asesor");
      return;
    }

    try {
      const updatedConversation = await crmService.takeControlConversation(
        selectedConversation.id,
        {
          id: agent.id,
          name: agent.name,
        },
      );
      updateConversationLocal(updatedConversation);
      toast.warning("Control tomado");
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudo tomar control de la conversación",
      );
    }
  };

  const reactivateBot = async () => {
    if (!selectedConversation) return;

    await crmService.updateConversation(selectedConversation.id, {
      human_mode: false,
    });
    updateConversationLocal({
      ...selectedConversation,
      human_mode: false,
    });
    toast.success("Bot IA reactivado");
  };

  const updateAiSystemPrompt = async (prompt: string | null) => {
    if (!agent) return;
    if (!isAdminRole(agent.role)) {
      toast.error("Solo un administrador puede cambiar el prompt de IA");
      return;
    }

    const normalized =
      typeof prompt === "string" ? prompt.trim() || null : null;

    try {
      const settings = await crmService.updateCrmSettings(agent.id, {
        ai_system_prompt: normalized,
      });
      setData((current) => ({ ...current, settings }));
      toast.success(
        normalized
          ? "Prompt de IA actualizado"
          : "Prompt restaurado al predeterminado",
      );
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudo guardar el prompt de IA",
      );
      throw error;
    }
  };

  const updateOfficeHoursSettings = async (input: {
    office_hours: import("../_lib/office-hours").OfficeHoursConfig;
    after_hours_payments: import("../_lib/office-hours").AfterHoursPaymentsConfig;
  }) => {
    if (!agent) return;
    if (!isAdminRole(agent.role)) {
      toast.error("Solo un administrador puede cambiar los horarios");
      return;
    }

    try {
      const settings = await crmService.updateCrmSettings(agent.id, {
        office_hours: input.office_hours,
        after_hours_payments: input.after_hours_payments,
      });
      setData((current) => ({ ...current, settings }));
      toast.success("Horario de oficina actualizado");
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudo guardar el horario de oficina",
      );
      throw error;
    }
  };

  const updatePaymentSuccessMessage = async (message: string | null) => {
    if (!agent) return;
    if (!isAdminRole(agent.role)) {
      toast.error("Solo un administrador puede cambiar el mensaje de pago");
      return;
    }

    const normalized =
      typeof message === "string" ? message.trim() || null : null;

    try {
      const settings = await crmService.updateCrmSettings(agent.id, {
        payment_success_message: normalized,
      });
      setData((current) => ({ ...current, settings }));
      toast.success(
        normalized
          ? "Mensaje de pago aprobado actualizado"
          : "Mensaje de pago aprobado restaurado al predeterminado",
      );
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudo guardar el mensaje de pago aprobado",
      );
      throw error;
    }
  };

  const updatePaymentApprovedLabels = async (labelIds: number[]) => {
    if (!agent) return;
    if (!isAdminRole(agent.role)) {
      toast.error(
        "Solo un administrador puede configurar las etiquetas de pago",
      );
      return;
    }

    const normalizedIds = Array.isArray(labelIds)
      ? labelIds
          .map((id) => Number(id))
          .filter((id) => Number.isFinite(id) && id > 0)
      : [];

    try {
      const settings = await crmService.updateCrmSettings(agent.id, {
        payment_approved_label_ids: normalizedIds,
      });
      setData((current) => ({ ...current, settings }));
      toast.success("Etiquetas de pago aprobado actualizadas");
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudieron guardar las etiquetas de pago aprobado",
      );
      throw error;
    }
  };

  const updateAiRecoveryMessages = async (
    messages: import("../_lib/ai-recovery-messages").AiRecoveryMessages,
  ) => {
    if (!agent) return;
    if (!isAdminRole(agent.role)) {
      toast.error("Solo un administrador puede cambiar los mensajes de recuperación");
      return;
    }

    try {
      const settings = await crmService.updateCrmSettings(agent.id, {
        ai_recovery_messages: messages,
      });
      setData((current) => ({ ...current, settings }));
      toast.success("Mensajes de recuperación de Nova actualizados");
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudieron guardar los mensajes de recuperación",
      );
      throw error;
    }
  };

  const updateAppearance = async (input: {
    ui_accent?: import("../_lib/crm-accents").CrmAccentId;
    ui_mode?: import("../_lib/crm-accents").CrmColorMode;
    office_ui_accent?: import("../_lib/crm-accents").CrmAccentId;
  }) => {
    if (!agent) return null;

    try {
      const result = await crmService.updateAppearance(agent.id, input);
      setData((current) => ({
        ...current,
        settings: {
          ...current.settings,
          ui_accent: result.office_ui_accent ?? current.settings.ui_accent,
        },
      }));
      return result;
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudo guardar la apariencia",
      );
      throw error;
    }
  };

  const resolveConversation = async () => {
    if (!selectedConversation || !agent) return;

    const resolvedConversationId = selectedConversation.id;

    setIsResolvingConversation(true);

    try {
      await crmService.archiveAndResolveConversation(
        resolvedConversationId,
        agent.id,
      );

      setData((current) => ({
        ...current,
        conversations: current.conversations.filter(
          (conversation) => conversation.id !== resolvedConversationId,
        ),
      }));

      if (selectedConversationId === resolvedConversationId) {
        setSelectedConversationId(null);
        setMessages([]);
      }

      toast.success("Conversación archivada y cerrada");
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudo archivar la conversación",
      );
    } finally {
      setIsResolvingConversation(false);
    }
  };

  const bulkResolveConversations = async (conversationIds: number[]) => {
    if (!conversationIds.length || !agent) {
      return { succeeded: 0, failed: 0 };
    }

    setIsBulkProcessing(true);
    try {
      const { resolvedIds, failedIds } =
        await crmService.archiveAndResolveConversations(
          conversationIds,
          agent.id,
        );

      if (resolvedIds.length > 0) {
        const resolvedSet = new Set(resolvedIds);
        setData((current) => ({
          ...current,
          conversations: current.conversations.filter(
            (conversation) => !resolvedSet.has(conversation.id),
          ),
        }));

        if (
          selectedConversationId !== null &&
          resolvedSet.has(selectedConversationId)
        ) {
          setSelectedConversationId(null);
          setMessages([]);
        }

        toast.success(
          `${resolvedIds.length} ${
            resolvedIds.length === 1
              ? "conversación archivada y cerrada"
              : "conversaciones archivadas y cerradas"
          }`,
        );
      }

      if (failedIds.length > 0) {
        toast.error(
          `No se pudieron archivar ${failedIds.length} conversaciones`,
        );
      }

      return { succeeded: resolvedIds.length, failed: failedIds.length };
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Error al archivar conversaciones en lote",
      );
      throw error;
    } finally {
      setIsBulkProcessing(false);
    }
  };

  const bulkReactivateBot = async (conversationIds: number[]) => {
    if (!conversationIds.length) return;

    setIsBulkProcessing(true);
    try {
      await crmService.bulkUpdateConversations(conversationIds, {
        human_mode: false,
      });

      const idSet = new Set(conversationIds);
      setData((current) => ({
        ...current,
        conversations: current.conversations.map((c) =>
          idSet.has(c.id) ? { ...c, human_mode: false } : c,
        ),
      }));

      toast.success(
        `Bot IA reactivado en ${conversationIds.length} ${
          conversationIds.length === 1 ? "conversación" : "conversaciones"
        }`,
      );
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudo reactivar el bot en lote",
      );
      throw error;
    } finally {
      setIsBulkProcessing(false);
    }
  };

  const bulkUpdateLabels = async (
    conversationIds: number[],
    action: "add" | "remove" | "replace",
    targetLabelIds: number[],
  ) => {
    if (!conversationIds.length) return;

    setIsBulkProcessing(true);
    try {
      const targetIdSet = new Set(targetLabelIds);
      const updates = conversationIds
        .map((convId) => {
          const conv = data.conversations.find((c) => c.id === convId);
          if (!conv) return null;

          let newLabels: number[];
          if (action === "add") {
            newLabels = Array.from(new Set([...conv.label_ids, ...targetLabelIds]));
          } else if (action === "remove") {
            newLabels = conv.label_ids.filter((id) => !targetIdSet.has(id));
          } else {
            newLabels = [...targetLabelIds];
          }

          return { id: conv.id, label_ids: newLabels };
        })
        .filter((item): item is { id: number; label_ids: number[] } => Boolean(item));

      await crmService.bulkUpdateConversationLabels(updates);

      const updatesMap = new Map(updates.map((u) => [u.id, u.label_ids]));
      setData((current) => ({
        ...current,
        conversations: current.conversations.map((c) => {
          const newLabels = updatesMap.get(c.id);
          return newLabels ? { ...c, label_ids: newLabels } : c;
        }),
      }));

      toast.success(
        `Etiquetas actualizadas en ${conversationIds.length} ${
          conversationIds.length === 1 ? "conversación" : "conversaciones"
        }`,
      );
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudieron actualizar las etiquetas en lote",
      );
      throw error;
    } finally {
      setIsBulkProcessing(false);
    }
  };

  const bulkAssignAgent = async (
    conversationIds: number[],
    newAgentId: number | null,
  ) => {
    if (!conversationIds.length) return;

    setIsBulkProcessing(true);
    try {
      const targetAgent = newAgentId
        ? data.agents.find((a) => Number(a.id) === Number(newAgentId))
        : null;

      const payload = {
        agent_id: newAgentId,
        agent_control: targetAgent ? targetAgent.name : null,
        human_mode: Boolean(newAgentId),
      };

      await crmService.bulkUpdateConversations(conversationIds, payload);

      const idSet = new Set(conversationIds);
      setData((current) => ({
        ...current,
        conversations: current.conversations.map((c) =>
          idSet.has(c.id) ? { ...c, ...payload } : c,
        ),
      }));

      toast.success(
        newAgentId
          ? `Conversaciones reasignadas a ${targetAgent?.name ?? "asesor"}`
          : "Conversaciones liberadas a sin asignar",
      );
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudo reasignar en lote",
      );
      throw error;
    } finally {
      setIsBulkProcessing(false);
    }
  };

  const updateLabels = async (labelIds: number[]) => {
    if (!selectedConversation) return;

    await crmService.updateConversation(selectedConversation.id, {
      label_ids: labelIds,
    });
    updateConversationLocal({ ...selectedConversation, label_ids: labelIds });
    toast.success("Etiquetas actualizadas");
  };

  const quickToggleLabel = async (labelId: number) => {
    if (!selectedConversation) return;

    const exists = selectedConversation.label_ids.includes(labelId);
    const labelIds = exists
      ? selectedConversation.label_ids.filter((id) => id !== labelId)
      : [...selectedConversation.label_ids, labelId];

    await updateLabels(labelIds);
  };

  const assignAgent = async (conversationId: number, agentId: number) => {
    const assignedAgent = data.agents.find(
      (item) => Number(item.id) === Number(agentId),
    );
    await crmService.updateConversation(conversationId, {
      agent_id: agentId,
      human_mode: true,
      agent_control: assignedAgent?.name ?? null,
    });
    await loadData();
    toast.success("Conversación asignada");
  };

  /** Patch inbox assignment in memory — no full CRM reload. */
  const applyConversationClaimLocally = (
    conversationId: number,
    agentId: number,
  ) => {
    const assignedAgent =
      data.agents.find((item) => Number(item.id) === Number(agentId)) || agent;
    const agentName = assignedAgent?.name ?? null;

    setData((current) => ({
      ...current,
      conversations: current.conversations.map((conversation) =>
        Number(conversation.id) === Number(conversationId)
          ? {
              ...conversation,
              agent_id: agentId,
              human_mode: true,
              agent_control: agentName,
            }
          : conversation,
      ),
    }));
  };

  /** Silent claim after payment review — local patch only (Realtime also syncs). */
  const claimConversationForAgent = async (
    conversationId: number,
    agentId: number,
  ) => {
    const assignedAgent =
      data.agents.find((item) => Number(item.id) === Number(agentId)) || agent;
    await crmService.updateConversation(conversationId, {
      agent_id: agentId,
      human_mode: true,
      agent_control: assignedAgent?.name ?? null,
    });
    applyConversationClaimLocally(conversationId, agentId);
  };

  const createClient = async (input: CreateClientInput) => {
    const saved = await crmService.createClient(input, data.clients.length);
    setData((current) => ({
      ...current,
      clients: [...current.clients, saved],
    }));
    toast.success(`${saved.name} agregado`);
  };

  const updateClient = async (clientId: number, input: UpdateClientInput) => {
    const saved = await crmService.updateClient(clientId, input);
    setData((current) => ({
      ...current,
      clients: current.clients.map((client) =>
        client.id === saved.id ? saved : client,
      ),
    }));
    toast.success(`${saved.name} actualizado`);
  };

  const deleteClient = async (client: Client) => {
    await crmService.deleteClient(client.id);
    setData((current) => ({
      ...current,
      clients: current.clients.filter((item) => item.id !== client.id),
      tickets: current.tickets.filter((ticket) => ticket.client_id !== client.id),
    }));
    toast.success(`${client.name} eliminado`);
  };

  const bulkDeleteClients = async (clients: Client[]) => {
    const succeededIds: number[] = [];
    let failed = 0;

    for (const client of clients) {
      try {
        await crmService.deleteClient(client.id);
        succeededIds.push(client.id);
      } catch {
        failed += 1;
      }
    }

    if (succeededIds.length) {
      const removed = new Set(succeededIds);
      setData((current) => ({
        ...current,
        clients: current.clients.filter((item) => !removed.has(item.id)),
        tickets: current.tickets.filter((ticket) => !removed.has(ticket.client_id)),
      }));
      toast.success(
        succeededIds.length === 1
          ? "1 cliente eliminado"
          : `${succeededIds.length} clientes eliminados`,
      );
    }

    if (failed) {
      toast.error(
        failed === 1
          ? "No se pudo eliminar 1 cliente porque tiene registros asociados"
          : `No se pudieron eliminar ${failed} clientes porque tienen registros asociados`,
      );
    }

    return { succeeded: succeededIds.length, failed, succeededIds };
  };

  const associateSaeToConversation = async (candidate: SaeLinkCandidate) => {
    if (!selectedConversation || !agent?.id) return;

    const wasRelink = clientBillingOrigin(selectedClient) !== "sin_ficha";

    const linked = await saeLinkService.linkToConversation({
      agentId: agent.id,
      conversationId: selectedConversation.id,
      clientId: selectedConversation.client_id ?? selectedClient?.id ?? null,
      phone:
        selectedClient?.whatsapp_id ??
        selectedConversation.customer_phone ??
        selectedClient?.phone ??
        null,
      candidate,
    });

    const saved = await crmService.getClientById(linked.clientId);
    if (!saved) {
      throw new Error("La vinculación SAE no devolvió el cliente del CRM");
    }

    setData((current) => {
      const clientExists = current.clients.some((client) => client.id === saved.id);
      return {
        ...current,
        clients: clientExists
          ? current.clients.map((client) =>
              client.id === saved.id ? saved : client,
            )
          : [...current.clients, saved],
        conversations: current.conversations.map((conversation) =>
          conversation.id === selectedConversation.id
            ? { ...conversation, client_id: saved.id }
            : conversation,
        ),
      };
    });

    toast.success(
      wasRelink
        ? `Vinculación SAE actualizada: ${saved.name}`
        : `${saved.name} asociado a la conversación (SAE)`,
    );
  };

  const unlinkSaeFromClient = async () => {
    if (!selectedClient?.id || !agent?.id) return;

    const saved = await saeLinkService.unlinkFromClient({
      agentId: agent.id,
      clientId: selectedClient.id,
    });

    setData((current) => ({
      ...current,
      clients: current.clients.map((client) =>
        client.id === saved.id ? saved : client,
      ),
    }));

    toast.success("Cliente desvinculado");
  };

  const createTicket = async (input: CreateTicketInput) => {
    const saved = await crmService.createTicket(input);
    setData((current) => ({
      ...current,
      tickets: [saved, ...current.tickets],
    }));
    toast.success(`${saved.id} creado`);
  };

  const createLabel = async (input: CreateLabelInput) => {
    const saved = await crmService.createLabel(input);
    setData((current) => ({ ...current, labels: [...current.labels, saved] }));
    toast.success(`"${saved.name}" creada`);
  };

  const deleteLabel = async (label: Label) => {
    await crmService.deleteLabel(label.id, data.conversations);
    await loadData();
    toast.warning(`"${label.name}" eliminada`);
  };

  const createQuickReply = async (input: CreateQuickReplyInput) => {
    if (!agent) throw new Error("Debes iniciar sesión para crear respuestas rápidas");
    if (!isAdminRole(agent.role)) {
      throw new Error("Solo un administrador puede crear respuestas rápidas");
    }

    const saved = await crmService.createQuickReply(input, agent.id);
    setData((current) => ({
      ...current,
      quickReplies: [...current.quickReplies, saved].sort((left, right) =>
        left.title.localeCompare(right.title, "es"),
      ),
    }));
    toast.success(`"${saved.title}" creada`);
  };

  const updateQuickReply = async (quickReplyId: number, input: UpdateQuickReplyInput) => {
    if (!agent) throw new Error("Debes iniciar sesión para actualizar respuestas rápidas");
    if (!isAdminRole(agent.role)) {
      throw new Error("Solo un administrador puede editar respuestas rápidas");
    }

    const saved = await crmService.updateQuickReply(quickReplyId, input);
    setData((current) => ({
      ...current,
      quickReplies: current.quickReplies
        .map((item) => (item.id === quickReplyId ? saved : item))
        .sort((left, right) => left.title.localeCompare(right.title, "es")),
    }));
    toast.success(`"${saved.title}" actualizada`);
  };

  const toggleQuickReplyStatus = async (quickReply: QuickReply) => {
    if (!agent) throw new Error("Debes iniciar sesión para actualizar respuestas rápidas");
    if (!isAdminRole(agent.role)) {
      throw new Error("Solo un administrador puede editar respuestas rápidas");
    }

    const saved = await crmService.toggleQuickReplyStatus(
      quickReply.id,
      !quickReply.is_active,
    );

    setData((current) => ({
      ...current,
      quickReplies: current.quickReplies.map((item) =>
        item.id === quickReply.id ? saved : item,
      ),
    }));

    toast.info(
      saved.is_active
        ? `Respuesta "${saved.title}" activada`
        : `Respuesta "${saved.title}" desactivada`,
    );
  };

  const deleteQuickReply = async (quickReply: QuickReply) => {
    if (!agent) throw new Error("Debes iniciar sesión para eliminar respuestas rápidas");
    if (!isAdminRole(agent.role)) {
      throw new Error("Solo un administrador puede eliminar respuestas rápidas");
    }

    await crmService.deleteQuickReply(quickReply.id);
    setData((current) => ({
      ...current,
      quickReplies: current.quickReplies.filter((item) => item.id !== quickReply.id),
    }));
    toast.warning(`"${quickReply.title}" eliminada`);
  };

  const upsertAgent = async (input: UpsertAgentInput) => {
    await crmService.upsertAgent(input, data.agents.length);
    await loadData();
    toast.success(input.id ? "Agente actualizado" : "Agente creado");
  };

  const toggleAgentStatus = async (targetAgent: Agent) => {
    const nextStatus =
      targetAgent.status === "inactive" ? "offline" : "inactive";
    await crmService.updateAgentStatus(targetAgent.id, nextStatus);
    await loadData();
    toast.info(
      nextStatus === "inactive" ? "Agente desactivado" : "Agente activado",
    );
  };

  const labelsById = useMemo(
    () => new Map<number, Label>(data.labels.map((label) => [label.id, label])),
    [data.labels],
  );

  const ticketsByClientId = useMemo(() => {
    const map = new Map<number, Ticket[]>();
    data.tickets.forEach((ticket) => {
      const list = map.get(ticket.client_id) || [];
      map.set(ticket.client_id, [...list, ticket]);
    });
    return map;
  }, [data.tickets]);

  return {
    ...data,
    messages,
    selectedConversation,
    selectedClient,
    selectedConversationId,
    filteredConversations,
    conversationFilterCounts,
    myAssignedConversations,
    filteredMyAssignedConversations,
    myActiveAssignedCount,
    myAssignedSearchTerm,
    myAssignedIncludeResolved,
    myAssignedSelectedLabelId,
    setMyAssignedSearchTerm,
    setMyAssignedIncludeResolved,
    setMyAssignedSelectedLabelId,
    clientsById,
    labelsById,
    ticketsByClientId,
    isLoading,
    isMessagesLoading,
    isSendingMessage,
    isResolvingConversation,
    isBulkProcessing,
    searchTerm,
    conversationFilter,
    selectedLabelId,
    setSearchTerm,
    setConversationFilter,
    setSelectedLabelId,
    loadData,
    selectConversation,
    sendMessage,
    sendVoiceNote,
    sendImageMessage,
    processPaymentReceipt,
    handleManualPaymentSuccess,
    resendMessage,
    addNote,
    takeControl,
    reactivateBot,
    bulkResolveConversations,
    bulkReactivateBot,
    bulkUpdateLabels,
    bulkAssignAgent,
    updateAiSystemPrompt,
    updatePaymentSuccessMessage,
    updatePaymentApprovedLabels,
    updateAiRecoveryMessages,
    updateOfficeHoursSettings,
    updateAppearance,
    resolveConversation,
    updateLabels,
    quickToggleLabel,
    assignAgent,
    claimConversationForAgent,
    applyConversationClaimLocally,
    createClient,
    updateClient,
    deleteClient,
    bulkDeleteClients,
    associateSaeToConversation,
    unlinkSaeFromClient,
    createTicket,
    createLabel,
    deleteLabel,
    createQuickReply,
    updateQuickReply,
    toggleQuickReplyStatus,
    deleteQuickReply,
    upsertAgent,
    toggleAgentStatus,
  };
};
