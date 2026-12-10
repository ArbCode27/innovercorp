"use client";

import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  datetimeLocalToIso,
  isDatetimeRangeValid,
  toDatetimeLocalValue,
} from "@/lib/datetime-local";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import {
  editInstallationSchema,
  installationStatusLabels,
  TICKET_PRIORITIES,
  ticketPriorityLabels,
  type EditInstallationInput,
} from "../../_lib/installation-schema";
import { installationClient } from "../../_lib/installation-client";
import { EmployeePicker } from "../wispro/employee-picker";
import { InstallationFacadePhotosField } from "./installation-facade-photos-field";
import type { CrmInstallationOrder } from "@/lib/crm-installation-orders";
import type { WisproEmployee } from "@/lib/wispro-types";

interface InstallationEditDialogProps {
  order: CrmInstallationOrder | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (order: CrmInstallationOrder) => void;
  employees: WisproEmployee[];
}

export const InstallationEditDialog = ({
  order,
  open,
  onOpenChange,
  onSaved,
  employees,
}: InstallationEditDialogProps) => {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [facadeUrls, setFacadeUrls] = useState<string[]>([]);

  const form = useForm<EditInstallationInput>({
    // Zod transforms (empty → null) diverge from RHF input types.
    resolver: zodResolver(editInstallationSchema) as never,
    defaultValues: {
      id: order?.id || "",
      contactName: order?.contactName || "",
      contactPhone: order?.contactPhone || "",
      contactDocument: order?.contactDocument || "",
      contactEmail: order?.contactEmail || "",
      addressText: order?.addressText || "",
      mapsUrl: order?.mapsUrl || "",
      city: order?.city || "",
      neighborhood: order?.neighborhood || "",
      title: order?.title || "Instalación nueva",
      description: order?.description || "",
      notes: order?.notes || "",
      priority: order?.priority || "medium",
      employeeId: order?.employeeId || null,
      windowStart: toDatetimeLocalValue(order?.windowStart),
      windowEnd: toDatetimeLocalValue(order?.windowEnd),
      status: order?.status || "open",
    },
  });

  useEffect(() => {
    if (!order || !open) return;
    form.reset({
      id: order.id,
      contactName: order.contactName || "",
      contactPhone: order.contactPhone || "",
      contactDocument: order.contactDocument || "",
      contactEmail: order.contactEmail || "",
      addressText: order.addressText || "",
      mapsUrl: order.mapsUrl || "",
      city: order.city || "",
      neighborhood: order.neighborhood || "",
      title: order.title || "Instalación nueva",
      description: order.description || "",
      notes: order.notes || "",
      priority: order.priority || "medium",
      employeeId: order.employeeId || null,
      windowStart: toDatetimeLocalValue(order.windowStart),
      windowEnd: toDatetimeLocalValue(order.windowEnd),
      status: order.status,
    });

    const existingUrls = (order.media || [])
      .map((item) => item.mediaUrl.trim())
      .filter(Boolean);
    setFacadeUrls(existingUrls);

    if (existingUrls.length) return;

    let cancelled = false;
    const loadDetail = async () => {
      try {
        const detail = await installationClient.getOrder(order.id);
        if (cancelled) return;
        setFacadeUrls(
          detail.media
            .map((item) => item.mediaUrl.trim())
            .filter(Boolean),
        );
      } catch {
        // Se puede subir una nueva foto si falla el detalle.
      }
    };
    void loadDetail();
    return () => {
      cancelled = true;
    };
  }, [form, open, order]);

  const currentPriority = form.watch("priority") || "medium";
  const currentStatus = form.watch("status") || "open";
  const currentEmployeeId = form.watch("employeeId") || "";

  if (!order) return null;

  const handleSubmit = async (values: EditInstallationInput) => {
    if (!isDatetimeRangeValid(values.windowStart, values.windowEnd)) {
      form.setError("windowEnd", {
        message: "El fin debe ser posterior al inicio",
      });
      return;
    }

    setIsSubmitting(true);
    try {
      const response = await installationClient.editOrder({
        ...values,
        windowStart: datetimeLocalToIso(values.windowStart),
        windowEnd: datetimeLocalToIso(values.windowEnd),
        media: facadeUrls.map((mediaUrl, sortOrder) => ({
          mediaUrl,
          mediaKind: "facade" as const,
          sortOrder,
        })),
      });
      if (response.order) {
        onSaved(response.order);
        toast.success("Orden actualizada correctamente.");
        onOpenChange(false);
      }
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudo actualizar la orden",
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92vh] flex-col overflow-hidden sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Editar instalación #{order.publicId}</DialogTitle>
          <DialogDescription>
            Actualiza contacto, ubicación, agenda, técnico y fotos.
          </DialogDescription>
        </DialogHeader>

        <form
          className="crm-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto pr-1"
          onSubmit={form.handleSubmit(handleSubmit)}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="edit-install-title">Título</Label>
              <Input id="edit-install-title" {...form.register("title")} />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="edit-install-contact">Contacto</Label>
              <Input
                id="edit-install-contact"
                {...form.register("contactName")}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-install-phone">Teléfono</Label>
              <Input id="edit-install-phone" {...form.register("contactPhone")} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-install-document">Cédula</Label>
              <Input
                id="edit-install-document"
                {...form.register("contactDocument")}
              />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="edit-install-address">Ubicación</Label>
              <Textarea
                id="edit-install-address"
                rows={2}
                {...form.register("addressText")}
              />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="edit-install-maps">Maps</Label>
              <Input id="edit-install-maps" {...form.register("mapsUrl")} />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="edit-install-description">Descripción</Label>
              <Textarea
                id="edit-install-description"
                rows={3}
                {...form.register("description")}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Prioridad</Label>
              <Select
                value={currentPriority}
                onValueChange={(value) =>
                  form.setValue(
                    "priority",
                    value as (typeof TICKET_PRIORITIES)[number],
                    { shouldDirty: true },
                  )
                }>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TICKET_PRIORITIES.map((item) => (
                    <SelectItem key={item} value={item}>
                      {ticketPriorityLabels[item]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Estado</Label>
              <Select
                value={currentStatus}
                onValueChange={(value) =>
                  form.setValue(
                    "status",
                    value as EditInstallationInput["status"],
                    { shouldDirty: true },
                  )
                }>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(
                    Object.keys(installationStatusLabels) as Array<
                      keyof typeof installationStatusLabels
                    >
                  ).map((item) => (
                    <SelectItem key={item} value={item}>
                      {installationStatusLabels[item]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label>Técnico</Label>
              <EmployeePicker
                employees={employees}
                value={currentEmployeeId}
                onChange={(next) =>
                  form.setValue("employeeId", next || null, {
                    shouldDirty: true,
                  })
                }
                disabled={isSubmitting}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-install-start">Inicio</Label>
              <Input
                id="edit-install-start"
                type="datetime-local"
                {...form.register("windowStart")}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-install-end">Fin</Label>
              <Input
                id="edit-install-end"
                type="datetime-local"
                {...form.register("windowEnd")}
              />
              {form.formState.errors.windowEnd ? (
                <p className="text-xs text-rose-500">
                  {form.formState.errors.windowEnd.message}
                </p>
              ) : null}
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label>Fotos de fachada</Label>
              <InstallationFacadePhotosField
                urls={facadeUrls}
                disabled={isSubmitting}
                onChange={setFacadeUrls}
              />
              <p className={`text-xs ${CRM_SURFACES.textMuted}`}>
                Las fotos reemplazan el set actual al guardar.
              </p>
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSubmitting}>
              Cancelar
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? "Guardando..." : "Guardar cambios"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
