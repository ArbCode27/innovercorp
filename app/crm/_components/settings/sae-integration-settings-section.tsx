"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, PlugZap } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  SAE_ASSIGNABLE_CHANNELS,
  SAE_DEFAULT_BASE_URL,
  SAE_IMPORT_FRANCHISE,
  type SaeAssignableChannel,
} from "@/lib/sae/contract";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import type { Agent } from "../../_lib/types";

type SaeAccount = {
  id_cuba: string;
  banco: string | null;
  numero_cuenta: string | null;
  receptor_bank: string | null;
};

type SaeIntegration = {
  status: string;
  has_credentials: boolean;
  config: {
    base_url: string;
    test_contract_id: string | null;
    channel_accounts?: Partial<Record<SaeAssignableChannel, string>>;
  };
  last_verified_at: string | null;
  last_error: string | null;
};

interface SaeIntegrationSettingsSectionProps {
  currentAgent: Agent | null;
  isAdmin: boolean;
}

export const SaeIntegrationSettingsSection = ({
  currentAgent,
  isAdmin,
}: SaeIntegrationSettingsSectionProps) => {
  const [apiToken, setApiToken] = useState("");
  const [apiConnect, setApiConnect] = useState("");
  const [baseUrl, setBaseUrl] = useState(SAE_DEFAULT_BASE_URL);
  const [testContractId, setTestContractId] = useState("");
  const [integration, setIntegration] = useState<SaeIntegration | null>(null);
  const [accounts, setAccounts] = useState<SaeAccount[]>([]);
  const [channelAccounts, setChannelAccounts] = useState<
    Partial<Record<SaeAssignableChannel, string>>
  >({});
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [importLabel, setImportLabel] = useState("");

  const load = useCallback(async () => {
    if (!currentAgent) return;
    setIsLoading(true);
    try {
      const response = await fetch(
        `/api/crm/integrations/sae?agent_id=${currentAgent.id}`,
      );
      const payload = (await response.json()) as {
        integration?: SaeIntegration | null;
        sae_accounts?: SaeAccount[];
        error?: string;
      };
      if (!response.ok) throw new Error(payload.error || "No se pudo cargar SAE");
      setIntegration(payload.integration || null);
      setAccounts(payload.sae_accounts || []);
      setChannelAccounts(payload.integration?.config.channel_accounts || {});
      if (payload.integration?.config.base_url) {
        setBaseUrl(payload.integration.config.base_url);
      }
      setTestContractId(payload.integration?.config.test_contract_id || "");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo cargar SAE");
    } finally {
      setIsLoading(false);
    }
  }, [currentAgent]);

  useEffect(() => {
    void load();
  }, [load]);

  const finishAccountsToast = (
    verb: string,
    result: { count?: number; error?: string | null },
  ) => {
    if (result.error) {
      toast.warning(`${verb}, pero el catálogo no se actualizó: ${result.error}`);
      return;
    }
    toast.success(`${verb}. Se cargaron ${result.count || 0} cuentas.`);
  };

  const handleConnect = async () => {
    if (!currentAgent || !isAdmin || isSaving) return;
    setIsSaving(true);
    try {
      const response = await fetch("/api/crm/integrations/sae", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent_id: currentAgent.id,
          apiToken,
          apiConnect,
          baseUrl,
          testContractId: testContractId.trim() || null,
        }),
      });
      const payload = (await response.json()) as {
        error?: string;
        sae_accounts?: { count: number; error: string | null };
      };
      if (!response.ok) throw new Error(payload.error || "No se pudo conectar SAE");
      setApiToken("");
      setApiConnect("");
      finishAccountsToast("SAE conectado", payload.sae_accounts || {});
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo conectar SAE");
    } finally {
      setIsSaving(false);
    }
  };

  const handleVerify = async () => {
    if (!currentAgent || isSaving) return;
    setIsSaving(true);
    try {
      const response = await fetch("/api/crm/integrations/sae", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: currentAgent.id }),
      });
      const payload = (await response.json()) as {
        error?: string;
        sae_accounts?: { count: number; error: string | null };
      };
      if (!response.ok) throw new Error(payload.error || "No se pudo verificar SAE");
      finishAccountsToast("Conexión verificada", payload.sae_accounts || {});
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo verificar SAE");
    } finally {
      setIsSaving(false);
    }
  };

  const handleDisconnect = async () => {
    if (!currentAgent || !isAdmin || isSaving) return;
    setIsSaving(true);
    try {
      const response = await fetch("/api/crm/integrations/sae", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: currentAgent.id }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "No se pudo desconectar SAE");
      toast.success("SAE desconectado");
      setIntegration(null);
      setAccounts([]);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo desconectar SAE");
    } finally {
      setIsSaving(false);
    }
  };

  const handleImportAccounts = async () => {
    if (!currentAgent || isSaving) return;
    setIsSaving(true);
    try {
      const response = await fetch("/api/crm/integrations/sae", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: currentAgent.id, action: "sync_accounts" }),
      });
      const payload = (await response.json()) as {
        error?: string;
        sae_accounts?: { count: number; error: string | null };
      };
      if (!response.ok) throw new Error(payload.error || "No se pudieron importar las cuentas");
      finishAccountsToast("Cuentas importadas", payload.sae_accounts || {});
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudieron importar las cuentas");
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveChannels = async () => {
    if (!currentAgent || !isAdmin || isSaving) return;
    setIsSaving(true);
    try {
      const response = await fetch("/api/crm/integrations/sae", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent_id: currentAgent.id,
          channel_accounts: {
            Binance: channelAccounts.Binance || null,
            "Tarjeta de Débito": channelAccounts["Tarjeta de Débito"] || null,
            Zelle: channelAccounts.Zelle || null,
            PayPal: channelAccounts.PayPal || null,
          },
        }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "No se pudieron guardar los canales");
      toast.success("Canales asignados");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudieron guardar los canales");
    } finally {
      setIsSaving(false);
    }
  };

  const handleImport = async () => {
    if (!currentAgent || !isAdmin || isImporting) return;
    setIsImporting(true);
    let cursor: string | null = "start";
    let runId: string | null = null;
    try {
      for (;;) {
        const response = await fetch("/api/crm/clients/directory-sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            agent_id: currentAgent.id,
            provider: "sae",
            cursor,
            runId,
            franchise: null,
          }),
        });
        const payload = (await response.json()) as {
          error?: string;
          runId?: string;
          cursor?: string | null;
          page?: number;
          done?: boolean;
          counts?: { created: number; updated: number; skipped: number; conflicts: number };
        };
        if (!response.ok) throw new Error(payload.error || "No se pudo importar");
        runId = payload.runId || runId;
        cursor = payload.cursor || null;
        const counts = payload.counts;
        setImportLabel(
          `Página ${payload.page || 0}: ${counts?.created || 0} nuevos, ${counts?.updated || 0} actualizados`,
        );
        if (payload.done || !cursor) {
          toast.success(
            `Importación lista. ${counts?.created || 0} nuevos, ${counts?.updated || 0} actualizados.`,
          );
          break;
        }
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo importar");
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <section className={`rounded-2xl p-4 md:p-5 ${CRM_SURFACES.elevated}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className={`flex items-center gap-2 text-base font-semibold ${CRM_SURFACES.textPrimary}`}>
            <PlugZap className="size-4" aria-hidden="true" />
            SAE Plus
          </h3>
          <p className={`mt-1 text-sm ${CRM_SURFACES.textMuted}`}>
            Facturación de la organización. Las credenciales quedan cifradas en el servidor.
          </p>
        </div>
        <p className={`text-xs ${CRM_SURFACES.textMuted}`}>
          {integration?.status === "connected" ? "Conectado" : integration ? integration.status : "Sin conexión"}
        </p>
      </div>

      {isLoading ? (
        <p className={`mt-4 text-sm ${CRM_SURFACES.textMuted}`}>Cargando SAE…</p>
      ) : (
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="sae-api-token">Api-Token</Label>
            <Input
              id="sae-api-token"
              type="password"
              autoComplete="off"
              value={apiToken}
              disabled={!isAdmin || isSaving}
              onChange={(event) => setApiToken(event.target.value)}
              aria-label="Api-Token"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sae-api-connect">Api-Connect</Label>
            <Input
              id="sae-api-connect"
              autoComplete="off"
              value={apiConnect}
              disabled={!isAdmin || isSaving}
              onChange={(event) => setApiConnect(event.target.value)}
              aria-label="Api-Connect"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sae-base-url">URL base</Label>
            <Input
              id="sae-base-url"
              value={baseUrl}
              disabled={!isAdmin || isSaving}
              onChange={(event) => setBaseUrl(event.target.value)}
              aria-label="URL base de SAE"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sae-test-contract">Contrato de prueba</Label>
            <Input
              id="sae-test-contract"
              value={testContractId}
              disabled={!isAdmin || isSaving}
              onChange={(event) => setTestContractId(event.target.value)}
              aria-label="Contrato de prueba opcional"
              placeholder="Opcional"
            />
          </div>
        </div>
      )}

      {integration?.last_error ? (
        <p className="mt-3 text-sm text-amber-700 dark:text-amber-300">{integration.last_error}</p>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-2">
        <Button type="button" disabled={!isAdmin || isSaving} onClick={() => void handleConnect()}>
          {isSaving ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
          Conectar
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={!currentAgent || isSaving || !integration?.has_credentials}
          onClick={() => void handleVerify()}>
          Verificar
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!isAdmin || isSaving || !integration}
          onClick={() => void handleDisconnect()}>
          Desconectar
        </Button>
      </div>

      {!isAdmin ? (
        <p className={`mt-3 text-sm ${CRM_SURFACES.textMuted}`}>
          Solo un administrador puede conectar o desconectar.
        </p>
      ) : null}

      <div className="mt-5 space-y-2">
        <h4 className={`text-sm font-medium ${CRM_SURFACES.textPrimary}`}>Cuentas SAE</h4>
        {accounts.length ? (
          <ul className={`space-y-1 text-sm ${CRM_SURFACES.textSecondary}`}>
            {accounts.map((account) => (
              <li key={account.id_cuba}>
                {account.receptor_bank || account.banco || "Banco"} · {account.numero_cuenta || "sin número"}
              </li>
            ))}
          </ul>
        ) : (
          <p className={`text-sm ${CRM_SURFACES.textMuted}`}>No hay cuentas activas.</p>
        )}
        <p className={`text-xs ${CRM_SURFACES.textMuted}`}>
          Solo se publican Bancamiga, Banplus, Binance, Tarjeta de Débito, Zelle y PayPal.
        </p>
        <Button
          type="button"
          variant="outline"
          disabled={!currentAgent || isSaving || !integration?.has_credentials}
          onClick={() => void handleImportAccounts()}
          aria-label="Importar cuentas de SAE">
          {isSaving ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
          Importar cuentas
        </Button>
      </div>

      {integration?.has_credentials ? (
        <div className="mt-5 space-y-3">
          <div>
            <h4 className={`text-sm font-medium ${CRM_SURFACES.textPrimary}`}>
              Canales sin número de cuenta
            </h4>
            <p className={`text-xs ${CRM_SURFACES.textMuted}`}>
              Zelle, Binance, PayPal y punto de venta se reportan a la cuenta SAE que elijas aquí.
            </p>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            {SAE_ASSIGNABLE_CHANNELS.map((channel) => (
              <div key={channel} className="space-y-1.5">
                <Label htmlFor={`sae-channel-${channel}`}>{channel}</Label>
                <Select
                  value={channelAccounts[channel] || "none"}
                  onValueChange={(value) =>
                    setChannelAccounts((current) => ({
                      ...current,
                      [channel]: value === "none" ? undefined : value,
                    }))
                  }
                  disabled={!isAdmin || isSaving || !accounts.length}>
                  <SelectTrigger id={`sae-channel-${channel}`} aria-label={`Cuenta SAE para ${channel}`}>
                    <SelectValue placeholder="Sin asignar" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Sin asignar</SelectItem>
                    {accounts.map((account) => (
                      <SelectItem key={`${channel}-${account.id_cuba}`} value={account.id_cuba}>
                        {account.banco || "Banco"} · {account.numero_cuenta || account.id_cuba}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ))}
          </div>
          {isAdmin ? (
            <Button type="button" variant="secondary" disabled={isSaving} onClick={() => void handleSaveChannels()}>
              Guardar canales
            </Button>
          ) : null}
        </div>
      ) : null}

      {isAdmin ? (
        <div className="mt-5 space-y-2">
          <p className={`text-sm ${CRM_SURFACES.textMuted}`}>
            Solo se importan los contratos de la franquicia {SAE_IMPORT_FRANCHISE}.
          </p>
          <Button
            type="button"
            variant="secondary"
            disabled={isImporting}
            onClick={() => void handleImport()}
            aria-label={`Importar contratos de ${SAE_IMPORT_FRANCHISE}`}>
            {isImporting ? importLabel || "Importando…" : `Importar contratos de ${SAE_IMPORT_FRANCHISE}`}
          </Button>
        </div>
      ) : null}
    </section>
  );
};
