"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PowerOff, RefreshCw, RotateCcw, Search, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  canDisablePaymentPromise,
  EXPIRED_PROMISE_LABEL,
  EXPIRED_PROMISE_MESSAGE,
  formatPromiseRemaining,
  PROMISE_REASON_LABELS,
  promiseRemainingIsUrgent,
} from "@/lib/smartolt/coverage";
import { CRM_STORAGE_KEY } from "../../_lib/constants";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import { PaymentsPagination } from "./payments-filters";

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

type PromiseAction = "retry" | "disable" | "delete";

type ConfirmAction = {
  row: PromiseRow;
  action: "disable" | "delete";
};

const PAGE_SIZE = 10;

const STATUS_LABELS: Record<string, string> = {
  pending_enable: "Encolada",
  active: "Activa",
  partial: "Parcial",
  expired: EXPIRED_PROMISE_LABEL,
  kept_enabled: "Habilitada",
  failed: "Fallida",
  cancelled: "Cancelada",
};

const STATUS_BADGE: Record<
  string,
  "info" | "success" | "warning" | "destructive" | "secondary" | "outline"
> = {
  pending_enable: "info",
  active: "success",
  partial: "warning",
  expired: "warning",
  kept_enabled: "success",
  failed: "destructive",
  cancelled: "secondary",
};

const OPEN_REMAINING = ["active", "partial", "pending_enable", "failed"];

