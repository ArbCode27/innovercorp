"use client";

import { Bot, CheckCircle2, Headphones, Ticket } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  getConversationActivityTimestamp,
  getUnreadCount,
  hasUnreadMessages,
} from "../../_lib/conversation-inbox-utils";
import type { Client, Conversation, Label } from "../../_lib/types";
import { formatCrmTime } from "../../_lib/formatters";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { CRM_INBOX_ITEM, CRM_SURFACES } from "../../_lib/crm-theme";
import { AvatarInitials } from "../shared/avatar-initials";
import { LabelChip } from "../shared/label-chip";
import { StatusBadge } from "../shared/status-badge";
import { UnreadCountBadge } from "../shared/unread-count-badge";
import { AgentControlBadge } from "./agent-control-badge";
import { ClientOriginBadge } from "../shared/client-origin-badge";
import { CLIENT_ORIGIN_LABEL, clientBillingOrigin } from "../../_lib/client-origin";

interface ConversationListItemProps {
  conversation: Conversation;
  client: Client | null;
  labels: Label[];
  isActive: boolean;
  hasOpenTicket?: boolean;
  onSelect: (id: number) => void;
  isSelectionMode?: boolean;
  isSelected?: boolean;
  onToggleSelect?: (id: number) => void;
}

export const ConversationListItem = ({
  conversation,
  client,
  labels,
  isActive,
  hasOpenTicket = false,
  onSelect,
  isSelectionMode = false,
  isSelected = false,
  onToggleSelect,
}: ConversationListItemProps) => {
  const displayName =
    client?.name || conversation.customer_phone || "Número desconocido";
  const isResolved = conversation.status === "resuelto";
  const isHuman = conversation.human_mode;
  const preview = conversation.preview || "Sin mensajes";
  const unreadCount = getUnreadCount(conversation);
  const hasUnread = hasUnreadMessages(conversation);
  const activityTimestamp = getConversationActivityTimestamp(conversation);
  const agentControlName = conversation.agent_control?.trim() || null;
  const showHumanBadge = isHuman && !agentControlName;
  const shouldShowStatusBadge = conversation.status !== "abierto";

  const handleClick = () => {
    if (isSelectionMode) {
      onToggleSelect?.(conversation.id);
      return;
    }
    onSelect(conversation.id);
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-pressed={isSelectionMode ? isSelected : undefined}
      aria-label={[
        isSelectionMode ? (isSelected ? "Seleccionado" : "No seleccionado") : null,
        displayName,
        client ? CLIENT_ORIGIN_LABEL[clientBillingOrigin(client)] : "Sin ficha",
        hasUnread ? `${unreadCount} mensajes sin leer` : null,
        hasOpenTicket ? "ticket activo" : null,
        agentControlName ? `asesor ${agentControlName}` : isHuman ? "modo humano" : "bot",
      ]
        .filter(Boolean)
        .join(", ")}
      className={cn(
        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
        "group w-full rounded-2xl p-3 text-left transition",
        isSelected
          ? "border border-primary/50 bg-primary/10 dark:bg-primary/15 ring-1 ring-primary/40 shadow-xs"
          : isActive
            ? CRM_INBOX_ITEM.active
            : hasUnread
              ? CRM_INBOX_ITEM.unread
              : cn(CRM_INBOX_ITEM.default, CRM_SURFACES.hover),
      )}>
      <div className="flex items-center gap-3">
        {isSelectionMode ? (
          <div
            className="flex shrink-0 items-center pr-0.5"
            onClick={(event) => {
              event.stopPropagation();
            }}>
            <Checkbox
              checked={isSelected}
              onCheckedChange={() => onToggleSelect?.(conversation.id)}
              aria-label={`Seleccionar conversación de ${displayName}`}
            />
          </div>
        ) : null}
        <AvatarInitials
          name={displayName}
          initials={client?.initials}
          color={client?.color || "#f5a524"}
          bg={client?.bg || "rgba(245,165,36,.15)"}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <p
                className={cn(
                  "truncate text-sm",
                  hasUnread || isActive
                    ? `font-semibold ${CRM_SURFACES.textPrimary}`
                    : `font-medium ${CRM_SURFACES.textPrimary}`,
                )}>
                {displayName}
              </p>
              <ClientOriginBadge client={client} className="text-[10px]" />
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <span
                className={cn(
                  "text-[11px]",
                  hasUnread
                    ? "font-semibold text-amber-700 dark:text-amber-300"
                    : CRM_SURFACES.textMuted,
                )}>
                {formatCrmTime(activityTimestamp || conversation.updated_at)}
              </span>
              <UnreadCountBadge count={unreadCount} />
            </div>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {showHumanBadge ? (
              <Badge variant="destructive" className="gap-1 text-[10px]">
                <Headphones className="size-3" aria-hidden="true" />
                Humano
              </Badge>
            ) : !isHuman ? (
              <Badge variant="secondary" className="gap-1 text-[10px]">
                <Bot className="size-3" aria-hidden="true" />
                Bot
              </Badge>
            ) : null}
            {isResolved ? (
              <Badge variant="success" className="gap-1 text-[10px]">
                <CheckCircle2 className="size-3" aria-hidden="true" />
                Resuelto
              </Badge>
            ) : shouldShowStatusBadge ? (
              <StatusBadge status={conversation.status} />
            ) : null}
            {hasOpenTicket ? (
              <Badge variant="outline" className="gap-1 text-[10px]">
                <Ticket className="size-3" aria-hidden="true" />
                Ticket
              </Badge>
            ) : null}
            {agentControlName ? <AgentControlBadge name={agentControlName} /> : null}
          </div>
          <p
            className={cn(
              "mt-2 line-clamp-2 text-xs leading-5",
              hasUnread
                ? "font-medium text-slate-700 dark:text-slate-200"
                : `${CRM_SURFACES.textMuted} group-hover:text-slate-600 dark:group-hover:text-slate-300`,
            )}>
            {preview}
          </p>
        </div>
      </div>

      {labels.length ? (
        <div className="mt-2 flex flex-wrap gap-1 pl-12">
          {labels.map((label) => (
            <LabelChip key={label.id} label={label} />
          ))}
        </div>
      ) : null}
    </button>
  );
};
