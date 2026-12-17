"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ACCOUNT_STATUSES, INTERNET_PLANS } from "../../_lib/constants";
import type {
  Client,
  ClientAccountStatus,
  CreateClientInput,
  UpdateClientInput,
} from "../../_lib/types";

interface ClientFormDialogProps {
  open: boolean;
  mode: "create" | "edit";
  client: Client | null;
  sucursalOptions: string[];
  onOpenChange: (open: boolean) => void;
  onCreateClient: (input: CreateClientInput) => Promise<void>;
  onUpdateClient: (clientId: number, input: UpdateClientInput) => Promise<void>;
}

const readError = (error: unknown, fallback: string) => {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    const message = String((error as { message?: unknown }).message || "").trim();
    if (message) return message;
  }
  return fallback;
};

export const ClientFormDialog = ({
  open,
  mode,
  client,
  sucursalOptions,
  onOpenChange,
  onCreateClient,
  onUpdateClient,
}: ClientFormDialogProps) => {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [plan, setPlan] = useState(INTERNET_PLANS[2]);
  const [zone, setZone] = useState("");
  const [account, setAccount] = useState<ClientAccountStatus>("Al día");
  const [sucursal, setSucursal] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(client?.name ?? "");
    setPhone(client?.phone ?? "");
    setPlan(client ? client.plan?.trim() || "Sin asignar" : INTERNET_PLANS[2]);
    setZone(client?.zone && client.zone !== "Sin asignar" ? client.zone : "");
    setAccount(client?.account ?? "Al día");
    setSucursal(client?.franquicia ?? "");
  }, [open, client]);

  const planOptions = useMemo(() => {
    const current = plan.trim();
    if (current && !INTERNET_PLANS.includes(current)) {
      return [current, ...INTERNET_PLANS];
    }
    return [...INTERNET_PLANS];
  }, [plan]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!name.trim()) return;
    if (mode === "create" && !phone.trim()) return;

    const payload: UpdateClientInput = {
      name: name.trim(),
      phone: phone.trim(),
      plan,
      zone: zone.trim() || "Sin asignar",
      account,
      franquicia: sucursal.trim(),
    };

    setIsSubmitting(true);
    try {
      if (mode === "edit" && client) {
        await onUpdateClient(client.id, payload);
      } else {
        await onCreateClient(payload);
      }
      onOpenChange(false);
    } catch (error) {
      toast.error(
        readError(error, mode === "edit" ? "No se pudo actualizar el cliente" : "No se pudo crear el cliente"),
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>{mode === "edit" ? "Editar cliente" : "Nuevo cliente"}</DialogTitle>
            <DialogDescription>
              {mode === "edit"
                ? "Actualiza los datos y la sucursal del cliente."
                : "Registra un suscriptor y asigna su sucursal."}
            </DialogDescription>
          </DialogHeader>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="client-name">Nombre</Label>
              <Input
                id="client-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                disabled={isSubmitting}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="client-phone">Teléfono</Label>
              <Input
                id="client-phone"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                required={mode === "create"}
                disabled={isSubmitting}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="client-sucursal">Sucursal</Label>
              <Input
                id="client-sucursal"
                list="client-sucursal-options"
                value={sucursal}
                placeholder="Ej. CUA"
                onChange={(event) => setSucursal(event.target.value)}
                disabled={isSubmitting}
              />
              <datalist id="client-sucursal-options">
                {sucursalOptions.map((option) => (
                  <option key={option} value={option} />
                ))}
              </datalist>
            </div>
            <div className="space-y-2">
              <Label>Plan</Label>
              <Select value={plan} onValueChange={setPlan} disabled={isSubmitting}>
                <SelectTrigger className="w-full" aria-label="Plan">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {planOptions.map((item) => (
                    <SelectItem key={item} value={item}>
                      {item}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="client-zone">Zona / Nodo</Label>
              <Input
                id="client-zone"
                value={zone}
                onChange={(event) => setZone(event.target.value)}
                disabled={isSubmitting}
              />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label>Estado de cuenta</Label>
              <Select
                value={account}
                onValueChange={(value) => setAccount(value as ClientAccountStatus)}
                disabled={isSubmitting}>
                <SelectTrigger className="w-full" aria-label="Estado de cuenta">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ACCOUNT_STATUSES.map((item) => (
                    <SelectItem key={item} value={item}>
                      {item}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter className="mt-5">
            <Button
              type="button"
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={isSubmitting}>
              Cancelar
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? "Guardando…" : "Guardar"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
