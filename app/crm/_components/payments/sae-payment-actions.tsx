"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  isFalseAlreadyRegisteredConciliado,
  readSaePaymentSnapshot,
} from "@/lib/sae/contract";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import type { CrmPayment } from "../../_lib/payments";

type SaeAccountOption = {
  id_cuba: string;
  banco: string;
  numero_cuenta: string;
};

interface SaePaymentActionsProps {
  payment: CrmPayment;
  agentId: number | null;
  onUpdated: (payment: CrmPayment) => void;
}

export const SaePaymentActions = ({
  payment,
  agentId,
  onUpdated,
}: SaePaymentActionsProps) => {
  const snapshot = readSaePaymentSnapshot(payment.receipt_metadata);
  const accountLine = [
    payment.receipt_metadata?.sae_banco,
    payment.receipt_metadata?.sae_numero_cuenta,
  ]
    .filter((value): value is string => typeof value === "string" && Boolean(value.trim()))
    .join(" · ");
  const falseConciliado = isFalseAlreadyRegisteredConciliado(payment.receipt_metadata);
  const canReconcileDirect = Boolean(snapshot.registro_at && snapshot.id_cuba);
  const needsReconcile = !snapshot.conciliado_at || falseConciliado;
  const blocked = payment.status === "RECHAZADO" || payment.status === "DUPLICADO";
  const [isWorking, setIsWorking] = useState(false);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [accounts, setAccounts] = useState<SaeAccountOption[]>([]);
  const [accountId, setAccountId] = useState("");
  const [isLoadingAccounts, setIsLoadingAccounts] = useState(false);
  const [accountsError, setAccountsError] = useState("");

  const applyResult = async (response: Response) => {
    const payload = (await response.json()) as {
      ok?: boolean;
      error?: string;
      payment?: CrmPayment;
      already_in_sae?: boolean;
    };
    if (payload.payment) onUpdated(payload.payment);
    if (!response.ok || payload.ok === false) {
      throw new Error(payload.error || "No se pudo actualizar SAE");
    }
    if (payload.already_in_sae) {
      toast.success("Ya estaba registrada en SAE");
      return;
    }
    const next = readSaePaymentSnapshot(payload.payment?.receipt_metadata);
    toast.success(next.label ? `SAE: ${next.label}` : "SAE actualizado");
  };

  const handleRegister = async () => {
    if (!agentId || isWorking) return;
    setIsWorking(true);
    try {
      const response = await fetch(`/api/crm/payments/${payment.id}/sae`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: agentId, action: "registrar" }),
      });
      await applyResult(response);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo registrar en SAE");
    } finally {
      setIsWorking(false);
    }
  };

  const handleOpenReconcile = async () => {
    if (!agentId) return;
    setIsDialogOpen(true);
    setIsLoadingAccounts(true);
    setAccountsError("");
    try {
      const response = await fetch(
        `/api/crm/sae/cuentas-bancarias?agent_id=${agentId}`,
      );
      const payload = (await response.json()) as {
        success?: boolean;
        data?: SaeAccountOption[];
        error?: string;
      };
      if (!response.ok) throw new Error(payload.error || "No se pudo cargar el catálogo");
      setAccounts(payload.data || []);
      setAccountId(payload.data?.[0]?.id_cuba || "");
    } catch (error) {
      setAccounts([]);
      setAccountsError(
        error instanceof Error ? error.message : "No se pudo cargar el catálogo",
      );
    } finally {
      setIsLoadingAccounts(false);
    }
  };

  const handleReconcileDirect = async () => {
    if (!agentId || !snapshot.id_cuba || isWorking) return;
    setIsWorking(true);
    try {
      const response = await fetch(`/api/crm/payments/${payment.id}/sae`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent_id: agentId,
          action: "conciliar",
          id_cuba: snapshot.id_cuba,
        }),
      });
      await applyResult(response);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo conciliar en SAE");
    } finally {
      setIsWorking(false);
    }
  };

  const handleReconcile = async () => {
    if (!agentId || !accountId || isWorking) return;
    setIsWorking(true);
    try {
      const response = await fetch(`/api/crm/payments/${payment.id}/sae`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent_id: agentId,
          action: "conciliar",
          id_cuba: accountId,
        }),
      });
      await applyResult(response);
      setIsDialogOpen(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo conciliar en SAE");
    } finally {
      setIsWorking(false);
    }
  };

  return (
    <div className="min-w-36 space-y-1.5">
      <p className={`text-xs font-medium ${CRM_SURFACES.textPrimary}`}>
        {snapshot.label || "Sin etapa"}
      </p>
      {accountLine ? (
        <p className={`text-[11px] ${CRM_SURFACES.textMuted}`}>{accountLine}</p>
      ) : null}
      {snapshot.error ? (
        <p className="line-clamp-2 text-[11px] text-amber-700 dark:text-amber-300" title={snapshot.error}>
          {snapshot.error}
        </p>
      ) : null}
      {agentId && !blocked ? (
        <div className="flex flex-wrap gap-1">
          {!snapshot.registro_at && needsReconcile ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2 text-[11px]"
              disabled={isWorking}
              onClick={() => void handleRegister()}
              aria-label="Registrar pago en SAE">
              {isWorking ? <Loader2 className="size-3 animate-spin" /> : null}
              Registrar
            </Button>
          ) : null}
          {needsReconcile ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="h-7 px-2 text-[11px]"
              disabled={isWorking}
              onClick={() =>
                void (canReconcileDirect ? handleReconcileDirect() : handleOpenReconcile())
              }
              aria-label="Conciliar pago en SAE">
              {falseConciliado ? "Reintentar conciliar" : "Conciliar"}
            </Button>
          ) : null}
        </div>
      ) : null}

      <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Conciliar en SAE</DialogTitle>
            <DialogDescription>
              Elige la cuenta del catálogo. Si el pago aún no está registrado, se envía con esta cuenta y después se concilia.
            </DialogDescription>
          </DialogHeader>
          {isLoadingAccounts ? (
            <p className={`text-sm ${CRM_SURFACES.textMuted}`}>Cargando cuentas…</p>
          ) : accountsError ? (
            <p className="text-sm text-red-600">{accountsError}</p>
          ) : (
            <div className="space-y-2">
              <Label htmlFor={`sae-account-${payment.id}`}>Cuenta SAE</Label>
              <Select value={accountId} onValueChange={setAccountId}>
                <SelectTrigger id={`sae-account-${payment.id}`} className="w-full" aria-label="Cuenta SAE">
                  <SelectValue placeholder="Elige una cuenta" />
                </SelectTrigger>
                <SelectContent>
                  {accounts.map((account) => (
                    <SelectItem key={account.id_cuba} value={account.id_cuba}>
                      {account.banco || "Banco"} · {account.numero_cuenta || account.id_cuba}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setIsDialogOpen(false)}>
              Cancelar
            </Button>
            <Button
              type="button"
              disabled={!accountId || isWorking || isLoadingAccounts}
              onClick={() => void handleReconcile()}>
              {isWorking ? "Conciliando…" : "Conciliar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
