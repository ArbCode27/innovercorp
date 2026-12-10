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
} from "@/lib/datetime-local";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import {
  createInstallationSchema,
  TICKET_PRIORITIES,
  ticketPriorityLabels,
  type CreateInstallationInput,
} from "../../_lib/installation-schema";
import { installationClient } from "../../_lib/installation-client";
import { EmployeePicker } from "../wispro/employee-picker";
import { InstallationFacadePhotosField } from "./installation-facade-photos-field";
import type { CrmInstallationOrder } from "@/lib/crm-installation-orders";
import type { WisproEmployee } from "@/lib/wispro-types";

interface InstallationCreateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employees: WisproEmployee[];
  onCreated: (order: CrmInstallationOrder) => void;
}

const EMPTY_VALUES: CreateInstallationInput = {
  contactName: "",
  contactPhone: null,
  contactDocument: null,
  contactEmail: null,
  addressText: "",
  mapsUrl: null,
  city: null,
  neighborhood: null,
  title: "Instalación nueva",
  description: "",
  notes: null,
  priority: "medium",
  employeeId: null,
  startAt: null,
  endAt: null,
  media: [],
};

export const InstallationCreateDialog = ({
  open,
  onOpenChange,
  employees,
  onCreated,
}: InstallationCreateDialogProps) => {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [facadeUrls, setFacadeUrls] = useState<string[]>([]);

  const form = useForm<CreateInstallationInput>({
    // Zod transforms (empty → null) diverge from RHF input types.
    resolver: zodResolver(createInstallationSchema) as never,
    defaultValues: EMPTY_VALUES,
  });

  useEffect(() => {
    if (!open) return;
    form.reset(EMPTY_VALUES);
    setFacadeUrls([]);
  }, [form, open]);

  const employeeId = form.watch("employeeId") || "";
  const priority = form.watch("priority") || "medium";

  const handleSubmit = async (values: CreateInstallationInput) => {
    if (!isDatetimeRangeValid(values.startAt, values.endAt)) {
      form.setError("endAt", {
        message: "El fin debe ser posterior al inicio",
      });
      return;
    }

    setIsSubmitting(true);
    try {
      const order = await installationClient.createOrder({
        ...values,
        title: values.title || "Instalación nueva",
        employeeId: values.employeeId || null,
        startAt: datetimeLocalToIso(values.startAt),
        endAt: datetimeLocalToIso(values.endAt),
        media: facadeUrls.map((mediaUrl, sortOrder) => ({
          mediaUrl,
          mediaKind: "facade" as const,
          sortOrder,
        })),
      });
      onCreated(order);
      toast.success(`Orden #${order.publicId} creada correctamente.`);
      onOpenChange(false);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudo crear la orden de instalación",
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92vh] flex-col overflow-hidden sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Nueva orden de instalación</DialogTitle>
          <DialogDescription>
            No requiere un cliente existente. Captura el prospecto, la ubicación,
            fotos de fachada y el técnico asignado.
          </DialogDescription>
        </DialogHeader>

        <form
          className="crm-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto pr-1"
          onSubmit={form.handleSubmit(handleSubmit)}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="install-contact-name">Nombre del contacto</Label>
              <Input
                id="install-contact-name"
                placeholder="Ej. María Pérez"
                {...form.register("contactName")}
              />
              {form.formState.errors.contactName ? (
                <p className="text-xs text-rose-500">
                  {form.formState.errors.contactName.message}
                </p>
              ) : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="install-contact-phone">Teléfono</Label>
              <Input
                id="install-contact-phone"
                placeholder="Ej. 0414..."
                {...form.register("contactPhone")}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="install-contact-document">Cédula</Label>
              <Input
                id="install-contact-document"
                placeholder="Opcional"
                {...form.register("contactDocument")}
              />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="install-address">Ubicación / dirección</Label>
              <Textarea
                id="install-address"
                rows={2}
                placeholder="Calle, referencia, urbanización..."
                {...form.register("addressText")}
              />
              {form.formState.errors.addressText ? (
                <p className="text-xs text-rose-500">
                  {form.formState.errors.addressText.message}
                </p>
              ) : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="install-city">Ciudad</Label>
              <Input id="install-city" {...form.register("city")} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="install-neighborhood">Sector</Label>
              <Input
                id="install-neighborhood"
                {...form.register("neighborhood")}
              />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="install-maps">Link de Google Maps</Label>
              <Input
                id="install-maps"
                placeholder="https://maps.google.com/..."
                {...form.register("mapsUrl")}
              />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="install-description">Descripción</Label>
              <Textarea
                id="install-description"
                rows={3}
                placeholder="Detalle del servicio a instalar, plan, observaciones..."
                {...form.register("description")}
              />
              {form.formState.errors.description ? (
                <p className="text-xs text-rose-500">
                  {form.formState.errors.description.message}
                </p>
              ) : null}
            </div>
            <div className="space-y-1.5">
              <Label>Prioridad</Label>
              <Select
                value={priority}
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
              <Label>Técnico</Label>
              <EmployeePicker
                employees={employees}
                value={employeeId}
                onChange={(next) =>
                  form.setValue("employeeId", next || null, {
                    shouldDirty: true,
                  })
                }
                disabled={isSubmitting}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="install-start">Inicio agenda</Label>
              <Input
                id="install-start"
                type="datetime-local"
                {...form.register("startAt")}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="install-end">Fin agenda</Label>
              <Input
                id="install-end"
                type="datetime-local"
                {...form.register("endAt")}
              />
              {form.formState.errors.endAt ? (
                <p className="text-xs text-rose-500">
                  {form.formState.errors.endAt.message}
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
                Opcional. Puedes adjuntar varias fotos del lugar de instalación.
              </p>
            </div>
          </div>

          <DialogFooter className="sticky bottom-0 bg-background pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSubmitting}>
              Cancelar
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? "Creando..." : "Crear orden"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
