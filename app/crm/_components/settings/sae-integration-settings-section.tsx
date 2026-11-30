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
import { SAE_DEFAULT_BASE_URL } from "@/lib/sae/contract";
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
  config: { base_url: string; test_contract_id: string | null };
  last_verified_at: string | null;
  last_error: string | null;
};

type FranchiseOption = {
  id: string;
  name: string | null;
  sae_franchise_name: string | null;
  connected: boolean;
};

interface SaeIntegrationSettingsSectionProps {
  currentAgent: Agent | null;
  isAdmin: boolean;
}

const ALL_FRANCHISES = "all";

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
  const [franchises, setFranchises] = useState<FranchiseOption[]>([]);
  const [franchiseId, setFranchiseId] = useState(ALL_FRANCHISES);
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
        franchises?: FranchiseOption[];
        error?: string;
      };
      if (!response.ok) throw new Error(payload.error || "No se pudo cargar SAE");
      setIntegration(payload.integration || null);
      setAccounts(payload.sae_accounts || []);
      setFranchises(payload.franchises || []);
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
            franchise: franchiseId === ALL_FRANCHISES ? null : franchiseId,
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
          Estas cuentas se publican como métodos de solo lectura. No se editan aquí.
        </p>
      </div>

      {isAdmin ? (
        <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="space-y-1.5">
            <Label htmlFor="sae-franchise">Importar contratos</Label>
            <Select value={franchiseId} onValueChange={setFranchiseId}>
              <SelectTrigger id="sae-franchise" className="w-full sm:w-72" aria-label="Franquicia a importar">
                <SelectValue placeholder="Todas las franquicias" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_FRANCHISES}>Todas las franquicias</SelectItem>
                {franchises.map((franchise) => (
                  <SelectItem key={franchise.id} value={franchise.id}>
                    {franchise.name || franchise.sae_franchise_name || franchise.id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button type="button" variant="secondary" disabled={isImporting} onClick={() => void handleImport()}>
            {isImporting ? importLabel || "Importando…" : "Importar contratos"}
          </Button>
        </div>
      ) : null}
    </section>
  );
};
