"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, RadioTower } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import type { Agent } from "../../_lib/types";

type OnuLinkStatus = "pendiente" | "vinculado" | "no_encontrado" | "conflicto";

type OnuLinkCounts = {
  pendiente: number;
  vinculado: number;
  noEncontrado: number;
  conflicto: number;
};

type OnuLinkListItem = {
  clientId: number;
  name: string | null;
  cedula: string | null;
  status: OnuLinkStatus;
  onuExternalIds: string[];
  message: string | null;
};

const LINK_FILTERS: Array<{ id: OnuLinkStatus; label: string }> = [
  { id: "pendiente", label: "Sin vincular" },
  { id: "vinculado", label: "Vinculado" },
  { id: "no_encontrado", label: "No encontrado" },
  { id: "conflicto", label: "Conflicto" },
];

const statusLabel = (status: OnuLinkStatus) =>
  LINK_FILTERS.find((item) => item.id === status)?.label || status;

const formatLinkProgress = (counts?: OnuLinkCounts) =>
  `${counts?.pendiente || 0} en cola, ${counts?.vinculado || 0} vinculados, ${counts?.noEncontrado || 0} no encontrados, ${counts?.conflicto || 0} conflictos`;

const phaseLabel = (phase?: string, page?: number) => {
  if (phase === "catalog") return `Inventario ${page || 1}`;
  if (phase === "match") return "Vinculando";
  return "Encolando";
};

type SmartOltIntegration = {
  status: string;
  has_credentials: boolean;
  config: { base_url: string };
  last_verified_at: string | null;
  last_error: string | null;
};

interface SmartOltIntegrationSettingsSectionProps {
  currentAgent: Agent | null;
  isAdmin: boolean;
}

