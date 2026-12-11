"use client";

import { FormEvent, useEffect, useState } from "react";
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
    }
  }, [open]);

  const handleSearch = async (event?: FormEvent) => {
    event?.preventDefault();
    const normalized = query.trim();
    if (!normalized) {
      setError("Ingresa cédula (números) o nombre del abonado");
      return;
    }

    setIsSearching(true);
    setError(null);
    setResults([]);
    setHasSearched(false);

    try {
      const searchResults = await saeLinkService.search({
        agentId,
        query: normalized,
      });
      setResults(searchResults);
      setHasSearched(true);
      if (!searchResults.length) {
        setError("No se encontró ningún abonado SAE con ese dato.");
      }
    } catch (searchError) {
      setError(getErrorMessage(searchError, "Error al consultar SAE"));
    } finally {
      setIsSearching(false);
    }
  };

  const applyAssociate = async (result: SaeLinkCandidate) => {
    setIsAssociating(true);
    setError(null);
    try {
      await onAssociate(result);
      setPendingResult(null);
      onOpenChange(false);
    } catch (associateError) {
      setError(getErrorMessage(associateError, "No se pudo asociar el cliente"));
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
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {isRelink ? "Cambiar vinculación SAE" : "Buscar cliente en SAE"}
            </DialogTitle>
            <DialogDescription className={CRM_SURFACES.textMuted}>
              {isRelink
                ? "Busca por cédula o nombre. El chat de WhatsApp se mantiene; solo se actualiza la ficha del abonado SAE."
                : "Consulta SAE por cédula o nombre y asocia el resultado a la conversación activa."}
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
                Cédula o nombre
              </label>
              <div className="flex gap-2">
                <Input
                  id="sae-client-query"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Ej: 29985885 o Juan Pérez"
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
                      {result.nombre || "Sin nombre"}
                    </p>
                    <p className={`mt-1 text-xs ${CRM_SURFACES.textMuted}`}>
                      Doc.: {result.cedula || "—"}
                      {result.nroContrato ? ` · Contrato ${result.nroContrato}` : ""}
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