const moneyFormat = new Intl.NumberFormat("es-VE", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const foldText = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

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

const clientLabel = (row: PromiseRow) => row.client_name || row.cedula || "este cliente";

interface PaymentPromisesPanelProps {
  initialStatusFilter?: string;
  onPromisesChanged?: () => void;
}

export const PaymentPromisesPanel = ({
  initialStatusFilter = "all",
  onPromisesChanged,
}: PaymentPromisesPanelProps) => {
  const [rows, setRows] = useState<PromiseRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState(initialStatusFilter);
  const [page, setPage] = useState(1);
  const [actingId, setActingId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const actingRef = useRef(false);

  const load = useCallback(async (mode: "initial" | "refresh" = "initial") => {
    const agentId = readAgentId();
    if (!agentId) {
      setIsLoading(false);
      return;
    }
    if (mode === "refresh") setIsRefreshing(true);
    else setIsLoading(true);
    try {
      const response = await fetch(`/api/crm/smartolt/promises?agent_id=${agentId}`);
      const payload = (await response.json()) as { promises?: PromiseRow[]; error?: string };
      if (!response.ok) throw new Error(payload.error || "No se pudieron leer las promesas");
      setRows(payload.promises || []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudieron leer las promesas");
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setStatusFilter(initialStatusFilter);
  }, [initialStatusFilter]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    setPage(1);
  }, [searchTerm, statusFilter]);

  const filteredRows = useMemo(() => {
    const query = foldText(searchTerm.trim());
    return rows.filter((row) => {
      if (statusFilter !== "all" && row.status !== statusFilter) return false;
      if (!query) return true;
      const haystack = foldText(
        [row.client_name, row.cedula, row.transaction_code, ...row.onu_external_ids]
          .filter(Boolean)
          .join(" "),
      );
      return haystack.includes(query);
    });
  }, [rows, searchTerm, statusFilter]);

  const pageCount = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const pageRows = filteredRows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const hasFilters = searchTerm.trim().length > 0 || statusFilter !== "all";

  const handleClearFilters = () => {
    setSearchTerm("");
    setStatusFilter("all");
  };

  const runAction = async (row: PromiseRow, action: PromiseAction) => {
    const agentId = readAgentId();
    if (!agentId || actingRef.current) return;
    actingRef.current = true;
    setActingId(row.id);
    try {
      const response = await fetch("/api/crm/smartolt/promises", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent_id: agentId,
          promise_id: row.id,
          action,
        }),
      });
      const payload = (await response.json()) as { error?: string; onuDisabled?: boolean };
      if (!response.ok) throw new Error(payload.error || "No se pudo completar la acción");

      if (action === "retry") toast.success("Se reintentó la habilitación");
      else if (action === "disable") {
        toast.success(payload.onuDisabled ? "Servicio inhabilitado" : "Promesa cancelada");
      } else {
        toast.success("Promesa eliminada");
      }
      setConfirmAction(null);
      await load("refresh");
      onPromisesChanged?.();
    } catch (error) {
      const fallback =
        action === "disable"
          ? "No se pudo inhabilitar"
          : action === "delete"
            ? "No se pudo eliminar"
            : "No se pudo reintentar";
      toast.error(error instanceof Error ? error.message : fallback);
    } finally {
      actingRef.current = false;
      setActingId(null);
    }
  };

  const handleConfirmAction = () => {
    if (!confirmAction) return;
    void runAction(confirmAction.row, confirmAction.action);
  };

  const confirmLabel = confirmAction ? clientLabel(confirmAction.row) : "";

  return (
    <div className="space-y-4">
      <div className={`rounded-2xl p-4 ${CRM_SURFACES.elevated}`}>
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="relative min-w-0 flex-1">
            <label htmlFor="promise-client-search" className="sr-only">
              Buscar cliente
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              id="promise-client-search"
              value={searchTerm}
              onChange={(event) => setSearchTerm(event.target.value)}
              placeholder="Buscar cliente, cédula o referencia"
              className={`h-10 pl-9 ${searchTerm ? "pr-9" : ""}`}
            />
            {searchTerm ? (
              <button
                type="button"
                onClick={() => setSearchTerm("")}
                className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer rounded-full p-0.5 text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                aria-label="Limpiar búsqueda">
                <X className="size-4" aria-hidden="true" />
              </button>
            ) : null}
          </div>

          <div className="w-full lg:w-52">
            <label htmlFor="promise-status-filter" className="sr-only">
              Filtrar por estado
            </label>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger id="promise-status-filter" className="h-10 w-full" aria-label="Filtrar por estado">
                <SelectValue placeholder="Estado" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos los estados</SelectItem>
                {Object.entries(STATUS_LABELS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center justify-between gap-3 lg:ml-auto">
            <p className={`text-xs ${CRM_SURFACES.textMuted}`}>
              {filteredRows.length} de {rows.length}{" "}
              {rows.length === 1 ? "promesa" : "promesas"}
            </p>
            <Button
              type="button"
              variant="secondary"
              onClick={() => void load("refresh")}
              disabled={isLoading || isRefreshing}
              aria-label="Actualizar promesas">
              <RefreshCw className={`size-4 ${isRefreshing ? "animate-spin" : ""}`} aria-hidden="true" />
              Actualizar
            </Button>
          </div>
        </div>
        {hasFilters ? (
          <div className="mt-3 flex justify-end">
            <Button type="button" variant="ghost" size="sm" onClick={handleClearFilters}>
              <X className="size-4" aria-hidden="true" />
              Limpiar filtros
            </Button>
          </div>
        ) : null}
      </div>

      <Card className="overflow-hidden py-0">
        <Table className="min-w-[1080px]">
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead className="pl-4">Cliente</TableHead>
              <TableHead>Cédula</TableHead>
              <TableHead>ONUs</TableHead>
              <TableHead>Pago / mensualidad</TableHead>
              <TableHead>Referencia</TableHead>
              <TableHead>Tiempo restante</TableHead>
              <TableHead>Estado</TableHead>
              <TableHead className="pr-4 text-right">Acciones</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {pageRows.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={8} className="h-28 text-center">
                  <p className="font-medium">
                    {isLoading
                      ? "Cargando promesas…"
                      : hasFilters
                        ? "Ningún cliente coincide con la búsqueda"
                        : "No hay promesas de pago"}
                  </p>
                  {hasFilters && !isLoading ? (
                    <Button
                      type="button"
                      variant="link"
                      className="mt-1"
                      onClick={handleClearFilters}>
                      Limpiar filtros
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            ) : (
              pageRows.map((row) => {
                const remaining = formatPromiseRemaining(row.expires_at, now);
                const urgent = promiseRemainingIsUrgent(row.expires_at, now);
                const expired = row.status === "expired";
                const reason = expired
                  ? EXPIRED_PROMISE_MESSAGE
                  : row.skip_reason
                    ? PROMISE_REASON_LABELS[row.skip_reason] || row.skip_reason
                    : null;
                const canDisable = canDisablePaymentPromise(row.status);
                const busy = actingId === row.id;
                const onuLabel = row.onu_external_ids.length
                  ? row.onu_external_ids.join(", ")
                  : "";

                return (
                  <TableRow
                    key={row.id}
                    data-state={busy ? "selected" : undefined}
                    className={expired ? "bg-amber-50 hover:bg-amber-100/80 dark:bg-amber-950/30 dark:hover:bg-amber-950/50" : undefined}>
                    <TableCell className="pl-4 font-medium">
                      <span className="block max-w-[220px] truncate">
                        {row.client_name || "Sin nombre"}
                      </span>
                    </TableCell>
                    <TableCell className="font-mono text-xs tracking-tight">
                      {row.cedula || "—"}
                    </TableCell>
                    <TableCell>
                      {row.onu_external_ids.length ? (
                        <span
                          className="inline-flex max-w-[180px] items-center gap-2"
                          title={onuLabel}>
                          <Badge variant="secondary">{row.onu_external_ids.length}</Badge>
                          <span className="truncate font-mono text-xs">{onuLabel}</span>
                        </span>
                      ) : (
                        <span className={`text-xs ${CRM_SURFACES.textMuted}`}>Sin ONU</span>
                      )}
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {moneyFormat.format(row.paid_amount)}
                      <span className={`mx-1 ${CRM_SURFACES.textMuted}`}>/</span>
                      {moneyFormat.format(row.monthly_amount)}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{row.transaction_code || "—"}</TableCell>
                    <TableCell>
                      {expired ? (
                        <span className="font-medium text-amber-700 dark:text-amber-300">Vencida</span>
                      ) : OPEN_REMAINING.includes(row.status) ? (
                        <span
                          className={
                            urgent
                              ? "font-medium text-amber-700 dark:text-amber-300"
                              : undefined
                          }>
                          {remaining}
                        </span>
                      ) : (
                        <span className={CRM_SURFACES.textMuted}>—</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="space-y-1">
                        <Badge variant={STATUS_BADGE[row.status] || "outline"}>
                          {STATUS_LABELS[row.status] || row.status}
                        </Badge>
                        {reason ? (
                          <p className={`max-w-[220px] text-xs ${CRM_SURFACES.textMuted}`}>{reason}</p>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="pr-4">
                      <div className="flex items-center justify-end gap-1.5">
                        {row.status === "failed" ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            aria-label={`Reintentar habilitación de ${clientLabel(row)}`}
                            onClick={() => void runAction(row, "retry")}>
                            <RotateCcw className="size-3.5" aria-hidden="true" />
                            Reintentar
                          </Button>
                        ) : null}
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span className="inline-flex">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={!canDisable || busy}
                                aria-label={`Inhabilitar servicio de ${clientLabel(row)}`}
                                onClick={() => setConfirmAction({ row, action: "disable" })}>
                                <PowerOff className="size-3.5" aria-hidden="true" />
                                Inhabilitar
                              </Button>
                            </span>
                          </TooltipTrigger>
                          <TooltipContent>
                            {canDisable
                              ? "Cortar el servicio y cancelar la promesa"
                              : "El servicio no está habilitado"}
                          </TooltipContent>
                        </Tooltip>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          className="text-destructive hover:text-destructive"
                          aria-label={`Eliminar promesa de ${clientLabel(row)}`}
                          onClick={() => setConfirmAction({ row, action: "delete" })}>
                          <Trash2 className="size-3.5" aria-hidden="true" />
                          Eliminar
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </Card>

      <PaymentsPagination
        page={safePage}
        pageSize={PAGE_SIZE}
        total={filteredRows.length}
        isLoading={isRefreshing || actingId !== null}
        onPageChange={setPage}
      />

      <AlertDialog
        open={confirmAction !== null}
        onOpenChange={(open) => {
          if (!open && !actingId) setConfirmAction(null);
        }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmAction?.action === "delete" ? "Eliminar promesa" : "Inhabilitar servicio"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmAction?.action === "delete"
                ? `Se eliminará la promesa de ${confirmLabel}. El servicio quedará como está ahora. Esta acción no se puede deshacer.`
                : `Se cortará el servicio de ${confirmLabel} y la promesa quedará cancelada.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={actingId !== null}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              disabled={actingId !== null}
              className={
                confirmAction?.action === "delete"
                  ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  : undefined
              }
              onClick={(event) => {
                event.preventDefault();
                handleConfirmAction();
              }}>
              {actingId
                ? confirmAction?.action === "delete"
                  ? "Eliminando…"
                  : "Inhabilitando…"
                : confirmAction?.action === "delete"
                  ? "Eliminar"
                  : "Inhabilitar"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};