export const SmartOltIntegrationSettingsSection = ({
  currentAgent,
  isAdmin,
}: SmartOltIntegrationSettingsSectionProps) => {
  const [baseUrl, setBaseUrl] = useState("");
  const [apiToken, setApiToken] = useState("");
  const [integration, setIntegration] = useState<SmartOltIntegration | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [linkStatus, setLinkStatus] = useState<OnuLinkStatus>("pendiente");
  const [linkPage, setLinkPage] = useState(1);
  const [linkItems, setLinkItems] = useState<OnuLinkListItem[]>([]);
  const [linkTotal, setLinkTotal] = useState(0);
  const [linkCounts, setLinkCounts] = useState<OnuLinkCounts | null>(null);
  const [isLoadingLinks, setIsLoadingLinks] = useState(false);
  const [isLinking, setIsLinking] = useState(false);
  const [linkLabel, setLinkLabel] = useState("");

  const load = useCallback(async () => {
    if (!currentAgent) return;
    setIsLoading(true);
    try {
      const response = await fetch(
        `/api/crm/integrations/smartolt?agent_id=${currentAgent.id}`,
      );
      const payload = (await response.json()) as {
        integration?: SmartOltIntegration | null;
        error?: string;
      };
      if (!response.ok) throw new Error(payload.error || "No se pudo cargar SmartOLT");
      setIntegration(payload.integration || null);
      if (payload.integration?.config.base_url) {
        setBaseUrl(payload.integration.config.base_url);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo cargar SmartOLT");
    } finally {
      setIsLoading(false);
    }
  }, [currentAgent]);

  const loadLinks = useCallback(async () => {
    if (!currentAgent || !isAdmin || integration?.status !== "connected") return;
    setIsLoadingLinks(true);
    try {
      const params = new URLSearchParams({
        agent_id: String(currentAgent.id),
        status: linkStatus,
        page: String(linkPage),
      });
      const response = await fetch(`/api/crm/smartolt/onu-link?${params.toString()}`);
      const payload = (await response.json()) as {
        items?: OnuLinkListItem[];
        total?: number;
        counts?: OnuLinkCounts;
        error?: string;
      };
      if (!response.ok) throw new Error(payload.error || "No se pudo leer la cola");
      setLinkItems(payload.items || []);
      setLinkTotal(payload.total || 0);
      setLinkCounts(payload.counts || null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo leer la cola");
    } finally {
      setIsLoadingLinks(false);
    }
  }, [currentAgent, integration?.status, isAdmin, linkPage, linkStatus]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void loadLinks();
  }, [loadLinks]);

  const handleLink = async () => {
    if (!currentAgent || !isAdmin || isLinking) return;
    setIsLinking(true);
    let runId: string | null = null;
    try {
      for (;;) {
        const response = await fetch("/api/crm/smartolt/onu-link", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            agent_id: currentAgent.id,
            action: "advance",
            runId,
          }),
        });
        const payload = (await response.json()) as {
          error?: string;
          runId?: string;
          done?: boolean;
          phase?: string;
          page?: number;
          counts?: OnuLinkCounts;
        };
        if (!response.ok) throw new Error(payload.error || "No se pudieron vincular las ONU");
        runId = payload.runId || runId;
        const progress = formatLinkProgress(payload.counts);
        setLinkLabel(`${phaseLabel(payload.phase, payload.page)}: ${progress}`);
        setLinkCounts(payload.counts || null);
        if (payload.done) {
          toast.success(`Vinculación lista. ${progress}.`);
          break;
        }
      }
      if (linkStatus !== "pendiente" || linkPage !== 1) {
        setLinkStatus("pendiente");
        setLinkPage(1);
      } else {
        await loadLinks();
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudieron vincular las ONU");
    } finally {
      setIsLinking(false);
    }
  };

  const handleRetryMissing = async () => {
    if (!currentAgent || !isAdmin || isLinking) return;
    setIsLinking(true);
    try {
      const response = await fetch("/api/crm/smartolt/onu-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent_id: currentAgent.id,
          action: "retry_missing",
        }),
      });
      const payload = (await response.json()) as {
        error?: string;
        reset?: number;
        counts?: OnuLinkCounts;
      };
      if (!response.ok) throw new Error(payload.error || "No se pudo reabrir la cola");
      setLinkCounts(payload.counts || null);
      toast.success(
        `${payload.reset || 0} clientes no encontrados volvieron a la cola.`,
      );
      if (linkStatus !== "pendiente" || linkPage !== 1) {
        setLinkStatus("pendiente");
        setLinkPage(1);
      } else {
        await loadLinks();
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo reabrir la cola");
    } finally {
      setIsLinking(false);
    }
  };

  const handleSave = async () => {
    if (!currentAgent) return;
    setIsSaving(true);
    try {
      const response = await fetch("/api/crm/integrations/smartolt", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent_id: currentAgent.id,
          baseUrl,
          apiToken: apiToken.trim() || undefined,
        }),
      });
      const payload = (await response.json()) as {
        integration?: SmartOltIntegration;
        error?: string;
      };
      if (!response.ok) throw new Error(payload.error || "No se pudo guardar SmartOLT");
      setIntegration(payload.integration || null);
      setApiToken("");
      toast.success("SmartOLT quedó conectado");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo guardar SmartOLT");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <section className={`rounded-2xl p-4 md:p-5 ${CRM_SURFACES.elevated}`}>
      <div className="flex items-start gap-3">
        <RadioTower className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h3 className={`text-base font-semibold ${CRM_SURFACES.textPrimary}`}>SmartOLT</h3>
          <p className={`mt-1 text-sm ${CRM_SURFACES.textMuted}`}>
            Habilita la ONU 48 horas cuando un pago se concilia y cubre la mensualidad.
            La API key se guarda cifrada.
          </p>
        </div>
      </div>

      {isLoading ? (
        <p className={`mt-4 flex items-center gap-2 text-sm ${CRM_SURFACES.textMuted}`}>
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          Cargando SmartOLT…
        </p>
      ) : (
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="smartolt-base-url">URL del portal</Label>
            <Input
              id="smartolt-base-url"
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder="https://empresa.smartolt.com"
              disabled={!isAdmin || isSaving}
              autoComplete="off"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="smartolt-api-token">API key</Label>
            <Input
              id="smartolt-api-token"
              type="password"
              value={apiToken}
              onChange={(event) => setApiToken(event.target.value)}
              placeholder={integration?.has_credentials ? "Guardada. Escribe otra para reemplazarla" : "X-Token"}
              disabled={!isAdmin || isSaving}
              autoComplete="off"
            />
          </div>
          <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-2">
            <p className={`text-xs ${CRM_SURFACES.textMuted}`}>
              {integration?.status === "connected"
                ? "Conectado"
                : integration?.last_error || "Sin conexión"}
            </p>
            {isAdmin ? (
              <Button type="button" onClick={() => void handleSave()} disabled={isSaving || !baseUrl.trim()}>
                {isSaving ? "Verificando…" : "Guardar y verificar"}
              </Button>
            ) : (
              <p className={`text-xs ${CRM_SURFACES.textMuted}`}>Solo un administrador puede conectar SmartOLT.</p>
            )}
          </div>
        </div>
      )}

      {isAdmin && integration?.status === "connected" ? (
        <div className="mt-6 space-y-3">
          <div>
            <h4 className={`text-sm font-medium ${CRM_SURFACES.textPrimary}`}>
              Vincular ONU por nombre
            </h4>
            <p className={`mt-1 text-sm ${CRM_SURFACES.textMuted}`}>
              Los clientes sin ONU entran a la cola. Cada tanda cruza 500 nombres con el
              inventario de SmartOLT. Si el nombre coincide, la ONU queda vinculada. Si no está
              en la OLT, queda como no encontrado.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={isLinking}
              onClick={() => void handleLink()}
              aria-label="Vincular ONUs por nombre">
              {isLinking ? linkLabel || "Vinculando…" : "Vincular ONUs"}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={isLinking}
              onClick={() => void handleRetryMissing()}
              aria-label="Reintentar clientes no encontrados">
              Reintentar no encontrados
            </Button>
          </div>
          {linkCounts ? (
            <p className={`text-xs ${CRM_SURFACES.textMuted}`}>{formatLinkProgress(linkCounts)}</p>
          ) : null}
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Estado de vinculación">
            {LINK_FILTERS.map((filter) => (
              <Button
                key={filter.id}
                type="button"
                size="sm"
                variant={linkStatus === filter.id ? "default" : "outline"}
                aria-pressed={linkStatus === filter.id}
                onClick={() => {
                  setLinkStatus(filter.id);
                  setLinkPage(1);
                }}>
                {filter.label}
              </Button>
            ))}
          </div>
          {isLoadingLinks ? (
            <p className={`flex items-center gap-2 text-sm ${CRM_SURFACES.textMuted}`}>
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              Cargando clientes…
            </p>
          ) : linkItems.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Cliente</TableHead>
                  <TableHead>Cédula</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead>ONU</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {linkItems.map((item) => (
                  <TableRow key={item.clientId}>
                    <TableCell>{item.name || "Sin nombre"}</TableCell>
                    <TableCell>{item.cedula || "—"}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">{statusLabel(item.status)}</Badge>
                      {item.message ? (
                        <span className={`mt-1 block text-xs ${CRM_SURFACES.textMuted}`}>
                          {item.message}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="max-w-48 truncate font-mono text-xs">
                      {item.onuExternalIds.length ? item.onuExternalIds.join(", ") : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className={`text-sm ${CRM_SURFACES.textMuted}`}>No hay clientes en este estado.</p>
          )}
          {linkTotal > 50 ? (
            <div className="flex items-center justify-between gap-2">
              <p className={`text-xs ${CRM_SURFACES.textMuted}`}>
                Página {linkPage} de {Math.ceil(linkTotal / 50)}
              </p>
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={linkPage <= 1 || isLoadingLinks}
                  onClick={() => setLinkPage((page) => Math.max(1, page - 1))}>
                  Anterior
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={linkPage >= Math.ceil(linkTotal / 50) || isLoadingLinks}
                  onClick={() => setLinkPage((page) => page + 1)}>
                  Siguiente
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
};
