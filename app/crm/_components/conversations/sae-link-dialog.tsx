"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { LoadingState } from "../shared/loading-state";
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
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import {
  saeLinkService,
  type SaeLinkCandidate,
} from "../../_lib/sae-link-service";

type LinkLog = {
  id: number;
  level: "info" | "ok" | "error";
  message: string;
};

const getErrorMessage = (error: unknown, fallback: string) => {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message: string }).message);
  }
  return fallback;
};

export type SaeLinkDialogMode = "link" | "relink";

interface SaeLinkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agentId: number;
  onAssociate: (candidate: SaeLinkCandidate) => Promise<void>;
  mode?: SaeLinkDialogMode;
  currentLink?: {
    name: string;
    cedula?: string | null;
  } | null;
}

export const SaeLinkDialog = ({
  open,
  onOpenChange,
  agentId,
  onAssociate,
  mode = "link",
  currentLink = null,
}: SaeLinkDialogProps) => {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SaeLinkCandidate[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [isAssociating, setIsAssociating] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [pendingResult, setPendingResult] = useState<SaeLinkCandidate | null>(
    null,
  );
  const [logs, setLogs] = useState<LinkLog[]>([]);
  const logRef = useRef<HTMLUListElement | null>(null);
  const logId = useRef(0);

  const pushLog = (level: LinkLog["level"], message: string) => {
    logId.current += 1;
    setLogs((current) => [...current, { id: logId.current, level, message }]);
  };

  const isRelink = mode === "relink";

  useEffect(() => {
    if (!open) {
      setQuery("");
      setResults([]);
      setError(null);
      setHasSearched(false);
      setIsSearching(false);
      setIsAssociating(false);
      setPendingResult(null);
      setLogs([]);
    }
  }, [open]);

  useEffect(() => {
    const list = logRef.current;
    if (!list) return;
    list.scrollTop = list.scrollHeight;
  }, [logs]);

  const handleSearch = async (event?: FormEvent) => {
    event?.preventDefault();
    const normalized = query.trim();
    if (!normalized) {
      setError("Ingresa el número de abonado, la cédula o el nombre, por ejemplo CU001625");
      return;
    }

    setIsSearching(true);
    setError(null);
    setResults([]);
    setHasSearched(false);
    pushLog("info", `${normalized} · buscando en SAE`);

    try {
      const searchResults = await saeLinkService.search({
        agentId,
        query: normalized,
      });
      setResults(searchResults);
      setHasSearched(true);
      if (!searchResults.length) {
        const message = `${normalized} · no se encontró por abonado, cédula ni nombre en la franquicia CUA`;
        setError(message);
        pushLog("error", message);
      } else {
        const found = searchResults
          .map((item) => item.nroContrato || item.abonadoId)
          .join(", ");
        pushLog("ok", `${normalized} · encontrado · ${found}`);
      }
    } catch (searchError) {
      const message = getErrorMessage(searchError, "Error al consultar SAE");
      setError(message);
      pushLog("error", `${normalized} · error · ${message}`);
    } finally {
      setIsSearching(false);
    }
  };

  const applyAssociate = async (result: SaeLinkCandidate) => {
    const subscriber = result.nroContrato || result.abonadoId;
    setIsAssociating(true);
    setError(null);
    pushLog("info", `${subscriber} · vinculando${result.nombre ? ` · ${result.nombre}` : ""}`);
    try {
      await onAssociate(result);
      setPendingResult(null);
      pushLog(
        "ok",
        `${subscriber}${result.nombre ? ` · ${result.nombre}` : ""} · registrado`,
      );
      setQuery("");
      setResults([]);
      setHasSearched(false);
    } catch (associateError) {
      const message = getErrorMessage(associateError, "No se pudo asociar el cliente");
      setError(message);
      pushLog("error", `${subscriber} · error · ${message}`);
    } finally {
      setIsAssociating(false);
    }
  };

  const handleAssociateClick = (result: SaeLinkCandidate) => {
    if (isRelink) {
      setPendingResult(result);
      return;
    }
    void applyAssociate(result);
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {isRelink ? "Cambiar vinculación SAE" : "Buscar cliente en SAE"}
            </DialogTitle>
            <DialogDescription className={CRM_SURFACES.textMuted}>
              {isRelink
                ? "Busca por número de abonado, cédula o nombre, por ejemplo CU001625. El chat de WhatsApp se mantiene; solo se actualiza la ficha SAE."
                : "Busca el abonado por su número, cédula o nombre, por ejemplo CU001625, y asócialo a la conversación activa."}
            </DialogDescription>
          </DialogHeader>

          {isRelink && currentLink ? (
            <div
              className={`rounded-2xl border px-3 py-2 text-xs ${CRM_SURFACES.border} ${CRM_SURFACES.textSecondary}`}>
              Vinculación actual:{" "}
              <span className={`font-medium ${CRM_SURFACES.textPrimary}`}>
                {currentLink.name}
              </span>
              {currentLink.cedula ? ` · Doc. ${currentLink.cedula}` : null}
            </div>
          ) : null}

          <form onSubmit={handleSearch} className="space-y-4">
            <div className="space-y-2">
              <label
                htmlFor="sae-client-query"
                className={`text-xs font-medium uppercase tracking-wide ${CRM_SURFACES.textLabel}`}>
                Número de abonado, cédula o nombre
              </label>
              <div className="flex gap-2">
                <Input
                  id="sae-client-query"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Ej: CU001625, 12345678 o Ana Pérez"
                  autoComplete="off"
                  disabled={isSearching || isAssociating}
                />
                <Button
                  type="submit"
                  disabled={isSearching || isAssociating}
                  aria-label="Buscar cliente en SAE">
                  <Search className="size-4" aria-hidden="true" />
                  Buscar
                </Button>
              </div>
            </div>
          </form>

          {isSearching ? <LoadingState label="Buscando en SAE..." /> : null}

          {error ? (
            <p className="text-sm text-red-600 dark:text-red-300" role="alert">
              {error}
            </p>
          ) : null}

          {results.length ? (
            <ul className="space-y-2" aria-label="Resultados SAE">
              {results.map((result) => (
                <li key={result.abonadoId}>
                  <button
                    type="button"
                    disabled={isAssociating}
                    onClick={() => handleAssociateClick(result)}
                    className={`w-full rounded-2xl border p-3 text-left transition-colors disabled:opacity-60 ${CRM_SURFACES.border} ${CRM_SURFACES.card} ${CRM_SURFACES.hover} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-crm-accent`}>
                    <p className={`text-sm font-medium ${CRM_SURFACES.textPrimary}`}>
                      {result.nroContrato || result.abonadoId}
                    </p>
                    <p className={`mt-1 text-xs ${CRM_SURFACES.textMuted}`}>
                      {result.nombre || "Sin nombre"}
                      {result.cedula ? ` · Doc. ${result.cedula}` : ""}
                    </p>
                    <p className={`mt-0.5 text-xs ${CRM_SURFACES.textMuted}`}>
                      Estado: {result.estado || "—"}
                      {result.franquicia ? ` · ${result.franquicia}` : ""}
                    </p>
                    {result.direccion ? (
                      <p className={`mt-0.5 text-xs ${CRM_SURFACES.textMuted}`}>
                        {result.direccion}
                      </p>
                    ) : null}
                    <Badge variant="success" className="mt-2">
                      {isRelink
                        ? "Haz clic para cambiar vinculación"
                        : "Haz clic para asociar"}
                    </Badge>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          {hasSearched && !isSearching && !results.length && !error ? (
            <p className={`text-sm ${CRM_SURFACES.textMuted}`}>
              No se encontraron resultados en SAE.
            </p>
          ) : null}

          <section className="space-y-2" aria-label="Progreso de la vinculación">
            <div className="flex items-center justify-between gap-2">
              <p className={`text-xs font-medium uppercase tracking-wide ${CRM_SURFACES.textLabel}`}>
                Progreso
              </p>
              {isSearching || isAssociating ? (
                <p className={`text-xs ${CRM_SURFACES.textMuted}`}>En curso</p>
              ) : null}
            </div>
            <progress
              className="h-2 w-full overflow-hidden rounded-full accent-emerald-600"
              {...(isSearching || isAssociating ? {} : { value: logs.length ? 100 : 0 })}
              max={100}
              aria-label="Progreso de la vinculación SAE"
            />
            <ul
              ref={logRef}
              className={`max-h-40 space-y-1 overflow-y-auto rounded-lg border px-3 py-2 text-xs ${CRM_SURFACES.border}`}
              aria-live="polite">
              {logs.length ? (
                logs.map((entry) => (
                  <li
                    key={entry.id}
                    className={
                      entry.level === "error"
                        ? "text-red-700 dark:text-red-300"
                        : entry.level === "ok"
                          ? "text-emerald-700 dark:text-emerald-300"
                          : CRM_SURFACES.textMuted
                    }>
                    {entry.message}
                  </li>
                ))
              ) : (
                <li className={CRM_SURFACES.textMuted}>
                  El registro de cada abonado aparece aquí.
                </li>
              )}
            </ul>
          </section>

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={isAssociating}>
              Cerrar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={Boolean(pendingResult)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !isAssociating) setPendingResult(null);
        }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className={CRM_SURFACES.textPrimary}>
              ¿Reemplazar vinculación?
            </AlertDialogTitle>
            <AlertDialogDescription className={CRM_SURFACES.textMuted}>
              Vas a reemplazar{" "}
              <strong className={CRM_SURFACES.textPrimary}>
                {currentLink?.name || "la vinculación actual"}
                {currentLink?.cedula ? ` (${currentLink.cedula})` : ""}
              </strong>{" "}
              por{" "}
              <strong className={CRM_SURFACES.textPrimary}>
                {pendingResult?.nombre || "el abonado SAE"}
                {pendingResult?.cedula ? ` (${pendingResult.cedula})` : ""}
              </strong>
              . El chat de WhatsApp se mantiene; solo cambia la ficha SAE.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isAssociating}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              disabled={isAssociating || !pendingResult}
              onClick={(event) => {
                event.preventDefault();
                if (pendingResult) void applyAssociate(pendingResult);
              }}>
              {isAssociating ? "Actualizando..." : "Confirmar cambio"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};
