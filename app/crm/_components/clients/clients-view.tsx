"use client";

import { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Client, CreateClientInput, Ticket, UpdateClientInput } from "../../_lib/types";
import { ClientFormDialog } from "./client-form-dialog";
import { ClientDetailDialog } from "./client-detail-dialog";
import { ClientsStats } from "./clients-stats";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import { ClientsTable } from "./clients-table";

interface ClientsViewProps {
  clients: Client[];
  tickets: Ticket[];
  onCreateClient: (input: CreateClientInput) => Promise<void>;
  onUpdateClient: (clientId: number, input: UpdateClientInput) => Promise<void>;
  onDeleteClient: (client: Client) => Promise<void>;
  onBulkDeleteClients: (
    clients: Client[],
  ) => Promise<{ succeeded: number; failed: number; succeededIds: number[] }>;
}

export const ClientsView = ({
  clients,
  tickets,
  onCreateClient,
  onUpdateClient,
  onDeleteClient,
  onBulkDeleteClients,
}: ClientsViewProps) => {
  const [isCreating, setIsCreating] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [viewingId, setViewingId] = useState<number | null>(null);

  const editingClient = clients.find((client) => client.id === editingId) ?? null;
  const viewingClient = clients.find((client) => client.id === viewingId) ?? null;

  const sucursalOptions = useMemo(() => {
    const names = new Set<string>();
    for (const client of clients) {
      const name = client.franquicia?.trim();
      if (name) names.add(name);
    }
    return [...names].sort((left, right) => left.localeCompare(right, "es"));
  }, [clients]);

  const handleEdit = (client: Client) => {
    setViewingId(null);
    setIsCreating(false);
    setEditingId(client.id);
  };

  const handleDelete = async (client: Client) => {
    await onDeleteClient(client);
    if (viewingId === client.id) setViewingId(null);
    if (editingId === client.id) setEditingId(null);
  };

  const handleBulkDelete = async (selected: Client[]) => {
    const result = await onBulkDeleteClients(selected);
    if (viewingId && result.succeededIds.includes(viewingId)) {
      setViewingId(null);
    }
    if (editingId && result.succeededIds.includes(editingId)) {
      setEditingId(null);
    }
    return result;
  };

  return (
    <div className="crm-scrollbar min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className={`text-xl font-semibold md:text-2xl ${CRM_SURFACES.textPrimary}`}>Clientes</h2>
          <p className={`text-sm ${CRM_SURFACES.textMuted}`}>Base de datos de suscriptores</p>
        </div>
        <Button
          type="button"
          onClick={() => {
            setEditingId(null);
            setIsCreating(true);
          }}
          className="w-full sm:w-auto">
          <Plus className="mr-2 size-4" aria-hidden="true" />
          Nuevo cliente
        </Button>
      </div>
      <div className="space-y-5">
        <ClientsStats clients={clients} tickets={tickets} />
        <ClientsTable
          clients={clients}
          tickets={tickets}
          onView={(client) => setViewingId(client.id)}
          onEdit={handleEdit}
          onDelete={handleDelete}
          onBulkDelete={handleBulkDelete}
        />
      </div>
      <ClientDetailDialog
        client={viewingClient}
        tickets={tickets}
        onOpenChange={(open) => {
          if (!open) setViewingId(null);
        }}
        onEdit={handleEdit}
      />
      <ClientFormDialog
        open={isCreating || Boolean(editingClient)}
        mode={editingClient ? "edit" : "create"}
        client={editingClient}
        sucursalOptions={sucursalOptions}
        onOpenChange={(open) => {
          if (open) return;
          setIsCreating(false);
          setEditingId(null);
        }}
        onCreateClient={onCreateClient}
        onUpdateClient={onUpdateClient}
      />
    </div>
  );
};
