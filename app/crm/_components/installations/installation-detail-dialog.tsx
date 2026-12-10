"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ExternalLink, Pencil } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import { installationClient } from "../../_lib/installation-client";
import { installationStatusLabels } from "../../_lib/installation-schema";
import { formatCrmDate } from "../../_lib/formatters";
import { resolveMapsUrl } from "@/lib/maps-link";
import { PriorityBadge } from "../tickets/priority-badge";
import type { CrmInstallationOrder } from "@/lib/crm-installation-orders";

const formatWindow = (start: string | null, end: string | null) => {
  if (!start && !end) return null;
  if (start && end) return `${formatCrmDate(start)} – ${formatCrmDate(end)}`;
  return formatCrmDate(start || end);
};

const DetailField = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) => (
  <div>
    <p
      className={`text-[11px] font-medium uppercase tracking-wide ${CRM_SURFACES.textMuted}`}>
      {label}
    </p>
    <div className={`mt-0.5 text-sm ${CRM_SURFACES.textPrimary}`}>{children}</div>
  </div>
);

type InstallationDetailDialogProps = {
  order: CrmInstallationOrder | null;
  onOpenChange: (open: boolean) => void;
  onEdit?: (order: CrmInstallationOrder) => void;
};

export const InstallationDetailDialog = ({
  order,
  onOpenChange,
  onEdit,
}: InstallationDetailDialogProps) => {
  const [detail, setDetail] = useState<CrmInstallationOrder | null>(order);

  useEffect(() => {
    if (!order) {
      setDetail(null);
      return;
    }

    setDetail(order);
    let cancelled = false;

    const loadDetail = async () => {
      try {
        const next = await installationClient.getOrder(order.id);
        if (!cancelled) setDetail(next);
      } catch {
        if (!cancelled) setDetail(order);
      }
    };

    void loadDetail();
    return () => {
      cancelled = true;
    };
  }, [order]);

  const mapsUrl = detail
    ? resolveMapsUrl({
        mapsUrl: detail.mapsUrl,
        latitude: detail.latitude,
        longitude: detail.longitude,
      })
    : null;
  const windowLabel = detail
    ? formatWindow(detail.windowStart, detail.windowEnd)
    : null;
  const facadeUrls = (detail?.media || [])
    .filter((item) => item.mediaUrl.trim())
    .map((item) => item.mediaUrl);

  return (
    <Dialog
      open={Boolean(order)}
      onOpenChange={(open) => {
        if (!open) onOpenChange(false);
      }}>
      <DialogContent className="flex max-h-[90vh] flex-col overflow-hidden sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {detail ? `Instalación #${detail.publicId}` : "Instalación"}
          </DialogTitle>
          <DialogDescription>
            Detalle de la orden de instalación y fotos de fachada.
          </DialogDescription>
        </DialogHeader>

        {detail ? (
          <div className="crm-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
            <div className="flex flex-wrap items-center gap-2">
              <PriorityBadge priority={detail.priority} />
              <span className={`text-sm ${CRM_SURFACES.textMuted}`}>
                {installationStatusLabels[detail.status]}
              </span>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <DetailField label="Contacto">{detail.contactName || "—"}</DetailField>
              <DetailField label="Teléfono">
                {detail.contactPhone || "—"}
              </DetailField>
              <DetailField label="Cédula">
                {detail.contactDocument || "—"}
              </DetailField>
              <DetailField label="Técnico">
                {detail.employeeName || "Sin asignar"}
              </DetailField>
              <DetailField label="Ubicación">
                <div className="space-y-1">
                  <p>{detail.addressText || "—"}</p>
                  {mapsUrl ? (
                    <a
                      href={mapsUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs underline">
                      Abrir Maps
                      <ExternalLink className="size-3" />
                    </a>
                  ) : null}
                </div>
              </DetailField>
              <DetailField label="Agenda">{windowLabel || "—"}</DetailField>
              <DetailField label="Ciudad / sector">
                {[detail.city, detail.neighborhood].filter(Boolean).join(" · ") ||
                  "—"}
              </DetailField>
              <DetailField label="Creada">
                {detail.createdAt ? formatCrmDate(detail.createdAt) : "—"}
              </DetailField>
            </div>

            <DetailField label="Descripción">
              <p className="whitespace-pre-wrap">
                {detail.description?.trim() || "—"}
              </p>
            </DetailField>

            {facadeUrls.length > 0 ? (
              <div>
                <p
                  className={`mb-2 text-[11px] font-medium uppercase tracking-wide ${CRM_SURFACES.textMuted}`}>
                  Fotos de fachada
                </p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {facadeUrls.map((url) => (
                    <a
                      key={url}
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                      className="overflow-hidden rounded-lg border border-crm-border">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={url}
                        alt="Fachada de instalación"
                        className="aspect-video w-full object-cover"
                      />
                    </a>
                  ))}
                </div>
              </div>
            ) : null}

            {detail.resolutionObservation ? (
              <DetailField label="Cierre">
                <p className="whitespace-pre-wrap">
                  {detail.resolutionObservation}
                </p>
              </DetailField>
            ) : null}
          </div>
        ) : null}

        <DialogFooter>
          {detail && onEdit ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => onEdit(detail)}>
              <Pencil className="size-4" />
              Editar
            </Button>
          ) : null}
          <Button type="button" onClick={() => onOpenChange(false)}>
            Cerrar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
