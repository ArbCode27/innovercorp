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

export type ReconcileProgressStatus = "pending" | "running" | "ok" | "already" | "error";

export type ReconcileProgressItem = {
  id: string;
  clientName: string;
  reference: string;
  bank: string;
  status: ReconcileProgressStatus;
  message: string | null;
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
  already: "Ya en SAE",
  error: "Error",
};

const isDoneStatus = (status: ReconcileProgressStatus) =>
  status === "ok" || status === "already" || status === "error";

export const ReconcileProgressDialog = ({
  open,
  isRunning,
  items,
  onOpenChange,
}: ReconcileProgressDialogProps) => {
  const completed = items.filter((item) => isDoneStatus(item.status)).length;
  const reconciled = items.filter((item) => item.status === "ok").length;
  const already = items.filter((item) => item.status === "already").length;
  const failed = items.filter((item) => item.status === "error").length;
  const current = items.find((item) => item.status === "running");
  const percent = items.length ? Math.round((completed / items.length) * 100) : 0;

  const handleOpenChange = (next: boolean) => {
    if (isRunning) return;
    onOpenChange(next);
  };

  const summary = isRunning
    ? "SAE está recibiendo los pagos uno por uno. Esta ventana se queda abierta hasta terminar."
    : `Terminó la conciliación: ${reconciled} conciliados, ${already} ya en SAE y ${failed} con error.`;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="sm:max-w-lg"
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

        <div className="space-y-3">
          <progress
            className="h-2 w-full overflow-hidden rounded-full accent-emerald-600"
            value={percent}
            max={100}
            aria-label="Progreso de la conciliación"
          />
          <p className={`text-sm ${CRM_SURFACES.textPrimary}`}>
            {completed} / {items.length}
            <span className={`ml-2 text-xs ${CRM_SURFACES.textMuted}`}>
              {reconciled} conciliados · {already} ya en SAE · {failed} errores ·{" "}
              {items.length - completed} pendientes
            </span>
          </p>
          {current ? (
            <p className={`text-sm ${CRM_SURFACES.textSecondary}`} aria-live="polite">
              {current.clientName} · {current.reference}
              {current.bank ? ` · ${current.bank}` : ""}
            </p>
          ) : null}

          <ScrollArea className="h-56 rounded-lg border">
            <ul className="divide-y">
              {items.map((item) => (
                <li key={item.id} className="flex items-start justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <p className={`truncate text-sm ${CRM_SURFACES.textPrimary}`}>
                      {item.clientName}
                    </p>
                    <p className={`truncate text-xs ${CRM_SURFACES.textMuted}`}>
                      {item.reference}
                      {item.message ? ` · ${item.message}` : ""}
                    </p>
                  </div>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 text-xs ${
                      item.status === "error"
                        ? "text-red-600 dark:text-red-400"
                        : item.status === "ok" || item.status === "already"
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
