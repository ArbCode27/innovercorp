"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Eye,
  ExternalLink,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  UserRoundPen,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import { DEFAULT_INSTALLATION_STATUS_FILTER } from "../../_lib/installation-schema";
import { clientRecordMatchesQuery } from "@/lib/crm-client-search";
import { installationClient } from "../../_lib/installation-client";
import type { Client } from "../../_lib/types";
import { EmployeePicker } from "../wispro/employee-picker";
import {
  DEFAULT_TICKET_STATUS_FILTER,
  TicketFilters,
} from "../tickets/ticket-filters";
import { PriorityBadge } from "../tickets/priority-badge";
import { InstallationCreateDialog } from "./installation-create-dialog";
import { InstallationDetailDialog } from "./installation-detail-dialog";
import { InstallationEditDialog } from "./installation-edit-dialog";
import { InstallationFinalizeDialog } from "./installation-finalize-dialog";
import type { CrmInstallationOrder } from "@/lib/crm-installation-orders";
import type { WisproEmployee } from "@/lib/wispro-types";
import { resolveMapsUrl } from "@/lib/maps-link";
import { formatCrmDate } from "../../_lib/formatters";

const isOpenOrder = (order: CrmInstallationOrder) =>
  order.status === "open" || order.status === "scheduled";

const orderMapsUrl = (order: CrmInstallationOrder) =>
  resolveMapsUrl({
    mapsUrl: order.mapsUrl,
    latitude: order.latitude,
    longitude: order.longitude,
  });

