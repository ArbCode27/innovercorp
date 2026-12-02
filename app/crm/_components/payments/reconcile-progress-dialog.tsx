"use client";

import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { CRM_SURFACES } from "../../_lib/crm-theme";

export type ReconcileProgressStatus = "pending" | "running" | "ok" | "error";

export type ReconcileProgressItem = {
  id: string;
  clientName: string;
  reference: string;
  bank: string;
  status: ReconcileProgressStatus;
  message: string | null;
  detail: string | null;
};

interface ReconcileProgressDialogProps {
  open: boolean;
  isRunning: boolean;
  items: ReconcileProgressItem[];
  onOpenChange: (open: boolean) => void;
}

const statusLabel: Record<ReconcileProgressStatus, string> = {
  pending: "En espera",
  running: "Conciliando",
  ok: "Conciliado",
  error: "Error",
};

const isDoneStatus = (status: ReconcileProgressStatus) =>
  status === "ok" || status === "error";

export const ReconcileProgressDialog = ({
  open,
  isRunning,
  items,
  onOpenChange,
}: ReconcileProgressDialogProps) => {
  const completed = items.filter((item) => isDoneStatus(item.status)).length;
  const reconciled = items.filter((item) => item.status === "ok").length;
  const failed = items.filter((item) => item.status === "error").length;
  const current = items.find((item) => item.status === "running");
  const percent = items.length ? Math.round((completed / items.length) * 100) : 0;

  const handleOpenChange = (next: boolean) => {
    if (isRunning) return;
    onOpenChange(next);
  };

  const summary = isRunning
    ? "SAE está recibiendo los pagos uno por uno. Esta ventana se queda abierta hasta terminar."
    : `Terminó la conciliación: ${reconciled} conciliados y ${failed} con error.`;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="flex max-h-[90vh] flex-col gap-4 sm:max-w-3xl"
        showCloseButton={!isRunning}
        onEscapeKeyDown={(event) => {
          if (isRunning) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (isRunning) event.preventDefault();
        }}>
        <DialogHeader>
          <DialogTitle>Conciliando pagos</DialogTitle>
          <DialogDescription>{summary}</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3">
          <progress
            className="h-2 w-full overflow-hidden rounded-full accent-emerald-600"
            value={percent}
            max={100}
            aria-label="Progreso de la conciliación"
          />
          <p className={`text-sm ${CRM_SURFACES.textPrimary}`}>
            {completed} / {items.length}
            <span className={`ml-2 text-xs ${CRM_SURFACES.textMuted}`}>
              {reconciled} conciliados · {failed} errores · {items.length - completed}{" "}
              pendientes
            </span>
          </p>
          {current ? (
            <p className={`text-sm ${CRM_SURFACES.textSecondary}`} aria-live="polite">
              {current.clientName} · {current.reference}
              {current.bank ? ` · ${current.bank}` : ""}
            </p>
          ) : null}

          <ScrollArea className="h-[min(28rem,50vh)] rounded-lg border">
            <ul className="divide-y">
              {items.map((item) => (
                <li key={item.id} className="flex items-start justify-between gap-3 px-3 py-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className={`text-sm ${CRM_SURFACES.textPrimary}`}>
                      {item.clientName}
                    </p>
                    <p className={`text-xs ${CRM_SURFACES.textMuted}`}>
                      {item.reference}
                      {item.bank ? ` · ${item.bank}` : ""}
                    </p>
                    {item.message ? (
                      <p
                        className={`whitespace-pre-wrap break-words text-xs ${
                          item.status === "error"
                            ? "text-red-700 dark:text-red-300"
                            : CRM_SURFACES.textSecondary
                        }`}>
                        {item.message}
                      </p>
                    ) : null}
                    {item.detail && item.detail !== item.message ? (
                      <pre
                        className={`max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-black/5 p-2 text-[11px] leading-relaxed dark:bg-white/5 ${
                          item.status === "error"
                            ? "border-red-200 text-red-800 dark:border-red-900/60 dark:text-red-200"
                            : `border-transparent ${CRM_SURFACES.textMuted}`
                        }`}>
                        {item.detail}
                      </pre>
                    ) : null}
                  </div>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 text-xs ${
                      item.status === "error"
                        ? "text-red-600 dark:text-red-400"
                        : item.status === "ok"
                          ? "text-emerald-700 dark:text-emerald-300"
                          : CRM_SURFACES.textMuted
                    }`}>
                    {item.status === "running" ? (
                      <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                    ) : null}
                    {statusLabel[item.status]}
                  </span>
                </li>
              ))}
            </ul>
          </ScrollArea>
        </div>

        <DialogFooter>
          <Button type="button" disabled={isRunning} onClick={() => onOpenChange(false)}>
            {isRunning ? "Conciliando…" : "Cerrar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
