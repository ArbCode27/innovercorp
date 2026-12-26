"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  Pencil,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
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
import {
  CLIENT_IDENTITY_SEARCH_PLACEHOLDER,
  clientRecordMatchesQuery,
} from "@/lib/crm-client-search";
import { ACCOUNT_STATUSES } from "../../_lib/constants";
import { clientBillingOrigin } from "../../_lib/client-origin";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import type { Client, ClientAccountStatus, Ticket } from "../../_lib/types";
import { useTableSelection } from "../../_hooks/use-table-selection";
import { AvatarInitials } from "../shared/avatar-initials";
import { BulkActionsBar } from "../shared/bulk-actions-bar";
import { ClientOriginBadge } from "../shared/client-origin-badge";
import { StatusBadge } from "../shared/status-badge";
import {
  headerSelectState,
  TableSelectCheckbox,
} from "../shared/table-select-checkbox";
import { AccountStatusBadge } from "./account-status-badge";

const PAGE_SIZES = [15, 25, 50, 100] as const;
const NONE = "__none__";

type AccountFilter = "all" | ClientAccountStatus | typeof NONE;
type OriginFilter = "all" | "sae" | "sin_ficha";

interface ClientsTableProps {
  clients: Client[];
  tickets: Ticket[];
  onView: (client: Client) => void;
  onEdit: (client: Client) => void;
  onDelete: (client: Client) => Promise<void>;
  onBulkDelete: (
    clients: Client[],
  ) => Promise<{ succeeded: number; failed: number; succeededIds: number[] }>;
}

const readError = (error: unknown) => {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    const message = String((error as { message?: unknown }).message || "").trim();
    if (message) return message;
  }
  return "No se pudo eliminar el cliente";
};