const InstallationLocationCell = ({
  order,
}: {
  order: CrmInstallationOrder;
}) => {
  const address = order.addressText?.trim() || null;
  const mapsUrl = orderMapsUrl(order);

  if (!address && !mapsUrl) {
    return <span className={CRM_SURFACES.textMuted}>—</span>;
  }

  return (
    <div className="max-w-[240px] space-y-0.5">
      {address ? (
        <p className="line-clamp-2" title={address}>
          {address}
        </p>
      ) : null}
      {mapsUrl ? (
        <a
          href={mapsUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-xs underline"
          aria-label={`Abrir Maps de ${order.contactName || "la instalación"}`}>
          Maps
          <ExternalLink className="size-3" />
        </a>
      ) : null}
    </div>
  );
};

interface InstallationsPanelProps {
  clients?: Client[];
}

export const InstallationsPanel = ({ clients = [] }: InstallationsPanelProps) => {
  const [orders, setOrders] = useState<CrmInstallationOrder[]>([]);
  const [employees, setEmployees] = useState<WisproEmployee[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [finalizeOrder, setFinalizeOrder] =
    useState<CrmInstallationOrder | null>(null);
  const [reassignOrder, setReassignOrder] =
    useState<CrmInstallationOrder | null>(null);
  const [editingOrder, setEditingOrder] =
    useState<CrmInstallationOrder | null>(null);
  const [deletingOrder, setDeletingOrder] =
    useState<CrmInstallationOrder | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [detailOrder, setDetailOrder] = useState<CrmInstallationOrder | null>(
    null,
  );
  const [reassignEmployeeId, setReassignEmployeeId] = useState("");
  const [isCreateOpen, setIsCreateOpen] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isBulkReassignOpen, setIsBulkReassignOpen] = useState(false);
  const [bulkEmployeeId, setBulkEmployeeId] = useState("");
  const [isBulkDeleteOpen, setIsBulkDeleteOpen] = useState(false);
  const [isBulkProcessing, setIsBulkProcessing] = useState(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState(
    DEFAULT_INSTALLATION_STATUS_FILTER,
  );
  const [priorityFilter, setPriorityFilter] = useState("all");
  const [employeeFilter, setEmployeeFilter] = useState("all");
  const [sortOrder, setSortOrder] = useState<"desc" | "asc">("desc");
  const clientsById = useMemo(() => {
    const map = new Map<number, Client>();
    for (const client of clients) map.set(client.id, client);
    return map;
  }, [clients]);

  const loadOrders = useCallback(async () => {
    setIsLoading(true);
    try {
      const next = await installationClient.listOrders();
      setOrders(next);
      setError(null);
    } catch (loadError) {
      const message =
        loadError instanceof Error
          ? loadError.message
          : "No se pudieron cargar las órdenes de instalación";
      setError(message);
      toast.error(message);
    } finally {
      setIsLoading(false);
    }
  }, []);

  const loadEmployees = useCallback(async () => {
    if (employees.length) return employees;
    const next = await installationClient.loadEmployees();
    setEmployees(next);
    return next;
  }, [employees.length]);

  useEffect(() => {
    void loadOrders();
    void loadEmployees();
  }, [loadOrders, loadEmployees]);

  const replaceOrder = (next: CrmInstallationOrder) => {
    setOrders((current) =>
      current.map((order) => (order.id === next.id ? next : order)),
    );
  };

  const handleSavedEdit = (next: CrmInstallationOrder) => {
    replaceOrder(next);
    if (detailOrder?.id === next.id) setDetailOrder(next);
  };

  const handleOpenEdit = async (order: CrmInstallationOrder) => {
    setEditingOrder(order);
    try {
      await loadEmployees();
    } catch {
      // El picker puede quedar vacío si falla el catálogo.
    }
  };

  const handleOpenReassign = async (order: CrmInstallationOrder) => {
    setReassignOrder(order);
    setReassignEmployeeId(order.employeeId || "");
    try {
      await loadEmployees();
    } catch (loadError) {
      toast.error(
        loadError instanceof Error
          ? loadError.message
          : "No se cargaron los técnicos",
      );
    }
  };

  const handleReassign = async () => {
    if (!reassignOrder || !reassignEmployeeId) return;
    setBusyOrderId(reassignOrder.id);
    try {
      const result = await installationClient.manageOrder({
        action: "reassign",
        id: reassignOrder.id,
        employeeId: reassignEmployeeId,
      });
      if (result.order) {
        replaceOrder(result.order);
        toast.success("Técnico reasignado.");
      }
      setReassignOrder(null);
    } catch (reassignError) {
      toast.error(
        reassignError instanceof Error
          ? reassignError.message
          : "No se pudo reasignar",
      );
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleDelete = async () => {
    if (!deletingOrder) return;
    setIsDeleting(true);
    try {
      await installationClient.deleteOrder(deletingOrder.id);
      setOrders((current) =>
        current.filter((order) => order.id !== deletingOrder.id),
      );
      toast.success("Orden eliminada.");
      setDeletingOrder(null);
    } catch (deleteError) {
      toast.error(
        deleteError instanceof Error
          ? deleteError.message
          : "No se pudo eliminar la orden",
      );
    } finally {
      setIsDeleting(false);
    }
  };

  const handleFinalized = (next: CrmInstallationOrder) => {
    replaceOrder(next);
  };

  const handleCreated = (next: CrmInstallationOrder) => {
    setOrders((current) => [next, ...current]);
  };

  const handleResetFilters = () => {
    setSearchQuery("");
    setStatusFilter(DEFAULT_TICKET_STATUS_FILTER);
    setPriorityFilter("all");
    setEmployeeFilter("all");
  };

  const handleToggleSort = () => {
    setSortOrder((current) => (current === "desc" ? "asc" : "desc"));
  };

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = {
      all: orders.length,
      open: 0,
      scheduled: 0,
      done: 0,
      cancelled: 0,
    };
    for (const order of orders) {
      counts[order.status] = (counts[order.status] || 0) + 1;
    }
    return counts;
  }, [orders]);

  const filteredOrders = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return orders
      .filter((order) => {
        if (statusFilter !== "all" && order.status !== statusFilter) {
          return false;
        }
        if (priorityFilter !== "all" && order.priority !== priorityFilter) {
          return false;
        }
        if (employeeFilter === "unassigned" && order.employeeId) return false;
        if (
          employeeFilter !== "all" &&
          employeeFilter !== "unassigned" &&
          order.employeeId !== employeeFilter
        ) {
          return false;
        }
        if (!query) return true;
        const linked = order.crmClientId
          ? clientsById.get(order.crmClientId)
          : undefined;
        return clientRecordMatchesQuery(
          {
            name: linked?.name || order.contactName,
            cedula: linked?.cedula || order.contactDocument,
            nro_contrato: linked?.nro_contrato,
            sae_abonado_id: linked?.sae_abonado_id,
            phone: linked?.phone || order.contactPhone,
            whatsapp_id: linked?.whatsapp_id,
          },
          searchQuery,
          [
            String(order.publicId),
            order.addressText,
            order.employeeName,
            order.title,
            order.description,
          ],
        );
      })
      .sort((left, right) => {
        const leftTime = left.createdAt
          ? new Date(left.createdAt).getTime()
          : 0;
        const rightTime = right.createdAt
          ? new Date(right.createdAt).getTime()
          : 0;
        return sortOrder === "desc"
          ? rightTime - leftTime
          : leftTime - rightTime;
      });
  }, [
    clientsById,
    employeeFilter,
    orders,
    priorityFilter,
    searchQuery,
    sortOrder,
    statusFilter,
  ]);

  useEffect(() => {
    const validIds = new Set(orders.map((order) => order.id));
    setSelectedIds((current) => {
      const next = new Set(
        Array.from(current).filter((id) => validIds.has(id)),
      );
      return next.size === current.size ? current : next;
    });
  }, [orders]);

  const allFilteredSelected =
    filteredOrders.length > 0 &&
    filteredOrders.every((order) => selectedIds.has(order.id));
  const someFilteredSelected =
    !allFilteredSelected &&
    filteredOrders.some((order) => selectedIds.has(order.id));

  const handleToggleSelectAll = () => {
    if (allFilteredSelected) {
      setSelectedIds((current) => {
        const next = new Set(current);
        for (const order of filteredOrders) next.delete(order.id);
        return next;
      });
      return;
    }
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const order of filteredOrders) next.add(order.id);
      return next;
    });
  };

  const handleToggleSelectRow = (id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleClearSelection = () => setSelectedIds(new Set());

  const handleOpenBulkReassign = async () => {
    setIsBulkReassignOpen(true);
    setBulkEmployeeId("");
    try {
      await loadEmployees();
    } catch (loadError) {
      toast.error(
        loadError instanceof Error
          ? loadError.message
          : "No se cargaron los técnicos",
      );
    }
  };

  const handleBulkReassign = async () => {
    if (!bulkEmployeeId || selectedIds.size === 0) return;
    setIsBulkProcessing(true);
    try {
      const { succeeded, failed } = await installationClient.bulkReassignOrders(
        Array.from(selectedIds),
        bulkEmployeeId,
      );
      await loadOrders();
      handleClearSelection();
      setIsBulkReassignOpen(false);
      toast.success(
        failed
          ? `${succeeded} reasignadas, ${failed} fallaron.`
          : `${succeeded} órdenes reasignadas correctamente.`,
      );
    } catch (bulkError) {
      toast.error(
        bulkError instanceof Error
          ? bulkError.message
          : "No se pudieron reasignar las órdenes",
      );
    } finally {
      setIsBulkProcessing(false);
    }
  };

  const handleBulkDelete = async () => {
    if (selectedIds.size === 0) return;
    setIsBulkProcessing(true);
    try {
      const { succeeded, failed } = await installationClient.bulkDeleteOrders(
        Array.from(selectedIds),
      );
      await loadOrders();
      handleClearSelection();
      setIsBulkDeleteOpen(false);
      toast.success(
        failed
          ? `${succeeded} eliminadas, ${failed} fallaron.`
          : `${succeeded} órdenes eliminadas correctamente.`,
      );
    } catch (bulkError) {
      toast.error(
        bulkError instanceof Error
          ? bulkError.message
          : "No se pudieron eliminar las órdenes",
      );
    } finally {
      setIsBulkProcessing(false);
    }
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2
            className={`text-xl font-semibold md:text-2xl ${CRM_SURFACES.textPrimary}`}>
            Instalaciones
          </h2>
          <p className={`text-sm ${CRM_SURFACES.textMuted}`}>
            Órdenes de instalación para prospectos, sin cliente previo.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            onClick={() => setIsCreateOpen(true)}
            className="w-full sm:w-auto">
            <Plus className="size-3.5" />
            Nueva instalación
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => void loadOrders()}
            disabled={isLoading}
            className="w-full sm:w-auto">
            <RefreshCw
              className={`size-3.5 ${isLoading ? "animate-spin" : ""}`}
            />
            {isLoading ? "Actualizando..." : "Actualizar"}
          </Button>
        </div>
      </div>

      <TicketFilters
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        statusFilter={statusFilter}
        onStatusChange={setStatusFilter}
        priorityFilter={priorityFilter}
        onPriorityChange={setPriorityFilter}
        employeeFilter={employeeFilter}
        onEmployeeChange={setEmployeeFilter}
        employees={employees}
        totalCount={orders.length}
        filteredCount={filteredOrders.length}
        statusCounts={statusCounts}
        onReset={handleResetFilters}
      />

      {error ? (
        <p className="rounded-2xl border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-500/40 dark:bg-red-950/40 dark:text-red-100">
          {error}
        </p>
      ) : null}

      {selectedIds.size > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-crm-accent/30 bg-crm-accent/10 p-3 text-sm dark:border-crm-accent/20 dark:bg-crm-accent/10">
          <div className="flex items-center gap-2">
            <span className="flex size-6 items-center justify-center rounded-full bg-crm-accent text-xs font-bold text-crm-accent-foreground">
              {selectedIds.size}
            </span>
            <span className={`font-medium ${CRM_SURFACES.textPrimary}`}>
              {selectedIds.size === 1
                ? "1 orden seleccionada"
                : `${selectedIds.size} órdenes seleccionadas`}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleClearSelection}
              className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground">
              <X className="mr-1 size-3" />
              Deseleccionar
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void handleOpenBulkReassign()}
              className="gap-1.5"
              disabled={isBulkProcessing}>
              <UserRoundPen className="size-3.5" />
              Reasignar ({selectedIds.size})
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => setIsBulkDeleteOpen(true)}
              className="gap-1.5"
              disabled={isBulkProcessing}>
              <Trash2 className="size-3.5" />
              Eliminar ({selectedIds.size})
            </Button>
          </div>
        </div>
      ) : null}

      <Card className="overflow-hidden py-0">
        <div className="overflow-x-auto">
          <Table className="min-w-[980px]">
            <TableHeader>
              <TableRow
                className={`${CRM_SURFACES.border} hover:bg-transparent`}>
                <TableHead className="w-12 px-3 text-center">
                  <Checkbox
                    checked={
                      allFilteredSelected
                        ? true
                        : someFilteredSelected
                          ? "indeterminate"
                          : false
                    }
                    onCheckedChange={handleToggleSelectAll}
                    aria-label="Seleccionar o deseleccionar todas las órdenes visibles"
                  />
                </TableHead>
                <TableHead className={CRM_SURFACES.textMuted}>#</TableHead>
                <TableHead className={CRM_SURFACES.textMuted}>
                  Prioridad
                </TableHead>
                <TableHead className={CRM_SURFACES.textMuted}>
                  Contacto
                </TableHead>
                <TableHead className={CRM_SURFACES.textMuted}>
                  Técnico
                </TableHead>
                <TableHead className={CRM_SURFACES.textMuted}>
                  Ubicación
                </TableHead>
                <TableHead className={CRM_SURFACES.textMuted}>
                  Fachada
                </TableHead>
                <TableHead className={CRM_SURFACES.textMuted}>
                  <button
                    type="button"
                    onClick={handleToggleSort}
                    className="inline-flex items-center gap-1 font-medium hover:text-slate-900 dark:hover:text-slate-100"
                    aria-label={`Ordenar por fecha de creación ${
                      sortOrder === "desc" ? "ascendente" : "descendente"
                    }`}>
                    <span>Creado</span>
                    {sortOrder === "desc" ? (
                      <ArrowDown className="size-3.5" />
                    ) : (
                      <ArrowUp className="size-3.5" />
                    )}
                  </button>
                </TableHead>
                <TableHead className={CRM_SURFACES.textMuted}>
                  Acciones
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredOrders.length ? (
                filteredOrders.map((order) => {
                  const open = isOpenOrder(order);
                  const busy = busyOrderId === order.id;
                  const isSelected = selectedIds.has(order.id);
                  return (
                    <TableRow
                      key={order.id}
                      data-state={isSelected ? "selected" : undefined}
                      className={`${CRM_SURFACES.border} ${CRM_SURFACES.hover} ${
                        isSelected
                          ? "bg-crm-accent/10 dark:bg-crm-accent/15"
                          : ""
                      }`}>
                      <TableCell className="w-12 px-3 text-center">
                        <Checkbox
                          checked={isSelected}
                          onCheckedChange={() =>
                            handleToggleSelectRow(order.id)
                          }
                          aria-label={`Seleccionar instalación #${order.publicId}`}
                        />
                      </TableCell>
                      <TableCell
                        className={`font-mono text-sm ${CRM_SURFACES.textPrimary}`}>
                        #{order.publicId}
                      </TableCell>
                      <TableCell>
                        <PriorityBadge priority={order.priority} />
                      </TableCell>
                      <TableCell className={CRM_SURFACES.textSecondary}>
                        <p className="font-medium">
                          {order.contactName || "—"}
                        </p>
                        <p className={`text-[11px] ${CRM_SURFACES.textMuted}`}>
                          {order.contactPhone || "sin teléfono"}
                        </p>
                      </TableCell>
                      <TableCell className={CRM_SURFACES.textSecondary}>
                        <p>{order.employeeName || "sin asignar"}</p>
                      </TableCell>
                      <TableCell className={CRM_SURFACES.textSecondary}>
                        <InstallationLocationCell order={order} />
                      </TableCell>
                      <TableCell className={CRM_SURFACES.textSecondary}>
                        {order.hasFacade ? "Sí" : "—"}
                      </TableCell>
                      <TableCell
                        className={`text-xs ${CRM_SURFACES.textMuted}`}>
                        {formatCrmDate(order.createdAt)}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            aria-label={`Ver detalle de instalación #${order.publicId}`}
                            onClick={() => setDetailOrder(order)}>
                            <Eye className="size-3.5" />
                            Detalle
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            aria-label={`Editar instalación #${order.publicId}`}
                            onClick={() => void handleOpenEdit(order)}>
                            <Pencil className="size-3.5" />
                            Editar
                          </Button>
                          {open ? (
                            <>
                              <Button
                                type="button"
                                variant="success"
                                size="sm"
                                disabled={busy}
                                aria-label={`Finalizar instalación #${order.publicId}`}
                                onClick={() => setFinalizeOrder(order)}>
                                <CheckCircle2 className="size-3.5" />
                                Finalizar
                              </Button>
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                disabled={busy}
                                aria-label={`Reasignar instalación #${order.publicId}`}
                                onClick={() => void handleOpenReassign(order)}>
                                <UserRoundPen className="size-3.5" />
                                Reasignar
                              </Button>
                            </>
                          ) : null}
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            className="text-red-600 hover:bg-red-50 hover:text-red-700 dark:text-red-400 dark:hover:bg-red-950/40 dark:hover:text-red-300"
                            aria-label={`Eliminar instalación #${order.publicId}`}
                            onClick={() => setDeletingOrder(order)}>
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })
              ) : (
                <TableRow className={CRM_SURFACES.border}>
                  <TableCell
                    colSpan={9}
                    className={`h-24 text-center ${CRM_SURFACES.textMuted}`}>
                    {isLoading
                      ? "Cargando instalaciones..."
                      : orders.length === 0
                        ? "Todavía no hay órdenes. Crea una con Nueva instalación."
                        : "No se encontraron órdenes con los filtros aplicados."}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </Card>

      <InstallationCreateDialog
        open={isCreateOpen}
        onOpenChange={setIsCreateOpen}
        employees={employees}
        onCreated={handleCreated}
      />

      <InstallationFinalizeDialog
        order={finalizeOrder}
        open={Boolean(finalizeOrder)}
        onOpenChange={(open) => {
          if (!open) setFinalizeOrder(null);
        }}
        onFinalized={handleFinalized}
      />

      <Dialog
        open={Boolean(reassignOrder)}
        onOpenChange={(open) => {
          if (!open) setReassignOrder(null);
        }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reasignar técnico</DialogTitle>
            <DialogDescription>
              La orden #{reassignOrder?.publicId} quedará asignada al técnico
              elegido.
            </DialogDescription>
          </DialogHeader>
          <div className="mt-4">
            <EmployeePicker
              employees={employees}
              value={reassignEmployeeId}
              onChange={setReassignEmployeeId}
              disabled={Boolean(busyOrderId)}
            />
          </div>
          <DialogFooter className="mt-4 gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setReassignOrder(null)}
              disabled={Boolean(busyOrderId)}>
              Cancelar
            </Button>
            <Button
              type="button"
              onClick={() => void handleReassign()}
              disabled={Boolean(busyOrderId) || !reassignEmployeeId}>
              {busyOrderId ? "Reasignando..." : "Reasignar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <InstallationEditDialog
        order={editingOrder}
        open={Boolean(editingOrder)}
        onOpenChange={(open) => {
          if (!open) setEditingOrder(null);
        }}
        onSaved={handleSavedEdit}
        employees={employees}
      />

      <InstallationDetailDialog
        order={detailOrder}
        onOpenChange={(open) => {
          if (!open) setDetailOrder(null);
        }}
        onEdit={(order) => {
          setDetailOrder(null);
          void handleOpenEdit(order);
        }}
      />

      <AlertDialog
        open={Boolean(deletingOrder)}
        onOpenChange={(open) => {
          if (!open) setDeletingOrder(null);
        }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Eliminar orden de instalación</AlertDialogTitle>
            <AlertDialogDescription>
              Se eliminará la orden #{deletingOrder?.publicId} de{" "}
              {deletingOrder?.contactName}. Esta acción no se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault();
                void handleDelete();
              }}
              disabled={isDeleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {isDeleting ? "Eliminando..." : "Eliminar"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={isBulkReassignOpen} onOpenChange={setIsBulkReassignOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reasignar órdenes seleccionadas</DialogTitle>
            <DialogDescription>
              Se reasignarán <strong>{selectedIds.size} órdenes</strong> al
              técnico elegido.
            </DialogDescription>
          </DialogHeader>
          <div className="mt-4">
            <EmployeePicker
              employees={employees}
              value={bulkEmployeeId}
              onChange={setBulkEmployeeId}
              disabled={isBulkProcessing}
            />
          </div>
          <DialogFooter className="mt-4 gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setIsBulkReassignOpen(false)}
              disabled={isBulkProcessing}>
              Cancelar
            </Button>
            <Button
              type="button"
              onClick={() => void handleBulkReassign()}
              disabled={isBulkProcessing || !bulkEmployeeId}>
              {isBulkProcessing ? "Reasignando..." : "Reasignar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={isBulkDeleteOpen} onOpenChange={setIsBulkDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Eliminar {selectedIds.size}{" "}
              {selectedIds.size === 1 ? "orden" : "órdenes"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Se eliminarán {selectedIds.size} órdenes seleccionadas. Esta
              acción no se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isBulkProcessing}>
              Cancelar
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault();
                void handleBulkDelete();
              }}
              disabled={isBulkProcessing}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {isBulkProcessing
                ? "Eliminando..."
                : `Eliminar ${selectedIds.size} órdenes`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
};
