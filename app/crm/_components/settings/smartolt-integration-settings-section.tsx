"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, RadioTower } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import type { Agent } from "../../_lib/types";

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

  useEffect(() => {
    void load();
  }, [load]);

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
    </section>
  );
};
