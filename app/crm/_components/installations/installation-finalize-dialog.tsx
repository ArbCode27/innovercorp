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
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  finalizeInstallationFormSchema,
  type FinalizeInstallationFormInput,
} from "../../_lib/installation-schema";
import { installationClient } from "../../_lib/installation-client";
import type { CrmInstallationOrder } from "@/lib/crm-installation-orders";

interface InstallationFinalizeDialogProps {
  order: CrmInstallationOrder | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onFinalized: (order: CrmInstallationOrder) => void;
}

export const InstallationFinalizeDialog = ({
  order,
  open,
  onOpenChange,
  onFinalized,
}: InstallationFinalizeDialogProps) => {
  const [isSubmitting, setIsSubmitting] = useState(false);

  const form = useForm<FinalizeInstallationFormInput>({
    resolver: zodResolver(finalizeInstallationFormSchema),
    defaultValues: {
      id: order?.id || "",
      resolutionObservation: "",
      resolutionSolution: "",
    },
  });

  useEffect(() => {
    if (!order) return;
    form.reset({
      id: order.id,
      resolutionObservation: order.resolutionObservation || "",
      resolutionSolution: order.resolutionSolution || "",
    });
  }, [form, order]);

  if (!order) return null;

  const handleSubmit = async (values: FinalizeInstallationFormInput) => {
    setIsSubmitting(true);
    try {
      const result = await installationClient.manageOrder({
        action: "finalize",
        id: values.id,
        resolutionObservation: values.resolutionObservation,
        resolutionSolution: values.resolutionSolution,
      });
      if (result.order) {
        onFinalized(result.order);
        toast.success("Orden de instalación finalizada.");
        onOpenChange(false);
      }
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudo finalizar la orden",
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Finalizar instalación #{order.publicId}</DialogTitle>
          <DialogDescription>
            Registra el reporte de cierre de la instalación de {order.contactName}.
          </DialogDescription>
        </DialogHeader>

        <form className="space-y-4" onSubmit={form.handleSubmit(handleSubmit)}>
          <div className="space-y-1.5">
            <Label htmlFor="install-resolution">Observación / reporte</Label>
            <Textarea
              id="install-resolution"
              rows={4}
              placeholder="Qué se instaló, pruebas, observaciones en sitio..."
              {...form.register("resolutionObservation")}
            />
            {form.formState.errors.resolutionObservation ? (
              <p className="text-xs text-rose-500">
                {form.formState.errors.resolutionObservation.message}
              </p>
            ) : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="install-solution">Solución / resultado</Label>
            <Input
              id="install-solution"
              placeholder="Opcional"
              {...form.register("resolutionSolution")}
            />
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
              {isSubmitting ? "Finalizando..." : "Finalizar orden"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
