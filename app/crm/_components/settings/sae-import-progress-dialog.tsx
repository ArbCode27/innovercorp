"use client";

import { useEffect, useRef } from "react";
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
import { SAE_IMPORT_FRANCHISE } from "@/lib/sae/contract";
import { CRM_SURFACES } from "../../_lib/crm-theme";

export type SaeImportCounts = {
  created: number;
  updated: number;
  skipped: number;
  conflicts: number;
  linkedByPhone: number;
  cedulaOnly: number;
  scanned: number;
};

export type SaeImportLog = {
  status: "ok" | "error" | "skipped";
  message: string;
};

export type SaeImportProgress = {
  phase: "list" | "phones";
  page: number;
  total: number | null;
  counts: SaeImportCounts;
  errors: string[];
  logs: SaeImportLog[];
  done: boolean;
  error: string | null;
  notice: string | null;
};

export const emptySaeImportCounts = (): SaeImportCounts => ({
  created: 0,
  updated: 0,
  skipped: 0,
  conflicts: 0,
  linkedByPhone: 0,
  cedulaOnly: 0,
  scanned: 0,
});

export const emptySaeImportProgress = (): SaeImportProgress => ({
  phase: "list",
  page: 0,
  total: null,
  counts: emptySaeImportCounts(),
  errors: [],
  logs: [],
  done: false,
  error: null,
  notice: null,
});

interface SaeImportProgressDialogProps {
  open: boolean;
  isRunning: boolean;
  progress: SaeImportProgress;
  onOpenChange: (open: boolean) => void;
}

const formatCount = (value: number) => new Intl.NumberFormat("es-VE").format(value);

export const SaeImportProgressDialog = ({
  open,
  isRunning,
  progress,
  onOpenChange,
}: SaeImportProgressDialogProps) => {
  const { counts } = progress;
  const logRef = useRef<HTMLUListElement | null>(null);

  useEffect(() => {
    const list = logRef.current;
    if (!list) return;
    list.scrollTop = list.scrollHeight;
  }, [progress.logs]);
  const percent = progress.done
    ? 100
    : progress.phase === "list" && progress.total
      ? Math.min(100, Math.round((counts.scanned / progress.total) * 100))
      : null;
  const summary = progress.error
    ? progress.phase === "phones"
      ? "El padrón de CUA ya quedó guardado. Se detuvo al completar teléfonos."
      : "La importación se detuvo antes de terminar el padrón."
    : progress.done
      ? `Quedó importada la franquicia ${SAE_IMPORT_FRANCHISE}.`
      : progress.phase === "phones"
        ? "El padrón de CUA ya se recorrió. Ahora se completan los teléfonos que el listado no trajo."
        : `Se están leyendo todas las páginas de abonados de la franquicia ${SAE_IMPORT_FRANCHISE}.`;
  const headline = progress.done
    ? "Importación lista"
    : progress.phase === "phones"
      ? `Completando teléfonos · lote ${progress.page}`
      : progress.total
        ? `${formatCount(counts.scanned)} de ${formatCount(progress.total)} contratos`
        : `Página ${progress.page} · ${formatCount(counts.scanned)} contratos leídos`;
  const stats = [
    ["Nuevos", counts.created],
    ["Actualizados", counts.updated],
    ["Por teléfono", counts.linkedByPhone],
    ["Solo cédula", counts.cedulaOnly],
    ["Omitidos", counts.skipped],
    ["Conflictos", counts.conflicts],
  ] as const;

  const handleOpenChange = (next: boolean) => {
    if (isRunning) return;
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="max-h-[85vh] overflow-y-auto sm:max-w-lg"
        showCloseButton={!isRunning}
        onEscapeKeyDown={(event) => {
          if (isRunning) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (isRunning) event.preventDefault();
        }}>
        <DialogHeader>
          <DialogTitle>Importando clientes de {SAE_IMPORT_FRANCHISE}</DialogTitle>
          <DialogDescription>{summary}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {percent == null ? (
            <progress
              className="h-2 w-full overflow-hidden rounded-full accent-emerald-600"
              max={100}
              aria-label="Progreso de la importación de clientes SAE"
            />
          ) : (
            <progress
              className="h-2 w-full overflow-hidden rounded-full accent-emerald-600"
              value={percent}
              max={100}
              aria-label="Progreso de la importación de clientes SAE"
              aria-valuenow={percent}
              aria-valuemin={0}
              aria-valuemax={100}
            />
          )}
          <p className={`text-sm ${CRM_SURFACES.textPrimary}`} aria-live="polite">
            {isRunning ? (
              <Loader2 className="mr-2 inline size-4 animate-spin" aria-hidden="true" />
            ) : null}
            {headline}
          </p>
          {progress.notice ? (
            <p className={`text-sm ${CRM_SURFACES.textMuted}`}>{progress.notice}</p>
          ) : null}
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {stats.map(([label, value]) => (
              <div key={label} className="rounded-lg border border-border/70 px-3 py-2">
                <dt className={`text-xs ${CRM_SURFACES.textMuted}`}>{label}</dt>
                <dd className={`text-sm font-medium ${CRM_SURFACES.textPrimary}`}>
                  {formatCount(value)}
                </dd>
              </div>
            ))}
          </dl>
          {progress.error ? (
            <p className="text-sm text-red-700 dark:text-red-300" role="alert">
              {progress.error}
            </p>
          ) : null}
          <ul
            ref={logRef}
            className={`max-h-56 space-y-1 overflow-y-auto rounded-lg border px-3 py-2 text-xs ${CRM_SURFACES.border}`}
            aria-label="Registro de clientes"
            aria-live="polite">
            {progress.logs.length ? (
              progress.logs.map((entry, index) => (
                <li
                  key={`${index}-${entry.message}`}
                  className={
                    entry.status === "error"
                      ? "text-red-700 dark:text-red-300"
                      : entry.status === "ok"
                        ? "text-emerald-700 dark:text-emerald-300"
                        : CRM_SURFACES.textMuted
                  }>
                  {entry.message}
                </li>
              ))
            ) : (
              <li className={CRM_SURFACES.textMuted}>
                Cada abonado queda registrado aquí, con su número y el resultado.
              </li>
            )}
          </ul>
        </div>

        <DialogFooter>
          {isRunning ? (
            <p className={`text-xs ${CRM_SURFACES.textMuted}`}>
              Esta ventana sigue abierta hasta la última página de SAE.
            </p>
          ) : (
            <Button type="button" onClick={() => onOpenChange(false)}>
              Cerrar
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
