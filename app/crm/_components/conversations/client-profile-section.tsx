"use client";

import { useEffect, useState, type ReactNode } from "react";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import { CRM_STORAGE_KEY } from "../../_lib/constants";
import {
  formatClientDebt,
  getAccountTextClass,
} from "../../_lib/client-profile-utils";
import type { Client } from "../../_lib/types";
import { AvatarInitials } from "../shared/avatar-initials";
import { Button } from "@/components/ui/button";
import { digitsOnly, type SaeChatProfile as SaeProfile } from "@/lib/sae/contract";
import { ClientOriginBadge } from "../shared/client-origin-badge";
import { clientBillingOrigin } from "../../_lib/client-origin";
import { ClientOnusSection } from "./client-onus-section";

interface ClientProfileSectionProps {
  client: Client;
  onOpenSaeLink?: () => void;
  onUnlinkSae?: () => void;
  isUnlinkingSae?: boolean;
}

const fieldClass = "space-y-1";

const ProfileField = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) => (
  <div className={fieldClass}>
    <p className={`text-[11px] uppercase tracking-wide ${CRM_SURFACES.textLabel}`}>
      {label}
    </p>
    {children}
  </div>
);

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

export const ClientProfileSection = ({
  client,
  onOpenSaeLink,
  onUnlinkSae,
  isUnlinkingSae = false,
}: ClientProfileSectionProps) => {
  const origin = clientBillingOrigin(client);
  const isLinked = origin === "sae";
  const saeCedula = digitsOnly(client.cedula || "");
  const [saeProfile, setSaeProfile] = useState<SaeProfile | null>(null);
  const [saeMessage, setSaeMessage] = useState<string | null>(null);
  const [isLoadingSae, setIsLoadingSae] = useState(false);

  useEffect(() => {
    const agentId = readAgentId();
    if (!agentId || saeCedula.length < 4) {
      setSaeProfile(null);
      setSaeMessage(null);
      setIsLoadingSae(false);
      return;
    }

    const controller = new AbortController();
    const load = async () => {
      setIsLoadingSae(true);
      try {
        const response = await fetch(
          `/api/crm/sae/profile?cedula=${saeCedula}&agent_id=${agentId}`,
          { signal: controller.signal },
        );
        const payload = (await response.json()) as {
          connected?: boolean;
          profile?: SaeProfile | null;
          message?: string | null;
        };
        if (!response.ok || payload.connected === false) {
          setSaeProfile(null);
          setSaeMessage(null);
          return;
        }
        setSaeProfile(payload.profile || null);
        setSaeMessage(payload.message || null);
      } catch {
        if (!controller.signal.aborted) {
          setSaeProfile(null);
          setSaeMessage(null);
        }
      } finally {
        if (!controller.signal.aborted) setIsLoadingSae(false);
      }
    };

    void load();
    return () => controller.abort();
  }, [saeCedula, client.id]);

  const statusLabel =
    saeProfile?.status ||
    client.account ||
    (isLoadingSae ? "Consultando SAE…" : "—");
  const debtValue = saeProfile?.debt ?? null;
  const hasDebt = Boolean(saeProfile?.hasDebt);
  const planLabel = saeProfile?.plan || client.plan || "—";
  const locationLabel = saeProfile?.location || client.zone || null;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <AvatarInitials
          name={client.name}
          initials={client.initials}
          color={client.color || "#4f8ef7"}
          bg={client.bg || "rgba(79,142,247,.15)"}
          size="lg"
        />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <p className={`truncate text-sm font-semibold ${CRM_SURFACES.textPrimary}`}>
              {client.name}
            </p>
            <ClientOriginBadge client={client} />
          </div>
          {isLinked ? (
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {onOpenSaeLink ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-7 px-2 text-[11px]"
                  onClick={onOpenSaeLink}>
                  Cambiar vinculación
                </Button>
              ) : null}
              {onUnlinkSae ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-[11px] text-rose-600 hover:text-rose-700 dark:text-rose-300"
                  disabled={isUnlinkingSae}
                  onClick={onUnlinkSae}>
                  {isUnlinkingSae ? "Desvinculando..." : "Desvincular"}
                </Button>
              ) : null}
            </div>
          ) : onOpenSaeLink ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="mt-1 h-7 px-2 text-[11px]"
              onClick={onOpenSaeLink}>
              Vincular cliente SAE
            </Button>
          ) : null}
        </div>
      </div>

      {saeCedula ? (
        <ProfileField label="Cédula">
          <p className={`font-mono text-sm ${CRM_SURFACES.textSecondary}`}>
            {saeCedula}
          </p>
        </ProfileField>
      ) : null}

      {client.nro_contrato ? (
        <ProfileField label="Número de abonado">
          <p className={`font-mono text-sm ${CRM_SURFACES.textSecondary}`}>
            {client.nro_contrato}
          </p>
        </ProfileField>
      ) : null}

      <ProfileField label="Teléfono">
        <p className={`font-mono text-sm ${CRM_SURFACES.textSecondary}`}>
          {client.phone || client.whatsapp_id || "—"}
        </p>
      </ProfileField>

      {client.whatsapp_id && client.whatsapp_id !== client.phone ? (
        <ProfileField label="WhatsApp ID">
          <p className={`font-mono text-sm ${CRM_SURFACES.textSecondary}`}>
            {client.whatsapp_id}
          </p>
        </ProfileField>
      ) : null}

      {client.wa_name ? (
        <ProfileField label="Nombre en WhatsApp">
          <p className={`text-sm font-medium ${CRM_SURFACES.textPrimary}`}>
            {client.wa_name}
          </p>
        </ProfileField>
      ) : null}

      {locationLabel ? (
        <ProfileField label="Ubicación">
          <p className={`text-sm ${CRM_SURFACES.textSecondary}`}>{locationLabel}</p>
        </ProfileField>
      ) : null}

      <ProfileField label="Zona">
        <p className={`text-sm font-medium ${CRM_SURFACES.textPrimary}`}>
          {saeProfile?.location || client.zone || "—"}
        </p>
      </ProfileField>

      <ProfileField label="Estado">
        <p
          className={`text-sm font-medium ${
            getAccountTextClass(client.account) || CRM_SURFACES.textPrimary
          }`}>
          {statusLabel}
        </p>
      </ProfileField>

      <ProfileField label="Deuda">
        <p
          className={`text-sm font-medium ${
            hasDebt
              ? "text-red-700 dark:text-red-300"
              : CRM_SURFACES.textPrimary
          }`}>
          {isLoadingSae && !saeProfile
            ? "Consultando SAE…"
            : hasDebt && debtValue != null && Number(debtValue) > 0
              ? formatClientDebt(Number(debtValue) || 0)
              : hasDebt
                ? "Factura pendiente"
                : saeMessage && !saeProfile
                  ? saeMessage
                  : saeProfile && saeProfile.balanceClear === false
                    ? "No confirmada"
                    : "Sin deuda"}
        </p>
      </ProfileField>

      <ProfileField label="Plan">
        <p className={`text-sm font-medium ${CRM_SURFACES.textPrimary}`}>
          {isLoadingSae && !saeProfile ? "Consultando SAE…" : planLabel}
        </p>
      </ProfileField>

      <ClientOnusSection clientId={client.id} />
    </div>
  );
};
