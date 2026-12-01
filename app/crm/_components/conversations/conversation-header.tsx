"use client";

import {
  ArrowLeft,
  Check,
  FileText,
  RotateCcw,
  UserCheck,
  UserPlus,
  Wrench,
} from "lucide-react";
import type { Agent, Client, Conversation } from "../../_lib/types";
import { canAssignConversation } from "../../_lib/conversation-permissions";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import { AvatarInitials } from "../shared/avatar-initials";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "../shared/status-badge";
import { CrmThemeToggle } from "../shell/crm-theme-toggle";
import { AgentControlBadge } from "./agent-control-badge";
import { ClientOriginBadge } from "../shared/client-origin-badge";
import { ConversationActionsDrawer } from "./conversation-actions-drawer";

interface ConversationHeaderProps {
  conversation: Conversation;
  client: Client | null;
  currentAgent: Agent;
  onBackToList?: () => void;
  onOpenDetails?: () => void;
  onTakeControl: () => void;
  onReactivateBot: () => void;
  onResolve: () => void;
  isResolving?: boolean;
  onOpenNote: () => void;
  onOpenAssign: () => void;
  onOpenCreateCaso?: () => void;
}

export const ConversationHeader = ({
  conversation,
  client,
  currentAgent,
  onBackToList,
  onOpenDetails,
  onTakeControl,
  onReactivateBot,
  onResolve,
  onOpenNote,
  onOpenAssign,
  onOpenCreateCaso,
  isResolving = false,
}: ConversationHeaderProps) => {
  const displayName =
    client?.name ||
    conversation.customer_phone ||
    "Número desconocido";
  const phone =
    client?.whatsapp_id ||
    client?.phone ||
    conversation.customer_phone ||
    "Sin identificar";
  const canAssignAgent = canAssignConversation(currentAgent);
  const assignLabel = conversation.human_mode
    ? "Transferir conversación"
    : "Asignar agente";
  const agentControlName = conversation.agent_control?.trim() || null;
  const shouldShowStatusBadge = conversation.status !== "abierto";

  return (
    <div
      className={`shrink-0 border-b ${CRM_SURFACES.border} ${CRM_SURFACES.elevatedTranslucent}`}>
      <div className="flex flex-col gap-3 p-4 xl:flex-row xl:items-start">
        <div className="flex min-w-0 flex-1 gap-3">
          {onBackToList ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="md:hidden"
              onClick={onBackToList}
              aria-label="Volver a conversaciones">
              <ArrowLeft className="size-4" aria-hidden="true" />
            </Button>
          ) : null}
          {onOpenDetails ? (
            <button
              type="button"
              className="rounded-full md:hidden"
              onClick={onOpenDetails}
              aria-label="Ver ficha del cliente">
              <AvatarInitials
                name={displayName}
                initials={client?.initials}
                color={client?.color || "#f5a524"}
                bg={client?.bg || "rgba(245,165,36,.15)"}
                size="lg"
              />
            </button>
          ) : null}
          <div className={onOpenDetails ? "hidden md:block" : ""}>
            <AvatarInitials
              name={displayName}
              initials={client?.initials}
              color={client?.color || "#f5a524"}
              bg={client?.bg || "rgba(245,165,36,.15)"}
              size="lg"
            />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <h2 className={`truncate text-base font-semibold ${CRM_SURFACES.textPrimary}`}>
                {displayName}
              </h2>
              <ClientOriginBadge client={client} />
            </div>
            <div className={`mt-1 text-xs ${CRM_SURFACES.textMuted}`}>
              <span>{phone}</span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              {shouldShowStatusBadge ? (
                <StatusBadge status={conversation.status} />
              ) : null}
              {agentControlName ? (
                <AgentControlBadge name={agentControlName} className="text-[11px]" />
              ) : (
                <StatusBadge status={conversation.human_mode ? "human" : "bot"} />
              )}
            </div>
          </div>
          <ConversationActionsDrawer
            isHumanMode={conversation.human_mode}
            isResolving={isResolving}
            canAssignAgent={canAssignAgent}
            assignLabel={assignLabel}
            onTakeControl={onTakeControl}
            onReactivateBot={onReactivateBot}
            onResolve={onResolve}
            onOpenNote={onOpenNote}
            onOpenAssign={onOpenAssign}
            onOpenCreateCaso={onOpenCreateCaso}
          />
          <CrmThemeToggle className="size-8 md:hidden" />
        </div>
        <div
          className="hidden shrink-0 flex-wrap items-center justify-end gap-2 md:flex"
          role="toolbar"
          aria-label="Acciones de conversación">
          {conversation.human_mode ? (
            <Button type="button" variant="outline" size="sm" onClick={onReactivateBot}>
              <RotateCcw className="size-3" aria-hidden="true" />
              Reactivar bot
            </Button>
          ) : (
            <Button type="button" variant="destructive" size="sm" onClick={onTakeControl}>
              <UserCheck className="size-3" aria-hidden="true" />
              Tomar control
            </Button>
          )}
          <Button
            type="button"
            variant="success"
            size="sm"
            disabled={isResolving}
            onClick={onResolve}>
            <Check className="size-3" aria-hidden="true" />
            {isResolving ? "Archivando..." : "Resolver"}
          </Button>
          <Button type="button" variant="secondary" size="sm" onClick={onOpenNote}>
            <FileText className="size-3" aria-hidden="true" />
            Agregar nota
          </Button>
          {canAssignAgent ? (
            <Button type="button" variant="secondary" size="sm" onClick={onOpenAssign}>
              <UserPlus className="size-3" aria-hidden="true" />
              {assignLabel}
            </Button>
          ) : null}
          {onOpenCreateCaso ? (
            <Button type="button" variant="secondary" size="sm" onClick={onOpenCreateCaso}>
              <Wrench className="size-3" aria-hidden="true" />
              Ticket
            </Button>
          ) : null}
        </div>
      </div>
      {conversation.human_mode ? (
        <div className="border-t border-red-300 bg-red-50 px-4 py-2 text-xs text-red-800 dark:border-red-500/30 dark:bg-red-950/50 dark:text-red-100">
          Modo agente activo: la IA está pausada mientras el equipo responde.
        </div>
      ) : null}
    </div>
  );
};
