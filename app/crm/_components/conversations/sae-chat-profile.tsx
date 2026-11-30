"use client";

import { useEffect, useState } from "react";
import { CRM_STORAGE_KEY } from "../../_lib/constants";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import { digitsOnly } from "@/lib/sae/contract";
import type { SaeChatProfile as SaeProfile } from "@/lib/sae/contract";

interface SaeChatProfileProps {
  cedula: string | null;
}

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

export const SaeChatProfile = ({ cedula }: SaeChatProfileProps) => {
  const digits = digitsOnly(cedula);
  const [profile, setProfile] = useState<SaeProfile | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const agentId = readAgentId();
    if (!agentId || digits.length < 4) {
      setProfile(null);
      setMessage(null);
      return;
    }

    const controller = new AbortController();
    const load = async () => {
      try {
        const response = await fetch(
          `/api/crm/sae/profile?cedula=${digits}&agent_id=${agentId}`,
          { signal: controller.signal },
        );
        const payload = (await response.json()) as {
          connected?: boolean;
          profile?: SaeProfile | null;
          message?: string | null;
        };
        if (!response.ok || payload.connected === false) {
          setProfile(null);
          setMessage(null);
          return;
        }
        setProfile(payload.profile || null);
        setMessage(payload.message || null);
      } catch {
        if (!controller.signal.aborted) {
          setProfile(null);
          setMessage(null);
        }
      }
    };

    void load();
    return () => controller.abort();
  }, [digits]);

  if (!profile && !message) return null;

  return (
    <div className="space-y-2 rounded-xl border border-border p-3">
      <p className={`text-[11px] font-semibold uppercase tracking-wide ${CRM_SURFACES.textLabel}`}>
        SAE Plus
      </p>
      {profile ? (
        <div className="space-y-1 text-sm">
          <p className={CRM_SURFACES.textSecondary}>Cédula {profile.cedula}</p>
          <p className={CRM_SURFACES.textSecondary}>{profile.phone || "Sin teléfono"}</p>
          <p className={CRM_SURFACES.textSecondary}>{profile.location || "Sin dirección"}</p>
          <p className={CRM_SURFACES.textPrimary}>{profile.status || "Sin estado"}</p>
          <p className={profile.hasDebt ? "text-red-700 dark:text-red-300" : CRM_SURFACES.textPrimary}>
            {profile.hasDebt ? `Deuda ${profile.debt}` : "Sin deuda"}
          </p>
          <p className={CRM_SURFACES.textPrimary}>{profile.plan || "Sin plan"}</p>
        </div>
      ) : (
        <p className={`text-sm ${CRM_SURFACES.textMuted}`}>{message}</p>
      )}
    </div>
  );
};