export const ClientsTable = ({
  clients,
  tickets,
  onView,
  onEdit,
  onDelete,
  onBulkDelete,
}: ClientsTableProps) => {
  const [search, setSearch] = useState("");
  const [accountFilter, setAccountFilter] = useState<AccountFilter>("all");
  const [sucursalFilter, setSucursalFilter] = useState("all");
  const [originFilter, setOriginFilter] = useState<OriginFilter>("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<(typeof PAGE_SIZES)[number]>(25);
  const [pendingDelete, setPendingDelete] = useState<Client | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isBulkDeleteOpen, setIsBulkDeleteOpen] = useState(false);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);

  const sucursales = useMemo(() => {
    const names = new Set<string>();
    for (const client of clients) {
      const name = client.franquicia?.trim();
      if (name) names.add(name);
    }
    return [...names].sort((left, right) => left.localeCompare(right, "es"));
  }, [clients]);

  const openTicketsByClient = useMemo(() => {
    const counts = new Map<number, number>();
    for (const ticket of tickets) {
      if (ticket.status === "Resuelto") continue;
      counts.set(ticket.client_id, (counts.get(ticket.client_id) || 0) + 1);
    }
    return counts;
  }, [tickets]);

  const filtered = useMemo(() => {
    return clients.filter((client) => {
      if (accountFilter === NONE && client.account) return false;
      if (accountFilter !== "all" && accountFilter !== NONE && client.account !== accountFilter) {
        return false;
      }

      const sucursal = client.franquicia?.trim() || "";
      if (sucursalFilter === NONE && sucursal) return false;
      if (sucursalFilter !== "all" && sucursalFilter !== NONE && sucursal !== sucursalFilter) {
        return false;
      }

      const origin = clientBillingOrigin(client);
      if (originFilter !== "all" && origin !== originFilter) return false;

      return clientRecordMatchesQuery(client, search, [
        client.plan,
        client.zone,
        client.franquicia,
      ]);
    });
  }, [accountFilter, clients, originFilter, search, sucursalFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageStart = (currentPage - 1) * pageSize;
  const pageRows = filtered.slice(pageStart, pageStart + pageSize);
  const pageClientIds = useMemo(() => pageRows.map((client) => client.id), [pageRows]);
  const selection = useTableSelection(pageClientIds);
  const selectedClients = useMemo(
    () => clients.filter((client) => selection.selectedIds.includes(client.id)),
    [clients, selection.selectedIds],
  );

  useEffect(() => {
    setPage(1);
    selection.clear();
  }, [search, accountFilter, sucursalFilter, originFilter, pageSize]);
  const rangeFrom = filtered.length === 0 ? 0 : pageStart + 1;
  const rangeTo = Math.min(pageStart + pageSize, filtered.length);
  const hasFilters = Boolean(
    search || accountFilter !== "all" || sucursalFilter !== "all" || originFilter !== "all",
  );

  const handleClearFilters = () => {
    setSearch("");
    setAccountFilter("all");
    setSucursalFilter("all");
    setOriginFilter("all");
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    setIsDeleting(true);
    try {
      await onDelete(pendingDelete);
      selection.removeIds([pendingDelete.id]);
      setPendingDelete(null);
    } catch (error) {
      toast.error(readError(error));
    } finally {
      setIsDeleting(false);
    }
  };

  const handleConfirmBulkDelete = async () => {
    if (!selectedClients.length) return;
    setIsBulkDeleting(true);
    try {
      const result = await onBulkDelete(selectedClients);
      if (result.succeeded) selection.clear();
      setIsBulkDeleteOpen(false);
    } catch (error) {
      toast.error(readError(error));
    } finally {
      setIsBulkDeleting(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className={`rounded-2xl p-4 ${CRM_SURFACES.elevated}`}>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          <div className="space-y-1.5 md:col-span-2 xl:col-span-1">
            <Label htmlFor="clients-search">Buscar</Label>
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id="clients-search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={`${CLIENT_IDENTITY_SEARCH_PLACEHOLDER}, teléfono o zona`}
                className="pr-9 pl-9"
                aria-label="Buscar clientes"
              />
              {search ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="absolute top-1/2 right-2 -translate-y-1/2"
                  onClick={() => setSearch("")}
                  aria-label="Limpiar búsqueda">
                  <X aria-hidden="true" />
                </Button>
              ) : null}
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Estado</Label>
            <Select
              value={accountFilter}
              onValueChange={(value) => setAccountFilter(value as AccountFilter)}>
              <SelectTrigger className="w-full" aria-label="Filtrar por estado">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos</SelectItem>
                {ACCOUNT_STATUSES.map((status) => (
                  <SelectItem key={status} value={status}>
                    {status}
                  </SelectItem>
                ))}
                <SelectItem value={NONE}>Sin estado</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Sucursal</Label>
            <Select value={sucursalFilter} onValueChange={setSucursalFilter}>
              <SelectTrigger className="w-full" aria-label="Filtrar por sucursal">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todas</SelectItem>
                <SelectItem value={NONE}>Sin sucursal</SelectItem>
                {sucursales.map((name) => (
                  <SelectItem key={name} value={name}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Origen</Label>
            <Select
              value={originFilter}
              onValueChange={(value) => setOriginFilter(value as OriginFilter)}>
              <SelectTrigger className="w-full" aria-label="Filtrar por origen">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos</SelectItem>
                <SelectItem value="sae">SAE</SelectItem>
                <SelectItem value="sin_ficha">Sin ficha</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <p className={`text-xs ${CRM_SURFACES.textMuted}`} aria-live="polite">
            {hasFilters
              ? `${filtered.length} de ${clients.length} clientes`
              : `${clients.length} clientes`}
          </p>
          {hasFilters ? (
            <Button type="button" variant="ghost" size="sm" onClick={handleClearFilters}>
              Limpiar filtros
            </Button>
          ) : null}
        </div>
      </div>

      <BulkActionsBar
        selectedCount={selection.selectedIds.length}
        noun={
          selection.selectedIds.length === 1
            ? "cliente seleccionado"
            : "clientes seleccionados"
        }
        disabled={isBulkDeleting}
        onClear={selection.clear}>
        <Button
          type="button"
          size="sm"
          variant="destructive"
          disabled={isBulkDeleting}
          onClick={() => setIsBulkDeleteOpen(true)}>
          <Trash2 className="size-3.5" aria-hidden="true" />
          Eliminar seleccionados
        </Button>
      </BulkActionsBar>

      <Card className="overflow-hidden py-0">
        <Table className="min-w-[1080px]">
          <caption className="sr-only">Listado de clientes</caption>
          <TableHeader>
            <TableRow className={`${CRM_SURFACES.border} hover:bg-transparent`}>
              <TableHead className="w-10">
                <TableSelectCheckbox
                  checked={headerSelectState(selection.allSelected, selection.someSelected)}
                  onCheckedChange={selection.toggleAll}
                  disabled={!pageRows.length}
                  label="Seleccionar todos los clientes de esta página"
                />
              </TableHead>
              <TableHead className={CRM_SURFACES.textMuted}>Cliente</TableHead>
              <TableHead className={CRM_SURFACES.textMuted}>Origen</TableHead>
              <TableHead className={CRM_SURFACES.textMuted}>Teléfono</TableHead>
              <TableHead className={CRM_SURFACES.textMuted}>Sucursal</TableHead>
              <TableHead className={CRM_SURFACES.textMuted}>Plan</TableHead>
              <TableHead className={CRM_SURFACES.textMuted}>Zona</TableHead>
              <TableHead className={CRM_SURFACES.textMuted}>Estado</TableHead>
              <TableHead className={CRM_SURFACES.textMuted}>Tickets</TableHead>
              <TableHead className={`text-right ${CRM_SURFACES.textMuted}`}>Acciones</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {pageRows.length ? (
              pageRows.map((client) => {
                const openTickets = openTicketsByClient.get(client.id) || 0;
                const sucursal = client.franquicia?.trim();
                const isSelected = selection.isSelected(client.id);

                return (
                  <TableRow
                    key={client.id}
                    data-state={isSelected ? "selected" : undefined}
                    className={`${CRM_SURFACES.border} ${CRM_SURFACES.hover} ${
                      isSelected ? "bg-crm-accent/10 dark:bg-crm-accent/15" : ""
                    }`}>
                    <TableCell>
                      <TableSelectCheckbox
                        checked={isSelected}
                        onCheckedChange={() => selection.toggle(client.id)}
                        label={`Seleccionar ${client.name}`}
                      />
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <AvatarInitials
                          name={client.name}
                          initials={client.initials}
                          color={client.color}
                          bg={client.bg}
                          size="sm"
                        />
                        <span className={`max-w-[180px] truncate font-medium ${CRM_SURFACES.textPrimary}`}>
                          {client.name}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell>
                      <ClientOriginBadge client={client} />
                    </TableCell>
                    <TableCell className={`font-mono text-xs ${CRM_SURFACES.textMuted}`}>
                      {client.phone || "—"}
                    </TableCell>
                    <TableCell className={CRM_SURFACES.textSecondary}>
                      {sucursal || "Sin sucursal"}
                    </TableCell>
                    <TableCell className={`max-w-[140px] truncate ${CRM_SURFACES.textSecondary}`}>
                      {client.plan || "—"}
                    </TableCell>
                    <TableCell
                      className={`max-w-[240px] truncate ${CRM_SURFACES.textMuted}`}
                      title={client.zone || undefined}>
                      {client.zone || "—"}
                    </TableCell>
                    <TableCell>
                      <AccountStatusBadge account={client.account} />
                    </TableCell>
                    <TableCell>
                      {openTickets ? (
                        <StatusBadge
                          status={`${openTickets} abierto${openTickets > 1 ? "s" : ""}`}
                        />
                      ) : (
                        <span className={`text-xs ${CRM_SURFACES.textMuted}`}>Sin abiertos</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => onView(client)}
                          aria-label={`Ver ${client.name}`}>
                          <Eye aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => onEdit(client)}
                          aria-label={`Editar ${client.name}`}>
                          <Pencil aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="text-destructive hover:text-destructive"
                          onClick={() => setPendingDelete(client)}
                          aria-label={`Eliminar ${client.name}`}>
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            ) : (
              <TableRow className={CRM_SURFACES.border}>
                <TableCell colSpan={10} className={`h-24 text-center ${CRM_SURFACES.textMuted}`}>
                  {clients.length
                    ? "Ningún cliente coincide con la búsqueda o los filtros."
                    : "Sin clientes aún."}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        <div className={`flex flex-col gap-3 border-t px-4 py-3 sm:flex-row sm:items-center sm:justify-between ${CRM_SURFACES.border}`}>
          <p className={`text-xs ${CRM_SURFACES.textMuted}`}>
            Mostrando {rangeFrom}–{rangeTo} de {filtered.length}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={String(pageSize)}
              onValueChange={(value) => setPageSize(Number(value) as (typeof PAGE_SIZES)[number])}>
              <SelectTrigger className="w-[110px]" aria-label="Clientes por página">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PAGE_SIZES.map((size) => (
                  <SelectItem key={size} value={String(size)}>
                    {size} / pág.
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={currentPage <= 1}
              onClick={() => setPage(currentPage - 1)}
              aria-label="Página anterior">
              <ChevronLeft aria-hidden="true" />
              Anterior
            </Button>
            <span className={`min-w-24 text-center text-xs ${CRM_SURFACES.textSecondary}`}>
              Página {currentPage} de {totalPages}
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={currentPage >= totalPages}
              onClick={() => setPage(currentPage + 1)}
              aria-label="Página siguiente">
              Siguiente
              <ChevronRight aria-hidden="true" />
            </Button>
          </div>
        </div>
      </Card>

      <AlertDialog
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => {
          if (!open && !isDeleting) setPendingDelete(null);
        }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Eliminar cliente</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDelete
                ? `Se eliminará a ${pendingDelete.name} de la base de suscriptores. Esta acción no se puede deshacer.`
                : "Se eliminará el cliente."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={isDeleting}
              onClick={(event) => {
                event.preventDefault();
                void handleConfirmDelete();
              }}>
              {isDeleting ? "Eliminando…" : "Eliminar"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={isBulkDeleteOpen}
        onOpenChange={(open) => {
          if (!open && !isBulkDeleting) setIsBulkDeleteOpen(false);
        }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Eliminar {selectedClients.length}{" "}
              {selectedClients.length === 1 ? "cliente" : "clientes"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              Se eliminarán los clientes seleccionados de la base de suscriptores.
              Esta acción no se puede deshacer. Los que tengan conversaciones, pagos
              u otros registros asociados se conservarán.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isBulkDeleting}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={isBulkDeleting}
              onClick={(event) => {
                event.preventDefault();
                void handleConfirmBulkDelete();
              }}>
              {isBulkDeleting ? "Eliminando…" : "Eliminar seleccionados"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};
