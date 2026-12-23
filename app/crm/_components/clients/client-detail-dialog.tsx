"use client";

import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import { CLIENT_ORIGIN_LABEL, clientBillingOrigin } from "../../_lib/client-origin";
import type { Client, Ticket } from "../../_lib/types";
import { AvatarInitials } from "../shared/avatar-initials";
import { StatusBadge } from "../shared/status-badge";
import { AccountStatusBadge } from "./account-status-badge";

interface ClientDetailDialogProps {
  client: Client | null;
  tickets: Ticket[];
  onOpenChange: (open: boolean) => void;
  onEdit: (client: Client) => void;
}

const formatDate = (value: string | null) => {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("es-VE", {
    dateStyle: "medium",
    timeStyle: "short",
  });
};

const DetailField = ({ label, value }: { label: string; value: string }) => (
  <div className="space-y-1">
    <p className={`text-[11px] uppercase tracking-wide ${CRM_SURFACES.textLabel}`}>{label}</p>
    <p className={`text-sm ${CRM_SURFACES.textPrimary}`}>{value}</p>
  </div>
);

export const ClientDetailDialog = ({
  client,
  tickets,
  onOpenChange,
  onEdit,
}: ClientDetailDialogProps) => {
  const openTickets = client
    ? tickets.filter((ticket) => ticket.client_id === client.id && ticket.status !== "Resuelto")
    : [];

  return (
    <Dialog open={Boolean(client)} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        {client ? (
          <>
            <DialogHeader>
              <DialogTitle>Ficha del cliente</DialogTitle>
              <DialogDescription>Datos de contacto, sucursal y estado de cuenta.</DialogDescription>
            </DialogHeader>
            <div className="flex items-center gap-3">
              <AvatarInitials
                name={client.name}
                initials={client.initials}
                color={client.color}
                bg={client.bg}
                size="lg"
              />
              <div className="min-w-0">
                <p className={`truncate text-base font-semibold ${CRM_SURFACES.textPrimary}`}>
                  {client.name}
                </p>
                <p className={`text-sm ${CRM_SURFACES.textMuted}`}>
                  {CLIENT_ORIGIN_LABEL[clientBillingOrigin(client)]}
                </p>
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <DetailField label="Teléfono" value={client.phone || client.whatsapp_id || "—"} />
              <DetailField label="Cédula" value={client.cedula || "—"} />
              <DetailField
                label="Número de abonado"
                value={client.nro_contrato || "—"}
              />
              <DetailField label="Sucursal" value={client.franquicia?.trim() || "Sin sucursal"} />
              <DetailField label="Plan" value={client.plan || "—"} />
              <div className="space-y-1">
                <p className={`text-[11px] uppercase tracking-wide ${CRM_SURFACES.textLabel}`}>
                  Estado
                </p>
                <AccountStatusBadge account={client.account} />
              </div>
              <DetailField label="Registrado" value={formatDate(client.created_at)} />
              <div className="space-y-1 sm:col-span-2">
                <p className={`text-[11px] uppercase tracking-wide ${CRM_SURFACES.textLabel}`}>Zona</p>
                <p className={`text-sm ${CRM_SURFACES.textPrimary}`}>{client.zone || "—"}</p>
              </div>
            </div>
            <div className="space-y-2">
              <p className={`text-[11px] uppercase tracking-wide ${CRM_SURFACES.textLabel}`}>
                Tickets abiertos
              </p>
              {openTickets.length ? (
                <ul className="space-y-2">
                  {openTickets.slice(0, 5).map((ticket) => (
                    <li key={ticket.id} className="flex items-center justify-between gap-3">
                      <span className={`truncate text-sm ${CRM_SURFACES.textSecondary}`}>
                        {ticket.type}
                      </span>
                      <StatusBadge status={ticket.status} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={`text-sm ${CRM_SURFACES.textMuted}`}>Sin tickets abiertos.</p>
              )}
            </div>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
                Cerrar
              </Button>
              <Button type="button" onClick={() => onEdit(client)}>
                <Pencil className="size-4" aria-hidden="true" />
                Editar
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
};
