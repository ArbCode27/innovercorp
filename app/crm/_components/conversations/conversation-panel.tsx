"use client";

import { FormEvent, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import { getManualPaymentBlockReason } from "../../_lib/client-profile-utils";
import { clientBillingOrigin } from "../../_lib/client-origin";
import type { CrmWisproCaso } from "@/lib/crm-wispro-casos";
import type { Agent, Client, Conversation, Label, Message, QuickReply, WisproCustomer } from "../../_lib/types";
import type { SaeLinkCandidate } from "../../_lib/sae-link-service";
import { AssignAgentDialog } from "../agents/assign-agent-dialog";
import { UnknownClientBanner } from "../wispro/unknown-client-banner";
import { CrearCasoWisproDialog } from "../wispro/crear-caso-wispro-dialog";
import { ResolveConversationDialog } from "./resolve-conversation-dialog";
import { ConversationDetails } from "./conversation-details";
import { ConversationHeader } from "./conversation-header";
import { ConversationMessages } from "./conversation-messages";
import { ConversationWelcomePanel } from "./conversation-welcome-panel";
import { MessageComposer } from "./message-composer";
import { ManualPaymentDialog } from "./manual-payment-dialog";
import { SaeLinkDialog } from "./sae-link-dialog";

interface ConversationPanelProps {
  conversation: Conversation | null;
  client: Client | null;
  wisproSnapshot?: WisproCustomer | null;
  allLabels: Label[];
  quickReplies: QuickReply[];
  messages: Message[];
  agents: Agent[];
  conversations: Conversation[];
  currentAgent: Agent;
  openCasos: CrmWisproCaso[];
  isMessagesLoading: boolean;
  isSendingMessage: boolean;
  isResolvingConversation?: boolean;
  onBackToList?: () => void;
  onSendMessage: (content: string) => Promise<void>;
  onSendVoiceNote: (
    audioBlob: Blob,
    meta: { durationMs: number; mimeType: string },
  ) => Promise<void>;
  onSendImage: (imageFile: File, caption?: string) => Promise<void>;
  onProcessPaymentReceipt: (messageId: number) => Promise<void>;
  onManualPaymentSuccess?: (info: {
    messageId: number;
    paymentId: string;
    amountUsd: number;
    amountBs?: number;
    bank: string;
    transactionCode: string;
    approvedInCrm: boolean;
  }) => void;
  onResendMessage: (messageId: number) => Promise<void>;
  onAddNote: (content: string) => Promise<void>;
  onTakeControl: () => Promise<void>;
  onReactivateBot: () => Promise<void>;
  onResolve: () => Promise<void>;
  onUpdateLabels: (labelIds: number[]) => Promise<void>;
  onQuickToggleLabel: (labelId: number) => Promise<void>;
  onAssignAgent: (conversationId: number, agentId: number) => Promise<void>;
  onAssociateSae: (candidate: SaeLinkCandidate) => Promise<void>;
  onUnlinkSae: () => Promise<void>;
  onCasoCreated?: () => void;
}

export const ConversationPanel = ({
  conversation,
  client,
  wisproSnapshot,
  allLabels,
  quickReplies,
  messages,
  agents,
  conversations,
  currentAgent,
  openCasos,
  isMessagesLoading,
  isSendingMessage,
  isResolvingConversation = false,
  onBackToList,
  onSendMessage,
  onSendVoiceNote,
  onSendImage,
  onProcessPaymentReceipt,
  onManualPaymentSuccess,
  onResendMessage,
  onAddNote,
  onTakeControl,
  onReactivateBot,
  onResolve,
  onUpdateLabels: _onUpdateLabels,
  onQuickToggleLabel,
  onAssignAgent,
  onAssociateSae,
  onUnlinkSae,
  onCasoCreated,
}: ConversationPanelProps) => {
  const [isNoteDialogOpen, setIsNoteDialogOpen] = useState(false);
  const [isAssignDialogOpen, setIsAssignDialogOpen] = useState(false);
  const [isSaeDialogOpen, setIsSaeDialogOpen] = useState(false);
  const [isUnlinkDialogOpen, setIsUnlinkDialogOpen] = useState(false);
  const [isUnlinkingSae, setIsUnlinkingSae] = useState(false);
  const [isResolveDialogOpen, setIsResolveDialogOpen] = useState(false);
  const [isDetailsSheetOpen, setIsDetailsSheetOpen] = useState(false);
  const [isCasoDialogOpen, setIsCasoDialogOpen] = useState(false);
  const [paymentDialogMessage, setPaymentDialogMessage] = useState<Message | null>(null);
  const [note, setNote] = useState("");

  const clientDisplayName = client?.name || "Número desconocido";
  const isSaeLinked = clientBillingOrigin(client) !== "sin_ficha";
  const saeDialogMode = isSaeLinked ? "relink" : "link";
  const manualPaymentBlockReason = getManualPaymentBlockReason(client);

  if (!conversation) {
    return (
      <ConversationWelcomePanel
        conversations={conversations}
        labels={allLabels}
        currentAgent={currentAgent}
      />
    );
  }

  const handleSendMessage = async (content: string) => {
    try {
      await onSendMessage(content);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo enviar el mensaje");
      throw error;
    }
  };

  const handleSubmitNote = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const content = note.trim();
    if (!content) return;

    await onAddNote(content);
    setNote("");
    setIsNoteDialogOpen(false);
  };

  const handleAssignAgent = async (agentId: number) => {
    await onAssignAgent(conversation.id, agentId);
  };

  const handleAssociateSae = async (candidate: SaeLinkCandidate) => {
    await onAssociateSae(candidate);
  };

  const handleConfirmUnlinkSae = async () => {
    setIsUnlinkingSae(true);
    try {
      await onUnlinkSae();
      setIsUnlinkDialogOpen(false);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudo desvincular el cliente",
      );
    } finally {
      setIsUnlinkingSae(false);
    }
  };

  const handleSendVoiceNote = async (
    audioBlob: Blob,
    meta: { durationMs: number; mimeType: string },
  ) => {
    try {
      await onSendVoiceNote(audioBlob, meta);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudo enviar la nota de voz",
      );
      throw error;
    }
  };

  const handleSendImage = async (imageFile: File, caption?: string) => {
    try {
      await onSendImage(imageFile, caption);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudo enviar la imagen",
      );
      throw error;
    }
  };

  const showUnknownBanner = clientBillingOrigin(client) === "sin_ficha";

  return (
    <section className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col">
        <ConversationHeader
          conversation={conversation}
          client={client}
          currentAgent={currentAgent}
          onOpenDetails={() => setIsDetailsSheetOpen(true)}
          onBackToList={onBackToList}
          onTakeControl={onTakeControl}
          onReactivateBot={onReactivateBot}
          onResolve={() => setIsResolveDialogOpen(true)}
          isResolving={isResolvingConversation}
          onOpenNote={() => setIsNoteDialogOpen(true)}
          onOpenAssign={() => setIsAssignDialogOpen(true)}
          onOpenCreateCaso={() => setIsCasoDialogOpen(true)}
        />
        {showUnknownBanner ? (
          <UnknownClientBanner />
        ) : null}
        <ConversationMessages
          messages={messages}
          isLoading={isMessagesLoading}
          onProcessPaymentReceipt={onProcessPaymentReceipt}
          onOpenPaymentDialog={(msg) => setPaymentDialogMessage(msg)}
          onResendMessage={onResendMessage}
          canRegisterManualPayment={!manualPaymentBlockReason}
          manualPaymentBlockReason={manualPaymentBlockReason}
        />
        <MessageComposer
          disabled={isSendingMessage}
          readOnly={!conversation.human_mode}
          placeholder={
            conversation.human_mode
              ? "Responde como agente..."
              : "Toma control de la conversación para responder..."
          }
          onSend={handleSendMessage}
          onSendVoiceNote={handleSendVoiceNote}
          onSendImage={handleSendImage}
          quickReplies={quickReplies}
        />
      </div>
      <Sheet open={isDetailsSheetOpen} onOpenChange={setIsDetailsSheetOpen}>
        <SheetContent className={`inset-y-2 right-2 h-auto w-[min(88vw,24rem)] rounded-3xl border-0 p-0 sm:max-w-sm ${CRM_SURFACES.elevatedTranslucent} ${CRM_SURFACES.textPrimary}`}>
          <SheetHeader className={`border-b p-4 text-left ${CRM_SURFACES.border}`}>
            <SheetTitle className={CRM_SURFACES.textPrimary}>Ficha de conversación</SheetTitle>
            <SheetDescription className={CRM_SURFACES.textMuted}>
              Cliente, etiquetas, tickets y agentes disponibles.
            </SheetDescription>
          </SheetHeader>
          <ConversationDetails
            conversation={conversation}
            client={client}
            wisproSnapshot={wisproSnapshot}
            labels={allLabels}
            openCasos={openCasos}
            agents={agents}
            className="block h-full w-full border-l-0 bg-transparent lg:hidden"
            onToggleLabel={onQuickToggleLabel}
            onOpenSaeLink={() => setIsSaeDialogOpen(true)}
            onUnlinkSae={() => setIsUnlinkDialogOpen(true)}
            isUnlinkingSae={isUnlinkingSae}
            onOpenCreateCaso={() => setIsCasoDialogOpen(true)}
          />
        </SheetContent>
      </Sheet>
      <ConversationDetails
        conversation={conversation}
        client={client}
        wisproSnapshot={wisproSnapshot}
        labels={allLabels}
        openCasos={openCasos}
        agents={agents}
        onToggleLabel={onQuickToggleLabel}
        onOpenSaeLink={() => setIsSaeDialogOpen(true)}
        onUnlinkSae={() => setIsUnlinkDialogOpen(true)}
        isUnlinkingSae={isUnlinkingSae}
        onOpenCreateCaso={() => setIsCasoDialogOpen(true)}
      />

      <SaeLinkDialog
        open={isSaeDialogOpen}
        onOpenChange={setIsSaeDialogOpen}
        agentId={currentAgent.id}
        onAssociate={handleAssociateSae}
        mode={saeDialogMode}
        currentLink={
          client
            ? {
                name: client.name,
                cedula:
                  client.cedula ||
                  wisproSnapshot?.national_identification_number ||
                  null,
              }
            : null
        }
      />

      <CrearCasoWisproDialog
        open={isCasoDialogOpen}
        onOpenChange={setIsCasoDialogOpen}
        conversationId={conversation?.id}
        crmClientId={client?.id}
        wisproClientId={client?.wispro_id}
        clientName={client?.name}
        clientPhone={
          client?.whatsapp_id || client?.phone || conversation?.customer_phone
        }
        messages={messages}
        onCreated={onCasoCreated}
      />

      <AlertDialog
        open={isUnlinkDialogOpen}
        onOpenChange={(open) => {
          if (!isUnlinkingSae) setIsUnlinkDialogOpen(open);
        }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className={CRM_SURFACES.textPrimary}>
              ¿Desvincular cliente?
            </AlertDialogTitle>
            <AlertDialogDescription className={CRM_SURFACES.textMuted}>
              Se quitará la ficha SAE de{" "}
              <span className={`font-medium ${CRM_SURFACES.textPrimary}`}>
                {clientDisplayName}
              </span>
              . El chat de WhatsApp se mantiene y podrás vincular otra cédula
              después.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isUnlinkingSae}>
              Cancelar
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={isUnlinkingSae}
              onClick={(event) => {
                event.preventDefault();
                void handleConfirmUnlinkSae();
              }}
              className="bg-rose-600 text-white hover:bg-rose-700 dark:bg-rose-600 dark:hover:bg-rose-500">
              {isUnlinkingSae ? "Desvinculando..." : "Desvincular"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AssignAgentDialog
        open={isAssignDialogOpen}
        agents={agents}
        conversations={conversations}
        onOpenChange={setIsAssignDialogOpen}
        onAssign={handleAssignAgent}
      />

      <ResolveConversationDialog
        open={isResolveDialogOpen}
        onOpenChange={setIsResolveDialogOpen}
        clientName={clientDisplayName}
        isSubmitting={isResolvingConversation}
        onConfirm={onResolve}
      />

      <Dialog open={isNoteDialogOpen} onOpenChange={setIsNoteDialogOpen}>
        <DialogContent>
          <form onSubmit={handleSubmitNote}>
            <DialogHeader>
              <DialogTitle>Nota interna</DialogTitle>
            </DialogHeader>
            <Textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Solo visible para agentes"
              className="mt-4 min-h-28"
            />
            <DialogFooter className="mt-4">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setIsNoteDialogOpen(false)}>
                Cancelar
              </Button>
              <Button type="submit">Agregar nota</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ManualPaymentDialog
        open={Boolean(paymentDialogMessage)}
        onOpenChange={(open) => {
          if (!open) setPaymentDialogMessage(null);
        }}
        message={paymentDialogMessage}
        conversationId={conversation.id}
        client={client}
        currentAgent={currentAgent}
        onPaymentSuccess={(info) => {
          onManualPaymentSuccess?.(info);
          setPaymentDialogMessage(null);
        }}
      />
    </section>
  );
};
