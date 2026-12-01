"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  resolveSaeCollectionAccount,
  type SaeAccountCandidate,
  type SaeAssignableChannel,
} from "@/lib/sae/contract";
import { CRM_SURFACES } from "../../_lib/crm-theme";

export type SaeAccountOption = SaeAccountCandidate & {
  receptor_bank?: string | null;
};

interface SaeAccountSelectProps {
  id: string;
  agentId: number;
  value: string;
  onChange: (account: SaeAccountOption | null) => void;
  receiptBank?: string;
  seedLastDigits?: string;
  disabled?: boolean;
}

const accountLabel = (account: SaeAccountOption) => {
  const bank = account.receptor_bank || account.banco || "Banco";
  const number = account.numero_cuenta || account.id_cuba;
  return `${bank} · ${number}`;
};

export const SaeAccountSelect = ({
  id,
  agentId,
  value,
  onChange,
  receiptBank = "",
  seedLastDigits = "",
  disabled = false,
}: SaeAccountSelectProps) => {
  const [accounts, setAccounts] = useState<SaeAccountOption[]>([]);
  const [channelAccounts, setChannelAccounts] = useState<
    Partial<Record<SaeAssignableChannel, string>>
  >({});
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const touched = useRef(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    let cancelled = false;
    const loadAccounts = async () => {
      if (!Number.isInteger(agentId) || agentId <= 0) {
        setAccounts([]);
        setError("Sesión del CRM requerida");
        setIsLoading(false);
        return;
      }

      setIsLoading(true);
      setError("");
      try {
        const response = await fetch(
          `/api/crm/sae/cuentas-bancarias?agent_id=${agentId}`,
        );
        const payload = (await response.json()) as {
          error?: string;
          data?: SaeAccountOption[];
          channel_accounts?: Partial<Record<SaeAssignableChannel, string>>;
        };
        if (!response.ok) throw new Error(payload.error || "No se pudieron cargar las cuentas");
        if (cancelled) return;
        setAccounts(payload.data || []);
        setChannelAccounts(payload.channel_accounts || {});
      } catch (loadError) {
        if (cancelled) return;
        setAccounts([]);
        setError(loadError instanceof Error ? loadError.message : "No se pudieron cargar las cuentas");
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };
    void loadAccounts();
    return () => {
      cancelled = true;
    };
  }, [agentId]);

  useEffect(() => {
    touched.current = false;
  }, [receiptBank]);

  useEffect(() => {
    if (touched.current || !accounts.length) return;
    const current = accounts.find((account) => account.id_cuba === value);
    if (
      current &&
      (!receiptBank.trim() ||
        resolveSaeCollectionAccount({
          receiptBank,
          lastDigits: "",
          accounts: [current],
          channelAccounts,
        }).account)
    ) {
      return;
    }

    const resolved = resolveSaeCollectionAccount({
      receiptBank,
      lastDigits: seedLastDigits,
      accounts,
      channelAccounts,
    });
    if (resolved.account?.id_cuba === value) return;
    onChangeRef.current(resolved.reason === "ok" ? resolved.account : null);
  }, [accounts, channelAccounts, receiptBank, seedLastDigits, value]);

  const handleChange = (nextId: string) => {
    touched.current = true;
    onChange(accounts.find((account) => account.id_cuba === nextId) || null);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="text-xs font-medium">
        Cuenta SAE
      </Label>
      {isLoading ? (
        <p className={`flex items-center gap-2 text-xs ${CRM_SURFACES.textMuted}`}>
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          Cargando cuentas activas…
        </p>
      ) : (
        <Select value={value || undefined} onValueChange={handleChange} disabled={disabled || !accounts.length}>
          <SelectTrigger id={id} className="w-full" aria-label="Cuenta SAE">
            <SelectValue placeholder={accounts.length ? "Elige la cuenta que recibe el pago" : "No hay cuentas activas"} />
          </SelectTrigger>
          <SelectContent>
            {accounts.map((account) => (
              <SelectItem key={account.id_cuba} value={account.id_cuba}>
                {accountLabel(account)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {error ? <p className="text-[11px] text-amber-700 dark:text-amber-300">{error}</p> : null}
      {!isLoading && !error && !accounts.length ? (
        <p className="text-[11px] text-amber-700 dark:text-amber-300">
          Activa una cuenta en Ajustes, en la importación de SAE.
        </p>
      ) : null}
    </div>
  );
};
