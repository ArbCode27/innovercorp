"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  formatPromiseRemaining,
  PROMISE_REASON_LABELS,
  promiseRemainingIsUrgent,
} from "@/lib/smartolt/coverage";
import { CRM_STORAGE_KEY } from "../../_lib/constants";
import { CRM_SURFACES } from "../../_lib/crm-theme";

type PromiseRow = {
  id: string;
  client_name: string | null;
  cedula: string | null;
  transaction_code: string | null;
  status: string;
  monthly_amount: number;
  paid_amount: number;
  onu_external_ids: string[];
  expires_at: string;
  skip_reason: string | null;
};

const STATUS_LABELS: Record<string, string> = {
  pending_enable: "Encolada",
  active: "Activa",
  partial: "Parcial",
  expired: "Vencida",
  kept_enabled: "Habilitada",
  failed: "Fallida",
  cancelled: "Cancelada",
};

const readAgentId = () => {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(CRM_STORAGE_KEY);
    if (!raw) return null;
    const id = Number((JSON.parse(raw) as { id?: number }).id);
    return Number.isInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
};

export const PaymentPromisesPanel = () => {
  const [rows, setRows] = useState<PromiseRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    const agentId = readAgentId();
    if (!agentId) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const response = await fetch(`/api/crm/smartolt/promises?agent_id=${agentId}`);
      const payload = (await response.json()) as { promises?: PromiseRow[]; error?: string };
      if (!response.ok) throw new Error(payload.error || "No se pudieron leer las promesas");
      setRows(payload.promises || []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudieron leer las promesas");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const handleRetry = async (promiseId: string) => {
    const agentId = readAgentId();
    if (!agentId) return;
    try {
      const response = await fetch("/api/crm/smartolt/promises", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: agentId, promise_id: promiseId }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "No se pudo reintentar");
      toast.success("Se reintentó la habilitación");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo reintentar");
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className={`text-sm ${CRM_SURFACES.textMuted}`}>
          Clientes con promesa de pago. El tiempo se cuenta desde la conciliación en SAE.
        </p>
        <Button type="button" variant="secondary" onClick={() => void load()} disabled={isLoading}>
          <RefreshCw className={`mr-2 size-4 ${isLoading ? "animate-spin" : ""}`} aria-hidden="true" />
          Actualizar
        </Button>
      </div>
      <div className="overflow-x-auto rounded-xl border">
        <Table className="min-w-[860px]">
          <TableHeader>
            <TableRow>
              <TableHead>Cliente</TableHead>
              <TableHead>Cédula</TableHead>
              <TableHead>ONUs</TableHead>
              <TableHead>Pago / mensualidad</TableHead>
              <TableHead>Referencia</TableHead>
              <TableHead>Tiempo restante</TableHead>
              <TableHead>Estado</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="h-24 text-center">
                  {isLoading ? "Cargando promesas…" : "No hay promesas de pago."}
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row) => {
                const remaining = formatPromiseRemaining(row.expires_at, now);
                const urgent = promiseRemainingIsUrgent(row.expires_at, now);
                const reason = row.skip_reason ? PROMISE_REASON_LABELS[row.skip_reason] || row.skip_reason : null;
                return (
                  <TableRow key={row.id}>
                    <TableCell className="font-medium">{row.client_name || "—"}</TableCell>
                    <TableCell className="font-mono text-xs">{row.cedula || "—"}</TableCell>
                    <TableCell className="max-w-[180px] truncate font-mono text-xs">
                      {row.onu_external_ids.length ? row.onu_external_ids.join(", ") : "—"}
                    </TableCell>
                    <TableCell>
                      {row.paid_amount.toFixed(2)} / {row.monthly_amount.toFixed(2)}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{row.transaction_code || "—"}</TableCell>
                    <TableCell className={urgent ? "font-medium text-amber-700 dark:text-amber-300" : undefined}>
                      {["active", "partial", "pending_enable"].includes(row.status) ? remaining : "—"}
                    </TableCell>
                    <TableCell>
                      <div className="space-y-1">
                        <p>{STATUS_LABELS[row.status] || row.status}</p>
                        {reason ? <p className={`text-xs ${CRM_SURFACES.textMuted}`}>{reason}</p> : null}
                        {row.status === "failed" ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 text-[11px]"
                            onClick={() => void handleRetry(row.id)}>
                            Reintentar
                          </Button>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
};
