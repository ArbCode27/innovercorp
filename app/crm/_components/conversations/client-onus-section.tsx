"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import { CRM_STORAGE_KEY } from "../../_lib/constants";
import { CRM_SURFACES } from "../../_lib/crm-theme";

type ClientOnu = {
  id: string;
  onu_external_id: string;
  olt_name: string | null;
  administrative_status: string | null;
};

type OnuAction = "link" | "unlink" | "enable" | "disable";

type PendingAction = {
  onuExternalId: string;
  action: Exclude<OnuAction, "link">;
};

const readAgentId = () => {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(CRM_STORAGE_KEY);
    if (!raw) return null;
    const agent = JSON.parse(raw) as { id?: number };
    const id = Number(agent.id);
    return Number.isInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
};

interface ClientOnusSectionProps {
  clientId: number;
}

export const ClientOnusSection = ({ clientId }: ClientOnusSectionProps) => {
  const [onus, setOnus] = useState<ClientOnu[]>([]);
  const [externalId, setExternalId] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [pending, setPending] = useState<PendingAction | null>(null);

  const load = useCallback(async () => {
    const agentId = readAgentId();
    if (!agentId) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const response = await fetch(
        `/api/crm/smartolt/onus?client_id=${clientId}&agent_id=${agentId}`,
      );
      const payload = (await response.json()) as { onus?: ClientOnu[]; error?: string };
      if (!response.ok) throw new Error(payload.error || "No se pudieron leer las ONUs");
      setOnus(payload.onus || []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudieron leer las ONUs");
    } finally {
      setIsLoading(false);
    }
  }, [clientId]);

  useEffect(() => {
    void load();
  }, [load]);

  const postAction = async (action: OnuAction, onuExternalId: string) => {
    const agentId = readAgentId();
    if (!agentId) {
      toast.error("Sesión del CRM requerida");
      return;
    }
    setIsSaving(true);
    try {
      const response = await fetch("/api/crm/smartolt/onus", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent_id: agentId,
          action,
          client_id: clientId,
          onu_external_id: onuExternalId,
        }),
      });
      const payload = (await response.json()) as { error?: string; queued?: boolean };
      if (!response.ok) throw new Error(payload.error || "No se pudo actualizar la ONU");
      if (action === "link") {
        setExternalId("");
        toast.success("ONU vinculada");
      } else if (action === "unlink") {
        toast.success("ONU desvinculada");
      } else {
        toast.success(action === "enable" ? "Habilitación encolada" : "Corte encolado");
      }
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo actualizar la ONU");
    } finally {
      setIsSaving(false);
      setPending(null);
    }
  };

  const handleLink = () => {
    const value = externalId.trim();
    if (!value) return;
    void postAction("link", value);
  };

  const pendingTitle =
    pending?.action === "disable"
      ? "Inhabilitar ONU"
      : pending?.action === "enable"
        ? "Habilitar ONU"
        : "Desvincular ONU";
  const pendingDescription =
    pending?.action === "disable"
      ? `Se corta el servicio de ${pending.onuExternalId}.`
      : pending?.action === "enable"
        ? `Se habilita el servicio de ${pending.onuExternalId}.`
        : `Se quita ${pending?.onuExternalId || "la ONU"} de este cliente.`;

  return (
    <div className="space-y-2">
      <p className={`text-[11px] uppercase tracking-wide ${CRM_SURFACES.textLabel}`}>ONUs</p>
      {isLoading ? (
        <p className={`text-sm ${CRM_SURFACES.textMuted}`}>Cargando ONUs…</p>
      ) : onus.length === 0 ? (
        <p className={`text-sm ${CRM_SURFACES.textMuted}`}>Sin ONU vinculada.</p>
      ) : (
        <ul className="space-y-2">
          {onus.map((onu) => (
            <li key={onu.id} className="space-y-1.5">
              <p className={`break-all font-mono text-xs ${CRM_SURFACES.textPrimary}`}>
                {onu.onu_external_id}
              </p>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="h-7 px-2 text-[11px]"
                  disabled={isSaving}
                  onClick={() => setPending({ action: "enable", onuExternalId: onu.onu_external_id })}>
                  Habilitar
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-[11px] text-rose-700"
                  disabled={isSaving}
                  onClick={() => setPending({ action: "disable", onuExternalId: onu.onu_external_id })}>
                  Inhabilitar
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-[11px]"
                  disabled={isSaving}
                  onClick={() => setPending({ action: "unlink", onuExternalId: onu.onu_external_id })}>
                  Quitar
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="flex gap-1.5">
        <Input
          value={externalId}
          onChange={(event) => setExternalId(event.target.value)}
          placeholder="ID externo de la ONU"
          aria-label="Identificador externo de la ONU"
          className="h-8 text-xs"
          disabled={isSaving}
        />
        <Button
          type="button"
          size="sm"
          className="h-8 shrink-0"
          disabled={isSaving || !externalId.trim()}
          onClick={handleLink}>
          Vincular
        </Button>
      </div>

      <AlertDialog open={Boolean(pending)} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{pendingTitle}</AlertDialogTitle>
            <AlertDialogDescription>{pendingDescription}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isSaving}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              disabled={isSaving || !pending}
              onClick={(event) => {
                event.preventDefault();
                if (pending) void postAction(pending.action, pending.onuExternalId);
              }}>
              Confirmar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};
