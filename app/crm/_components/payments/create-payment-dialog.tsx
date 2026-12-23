"use client";

import { useEffect, useState } from "react";
import {
  Building2,
  Calendar,
  CheckCircle2,
  DollarSign,
  Hash,
  Loader2,
  RefreshCw,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import type { Agent } from "../../_lib/types";
import { formatBcvRate, roundMoney } from "@/app/api/crm/_lib/dolarvzla-rate";
import { normalizeReceptorBank, officialReceptorBank, type CrmPayment } from "../../_lib/payments";
import { SaeClientPicker, type SaeClientPick } from "./sae-client-picker";
import { SaeAccountSelect, type SaeAccountOption } from "./sae-account-select";

interface CreatePaymentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentAgent: Pick<Agent, "id" | "name">;
  onPaymentCreated?: (payment: CrmPayment) => void;
}

const COMMON_BANKS = [
  { id: "Bancamiga", label: "Bancamiga" },
  { id: "Banplus", label: "Banplus" },
  { id: "Binance", label: "Binance" },
  { id: "Tarjeta de Débito", label: "Tarjeta de Débito" },
  { id: "Zelle", label: "Zelle" },
  { id: "PayPal", label: "PayPal" },
] as const;

const getTodayInCaracas = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Caracas",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

export const CreatePaymentDialog = ({
  open,
  onOpenChange,
  currentAgent,
  onPaymentCreated,
}: CreatePaymentDialogProps) => {
  const [selectedClient, setSelectedClient] = useState<SaeClientPick | null>(null);
  const [saeAccount, setSaeAccount] = useState<SaeAccountOption | null>(null);

  // Form states
  const [amountBs, setAmountBs] = useState<string>("");
  const [amountUsd, setAmountUsd] = useState<string>("");
  const [bcvRate, setBcvRate] = useState<number>(0);
  const [bcvAsOf, setBcvAsOf] = useState<string>("");
  const [bank, setBank] = useState<string>("");
  const [transactionCode, setTransactionCode] = useState<string>("");
  const [paymentDate, setPaymentDate] = useState<string>(getTodayInCaracas());
  const [comment, setComment] = useState<string>("");
  const [approveInCrm, setApproveInCrm] = useState<boolean>(true);
  const [notifyClient, setNotifyClient] = useState<boolean>(true);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Fetch live BCV rate when dialog opens
  useEffect(() => {
    if (!open) {
      // Reset form on close
      setSelectedClient(null);
      setAmountBs("");
      setAmountUsd("");
      setBank("");
      setSaeAccount(null);
      setTransactionCode("");
      setPaymentDate(getTodayInCaracas());
      setComment("");
      setApproveInCrm(true);
      setNotifyClient(true);
      return;
    }

    let isMounted = true;
    const fetchBcv = async () => {
      try {
        const res = await fetch("/api/crm/bcv-rate");
        const data = await res.json();
        if (isMounted && data.ok && data.rate) {
          setBcvRate(Number(data.rate));
          if (data.asOf) setBcvAsOf(String(data.asOf));
        }
      } catch (err) {
        console.warn("[CREATE_PAYMENT_DIALOG] bcv_fetch_error", err);
      }
    };

    fetchBcv();

    return () => {
      isMounted = false;
    };
  }, [open]);

  // Bidirectional conversion: Bolívares -> Dólares
  const handleAmountBsChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setAmountBs(val);

    const clean = val.replace(/\s/g, "").replace(",", ".");
    const numericBs = Number.parseFloat(clean);
    if (Number.isFinite(numericBs) && numericBs > 0 && bcvRate > 0) {
      setAmountUsd(String(roundMoney(numericBs / bcvRate, 2)));
    } else if (!val.trim()) {
      setAmountUsd("");
    }
  };

  // Bidirectional conversion: Dólares -> Bolívares
  const handleAmountUsdChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setAmountUsd(val);

    const clean = val.replace(/\s/g, "").replace(",", ".");
    const numericUsd = Number.parseFloat(clean);
    if (Number.isFinite(numericUsd) && numericUsd > 0 && bcvRate > 0) {
      setAmountBs(String(roundMoney(numericUsd * bcvRate, 2)));
    } else if (!val.trim()) {
      setAmountBs("");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!selectedClient) {
      toast.error("Busca y selecciona un cliente primero");
      return;
    }

    const numericUsd = Number.parseFloat(amountUsd.replace(",", "."));
    if (!Number.isFinite(numericUsd) || numericUsd <= 0) {
      toast.error("Ingresa un monto válido mayor a 0");
      return;
    }

    const trimmedRef = transactionCode.trim();
    const isAlphanumericMethod = /binance|zelle|paypal/i.test(bank);
    const cleanRef = isAlphanumericMethod
      ? trimmedRef.replace(/[^a-zA-Z0-9_-]/g, "")
      : trimmedRef.replace(/\D/g, "") || trimmedRef.replace(/[^a-zA-Z0-9_-]/g, "");

    if (!cleanRef || cleanRef.length < 3) {
      toast.error("Ingresa una referencia válida (mínimo 3 caracteres)");
      return;
    }

    if (!bank.trim()) {
      toast.error("Selecciona o escribe el banco receptor");
      return;
    }

    if (!saeAccount?.id_cuba) {
      toast.error("Elige la cuenta SAE que recibe el pago");
      return;
    }

    if (!paymentDate.trim()) {
      toast.error("Indica la fecha del pago");
      return;
    }

    setIsSubmitting(true);

    try {
      const numericBs = amountBs
        ? Number.parseFloat(amountBs.replace(",", "."))
        : null;

      const linkResponse = await fetch("/api/crm/sae/link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent_id: currentAgent.id,
          abonadoId: selectedClient.abonadoId,
          nroContrato: selectedClient.nroContrato,
          cedula: selectedClient.cedula,
          nombre: selectedClient.nombre,
          estado: selectedClient.estado,
          franquicia: selectedClient.franquicia,
        }),
      });
      const linkPayload = (await linkResponse.json()) as {
        error?: string;
        clientId?: number;
        cedula?: string | null;
        name?: string | null;
        abonadoId?: string | null;
        nroContrato?: string | null;
      };
      if (!linkResponse.ok) {
        throw new Error(linkPayload.error || "No se pudo vincular el abonado");
      }

      const response = await fetch("/api/crm/payments/manual-register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agentId: currentAgent.id,
          clientId: linkPayload.clientId || null,
          amountUsd: numericUsd,
          amountBs: numericBs && Number.isFinite(numericBs) ? numericBs : null,
          bcvRate: bcvRate > 0 ? bcvRate : null,
          bank: bank.trim(),
          saeAccountId: saeAccount.id_cuba,
          saeAccountBank: saeAccount.banco,
          saeAccountNumber: saeAccount.numero_cuenta,
          transactionCode: cleanRef,
          paymentDate: paymentDate.trim(),
          comment: comment.trim() || null,
          approveInCrm,
          notifyClient,
          clientName: linkPayload.name || selectedClient.nombre,
          cedula: linkPayload.cedula || selectedClient.cedula,
          saeAbonadoId: linkPayload.abonadoId || selectedClient.abonadoId,
          saeContractId: linkPayload.abonadoId || selectedClient.abonadoId,
        }),
      });

      const data = await response.json();
      if (!response.ok || !data.ok) {
        throw new Error(data.error || "No se pudo registrar el pago");
      }

      toast.success(
        approveInCrm
          ? `Pago aprobado en el CRM (Ref: ${cleanRef})`
          : `Pago registrado en la bandeja del CRM (Ref: ${cleanRef})`,
      );

      if (data.payment && onPaymentCreated) {
        onPaymentCreated(data.payment as CrmPayment);
      }

      onOpenChange(false);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Error al registrar el pago manual",
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={`max-h-[92vh] w-[95vw] max-w-2xl overflow-y-auto p-0 sm:max-w-xl ${CRM_SURFACES.elevatedTranslucent} ${CRM_SURFACES.border}`}>
        <form onSubmit={handleSubmit}>
          <DialogHeader className={`border-b p-5 ${CRM_SURFACES.border}`}>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              <Wallet className="size-5 text-emerald-500" aria-hidden="true" />
              Registrar Pago Manual
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Busca el abonado en SAE por número, cédula o nombre y registra el pago en el CRM.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-5 p-5">
            {/* Step 1: Client Search & Selection */}
            <SaeClientPicker
              key={open ? "abierto" : "cerrado"}
              agentId={currentAgent.id}
              value={selectedClient}
              onChange={setSelectedClient}
            />

            {/* Step 2: Amounts with live bidirectional conversion */}
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="amountBs" className="text-xs font-medium">
                  Monto en Bolívares (Bs.)
                </Label>
                <Input
                  id="amountBs"
                  placeholder="ej. 26796.30"
                  value={amountBs}
                  onChange={handleAmountBsChange}
                  className="font-mono text-sm"
                  required
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="amountUsd" className="text-xs font-medium">
                  Monto en Dólares (USD)
                </Label>
                <Input
                  id="amountUsd"
                  placeholder="ej. 25.10"
                  value={amountUsd}
                  onChange={handleAmountUsdChange}
                  className="font-mono text-sm font-semibold"
                  required
                />
              </div>
            </div>

            {/* Live BCV rate indicator */}
            {bcvRate > 0 ? (
              <div className="flex items-center justify-between rounded-lg border border-border/50 bg-muted/30 px-3 py-2 text-[11px] text-muted-foreground">
                <span className="flex items-center gap-1.5 font-medium text-foreground">
                  <RefreshCw className="size-3 text-primary" aria-hidden="true" />
                  Tasa BCV del día: <strong className="text-foreground">{formatBcvRate(bcvRate)}</strong>
                  {bcvAsOf ? ` (${bcvAsOf})` : ""}
                </span>
                <span className="text-[10px]">Conversión automática bidireccional</span>
              </div>
            ) : null}

            {/* Step 3: Bank selector */}
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs font-medium flex items-center justify-between">
                <span className="flex items-center gap-1.5">
                  <Building2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  Banco Receptor (Cuenta de la Empresa)
                </span>
                {bank ? (
                  <span className="text-[11px] font-normal text-muted-foreground">
                    Seleccionado: <strong className="text-foreground">{bank}</strong>
                  </span>
                ) : null}
              </Label>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {COMMON_BANKS.map((item) => {
                  const isSelected =
                    bank === item.label ||
                    normalizeReceptorBank(bank) === item.label ||
                    bank.toLowerCase() === item.id.toLowerCase();
                  return (
                    <Button
                      key={item.id}
                      type="button"
                      size="sm"
                      variant={isSelected ? "default" : "outline"}
                      onClick={() => setBank(item.label)}
                      className={`h-8 text-xs font-medium ${
                        isSelected
                          ? "bg-primary text-primary-foreground"
                          : "hover:bg-muted"
                      }`}>
                      {item.label}
                    </Button>
                  );
                })}
              </div>

              <Input
                placeholder="O escribe otro método o banco (ej. Bancamiga, Zelle, Binance...)"
                value={bank}
                onChange={(e) => setBank(e.target.value)}
                className="mt-1"
                required
              />
              <SaeAccountSelect
                id="create-sae-account"
                agentId={currentAgent.id}
                value={saeAccount?.id_cuba || ""}
                receiptBank={bank}
                onChange={(account) => {
                  setSaeAccount(account);
                  if (!account) return;
                  const label =
                    officialReceptorBank(account.receptor_bank || account.banco) || account.banco;
                  if (label) setBank(label);
                }}
              />
            </div>

            {/* Step 4: Reference & Date */}
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="reference" className="text-xs font-medium flex items-center gap-1">
                  <Hash className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  Número de Referencia
                </Label>
                <Input
                  id="reference"
                  placeholder="ej. 63082316683"
                  value={transactionCode}
                  onChange={(e) => setTransactionCode(e.target.value)}
                  className="font-mono text-sm"
                  required
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="paymentDate" className="text-xs font-medium flex items-center gap-1">
                  <Calendar className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  Fecha de la Transacción
                </Label>
                <Input
                  id="paymentDate"
                  type="date"
                  value={paymentDate}
                  onChange={(e) => setPaymentDate(e.target.value)}
                  className="text-sm"
                  required
                />
              </div>
            </div>

            {/* Step 5: Comment / Note */}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="comment" className="text-xs font-medium">
                Observación o Nota (opcional)
              </Label>
              <Input
                id="comment"
                placeholder="ej. Pago de mensualidad reportado en oficina"
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                className="text-sm"
              />
            </div>

            {/* Step 6: Options Switches */}
            <div className="flex flex-col gap-2.5 rounded-xl border border-border/60 bg-muted/10 p-3.5">
              <div className="flex items-center justify-between">
                <div className="flex flex-col">
                  <span className="text-xs font-medium text-foreground">
                    Aprobar en el CRM
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    Guarda el pago como aprobado en la bandeja del CRM.
                  </span>
                </div>
                <Switch
                  checked={approveInCrm}
                  onCheckedChange={setApproveInCrm}
                  aria-label="Aprobar en el CRM"
                />
              </div>

              {approveInCrm ? (
                <div className="mt-1 flex items-center justify-between border-t border-border/40 pt-2.5">
                  <div className="flex flex-col">
                    <span className="text-xs font-medium text-foreground">
                      Notificar al cliente por WhatsApp
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      Envía confirmación automática de pago aprobado al teléfono del cliente.
                    </span>
                  </div>
                  <Switch
                    checked={notifyClient}
                    onCheckedChange={setNotifyClient}
                    aria-label="Notificar al cliente por WhatsApp"
                  />
                </div>
              ) : null}
            </div>
          </div>

          <DialogFooter className={`border-t p-4 sm:justify-between ${CRM_SURFACES.border}`}>
            <Button
              type="button"
              variant="outline"
              disabled={isSubmitting}
              onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting || !selectedClient}
              className="gap-2 bg-emerald-600 text-white hover:bg-emerald-700 dark:bg-emerald-600 dark:hover:bg-emerald-700">
              {isSubmitting ? (
                <>
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  Registrando pago...
                </>
              ) : (
                <>
                  <CheckCircle2 className="size-4" aria-hidden="true" />
                  {approveInCrm ? "Confirmar y aprobar" : "Guardar en bandeja"}
                </>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
