"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, PlugZap } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import {
  emptySaeImportCounts,
  emptySaeImportProgress,
  SaeImportProgressDialog,
  type SaeImportProgress,
} from "./sae-import-progress-dialog";

type SaeAccount = {
  id_cuba: string;
  banco: string | null;
  numero_cuenta: string | null;
  receptor_bank: string | null;
  is_active?: boolean;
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
  const [isPurgingWispro, setIsPurgingWispro] = useState(false);
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [catalog, setCatalog] = useState<SaeAccount[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [importProgress, setImportProgress] = useState<SaeImportProgress | null>(null);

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
    if (!currentAgent || !isAdmin || isSaving) return;
    setIsSaving(true);
    try {
      const response = await fetch("/api/crm/integrations/sae", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: currentAgent.id, action: "preview_accounts" }),
      });
      const payload = (await response.json()) as {
        error?: string;
        sae_accounts?: { error?: string | null; accounts?: SaeAccount[] };
      };
      if (!response.ok) throw new Error(payload.error || "No se pudieron importar las cuentas");
      if (payload.sae_accounts?.error) throw new Error(payload.sae_accounts.error);
      const nextCatalog = payload.sae_accounts?.accounts || [];
      setCatalog(nextCatalog);
      setSelectedIds(nextCatalog.filter((account) => account.is_active).map((account) => account.id_cuba));
      setIsPickerOpen(true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudieron importar las cuentas");
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleAccount = (id: string, checked: boolean) => {
    setSelectedIds((current) =>
      checked ? [...new Set([...current, id])] : current.filter((item) => item !== id),
    );
  };

  const handleConfirmAccounts = async () => {
    if (!currentAgent || !isAdmin || isSaving) return;
    setIsSaving(true);
    try {
      const response = await fetch("/api/crm/integrations/sae", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent_id: currentAgent.id,
          action: "activate_accounts",
          active_ids: selectedIds,
        }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "No se pudieron activar las cuentas");
      toast.success(
        selectedIds.length
          ? `Quedaron activas ${selectedIds.length} cuentas.`
          : "No quedó ninguna cuenta activa.",
      );
      setIsPickerOpen(false);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudieron activar las cuentas");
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
    setImportProgress(emptySaeImportProgress());
    let cursor: string | null = "start";
    let runId: string | null = null;
    let attempts = 0;
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    try {
      for (;;) {
        let response: Response;
        try {
          response = await fetch("/api/crm/clients/directory-sync", {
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
        } catch (error) {
          if (attempts >= 2) throw error;
          attempts += 1;
          setImportProgress((current) =>
            current
              ? { ...current, notice: `La página no respondió. Reintento ${attempts} de 2…` }
              : current,
          );
          await wait(1000 * attempts);
          continue;
        }

        const payload = (await response.json()) as {
          error?: string;
          runId?: string;
          cursor?: string | null;
          page?: number;
          done?: boolean;
          total?: number | null;
          phase?: "list" | "phones";
          counts?: Partial<SaeImportProgress["counts"]>;
          errors?: { message?: string }[];
          logs?: { status?: "ok" | "error" | "skipped"; message?: string }[];
        };
        if (!response.ok) {
          const message = payload.error || "No se pudo importar";
          if (response.status < 500 || attempts >= 2) throw new Error(message);
          attempts += 1;
          setImportProgress((current) =>
            current
              ? { ...current, notice: `${message} Reintento ${attempts} de 2…` }
              : current,
          );
          await wait(1000 * attempts);
          continue;
        }

        attempts = 0;
        runId = payload.runId || runId;
        cursor = payload.cursor ?? null;
        const counts = { ...emptySaeImportCounts(), ...payload.counts };
        const errors = (payload.errors || [])
          .map((item) => String(item.message || "").trim())
          .filter(Boolean)
          .slice(-5);
        const pageLogs = (payload.logs || [])
          .map((item) => ({
            status: item.status === "error" || item.status === "skipped" ? item.status : "ok",
            message: String(item.message || "").trim(),
          }))
          .filter((item) => item.message) as SaeImportProgress["logs"];
        const finished = Boolean(payload.done || !cursor);
        const progress = `${counts.created} nuevos, ${counts.updated} actualizados, ${counts.linkedByPhone} por teléfono, ${counts.cedulaOnly} solo cédula, ${counts.conflicts} conflictos`;
        setImportProgress((current) => ({
          phase: payload.phase === "phones" ? "phones" : "list",
          page: payload.page || 0,
          total: payload.total ?? current?.total ?? null,
          counts,
          errors,
          logs: [...(current?.logs || []), ...pageLogs],
          done: finished,
          error: null,
          notice: null,
        }));
        if (finished) {
          toast.success(`Importación lista. ${progress}.`);
          break;
        }
        if ((payload.page || 0) >= 2000) {
          throw new Error(
            "SAE siguió devolviendo páginas después de 2000. Se detuvo la importación.",
          );
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "No se pudo importar";
      setImportProgress((current) =>
        current
          ? { ...current, error: message, notice: null }
          : { ...emptySaeImportProgress(), error: message },
      );
      toast.error(message);
    } finally {
      setIsImporting(false);
    }
  };

  const handlePurgeWispro = async () => {
    if (!currentAgent || !isAdmin || isPurgingWispro) return;
    setIsPurgingWispro(true);
    try {
      const response = await fetch("/api/crm/clients/purge-wispro", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: currentAgent.id }),
      });
      const payload = (await response.json()) as {
        error?: string;
        scanned?: number;
        updated?: number;
        preservedCedulas?: number;
        clearedWisproOnly?: number;
        clearedMigrated?: number;
      };
      if (!response.ok) {
        throw new Error(payload.error || "No se pudieron limpiar las fichas Wispro");
      }
      toast.success(
        `Wispro limpiado: ${payload.updated || 0} actualizados de ${payload.scanned || 0} escaneados` +
          (payload.preservedCedulas
            ? ` · ${payload.preservedCedulas} cédulas preservadas`
            : ""),
      );
      toast.message("Recarga el CRM si aún ves datos Wispro en conversaciones abiertas.");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "No se pudieron limpiar las fichas Wispro",
      );
    } finally {
      setIsPurgingWispro(false);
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
          El registro y la conciliación usan solo las cuentas que actives al importar.
        </p>
        <Button
          type="button"
          variant="outline"
          disabled={!isAdmin || isSaving || !integration?.has_credentials}
          onClick={() => void handleImportAccounts()}
          aria-label="Importar cuentas de SAE">
          {isSaving ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
          Importar cuentas
        </Button>
      </div>

      <Dialog open={isPickerOpen} onOpenChange={setIsPickerOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Activar cuentas de SAE</DialogTitle>
            <DialogDescription>
              Marca las cuentas que el bot puede usar al registrar un pago. Las demás quedan guardadas, pero inactivas.
            </DialogDescription>
          </DialogHeader>
          {catalog.length ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <p className={`text-xs ${CRM_SURFACES.textMuted}`}>
                  {selectedIds.length} de {catalog.length} seleccionadas
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setSelectedIds(
                      selectedIds.length === catalog.length
                        ? []
                        : catalog.map((account) => account.id_cuba),
                    )
                  }>
                  {selectedIds.length === catalog.length ? "Quitar todas" : "Seleccionar todas"}
                </Button>
              </div>
              <ul className="max-h-80 space-y-2 overflow-y-auto pr-1">
                {catalog.map((account) => {
                  const checked = selectedIds.includes(account.id_cuba);
                  const label = `${account.banco || account.receptor_bank || "Banco"} · ${account.numero_cuenta || "sin número"}`;
                  return (
                    <li key={account.id_cuba}>
                      <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border/70 px-3 py-2">
                        <Checkbox
                          checked={checked}
                          onCheckedChange={(value) => handleToggleAccount(account.id_cuba, value === true)}
                          aria-label={label}
                        />
                        <span className={`text-sm ${CRM_SURFACES.textPrimary}`}>{label}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <p className={`text-sm ${CRM_SURFACES.textMuted}`}>SAE no devolvió cuentas bancarias.</p>
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setIsPickerOpen(false)}>
              Cancelar
            </Button>
            <Button
              type="button"
              disabled={!catalog.length || isSaving}
              onClick={() => void handleConfirmAccounts()}>
              {isSaving ? "Guardando…" : "Activar seleccionadas"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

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

      {importProgress ? (
        <SaeImportProgressDialog
          open
          isRunning={isImporting}
          progress={importProgress}
          onOpenChange={(open) => {
            if (!open) setImportProgress(null);
          }}
        />
      ) : null}

      {isAdmin ? (
        <div className="mt-5 space-y-2">
          <p className={`text-sm ${CRM_SURFACES.textMuted}`}>
            Solo se importan los abonados cuya franquicia es {SAE_IMPORT_FRANCHISE}. Si SAE no
            trae ese nombre, o trae otra franquicia, el contrato no se guarda. La ventana de
            progreso sigue abierta hasta que SAE no devuelve más contratos de {SAE_IMPORT_FRANCHISE}.
            Si el teléfono coincide, se completa esa ficha de WhatsApp. Si SAE no trae número, el
            cliente queda identificado por su cédula.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={isImporting || isPurgingWispro}
              onClick={() => void handleImport()}
              aria-label={`Importar contratos de ${SAE_IMPORT_FRANCHISE}`}>
              {isImporting ? (
                <>
                  <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
                  Importando…
                </>
              ) : (
                `Importar contratos de ${SAE_IMPORT_FRANCHISE}`
              )}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={isPurgingWispro || isImporting}
              onClick={() => void handlePurgeWispro()}
              aria-label="Limpiar fichas Wispro de clientes">
              {isPurgingWispro ? (
                <>
                  <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
                  Limpiando…
                </>
              ) : (
                "Limpiar fichas Wispro"
              )}
            </Button>
          </div>
          <p className={`text-xs ${CRM_SURFACES.textMuted}`}>
            La limpieza quita wispro_id y envoicing; conserva WhatsApp, cédula y vínculos SAE.
          </p>
        </div>
      ) : null}
    </section>
  );
};
