"use client";

import { useState } from "react";
import { format } from "date-fns";
import { es } from "date-fns/locale";
import { CalendarIcon, Landmark, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  formatStatementDay,
  STATEMENT_BANKS,
  type StatementBank,
  type StatementPreview,
} from "../../_lib/bank-statement";
import { CRM_SURFACES } from "../../_lib/crm-theme";

const HELD_LABELS = {
  ambiguous: "Varias coincidencias",
  sin_registrar: "Sin registrar en SAE",
  conciliado: "Ya conciliado",
} as const;

const todayIso = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Caracas",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

const parseIsoDate = (value: string) => {
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return undefined;
  return new Date(year, month - 1, day);
};

const formatBolivares = (amount: number) =>
  new Intl.NumberFormat("es-VE", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);

interface BankStatementReconcileDialogProps {
  open: boolean;
  agentId: number | null;
  onOpenChange: (open: boolean) => void;
  onReconcile: (preview: StatementPreview) => void;
}

export const BankStatementReconcileDialog = ({
  open,
  agentId,
  onOpenChange,
  onReconcile,
}: BankStatementReconcileDialogProps) => {
  const [bank, setBank] = useState<StatementBank | "">("");
  const [paymentDate, setPaymentDate] = useState(todayIso);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [isReading, setIsReading] = useState(false);
  const [preview, setPreview] = useState<StatementPreview | null>(null);
  const [error, setError] = useState("");

  const resetPreview = () => {
    setPreview(null);
    setError("");
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setBank("");
      setPaymentDate(todayIso());
      setCalendarOpen(false);
      setFile(null);
      resetPreview();
    }
    onOpenChange(next);
  };

  const handleAnalyze = async () => {
    if (!agentId || !bank || !file || !paymentDate || isReading) return;
    setIsReading(true);
    resetPreview();
    try {
      const body = new FormData();
      body.set("agent_id", String(agentId));
      body.set("bank", bank);
      body.set("payment_date", paymentDate);
      body.set("file", file);
      const response = await fetch("/api/crm/payments/estado-cuenta", {
        method: "POST",
        body,
      });
      const payload = (await response.json()) as StatementPreview & { error?: string };
      if (!response.ok || payload.ok !== true) {
        throw new Error(payload.error || "No se pudo leer el estado de cuenta");
      }
      setPreview(payload);
    } catch (analyzeError) {
      const message =
        analyzeError instanceof Error
          ? analyzeError.message
          : "No se pudo leer el estado de cuenta";
      setError(message);
      toast.error(message);
    } finally {
      setIsReading(false);
    }
  };

  const handleReconcile = () => {
    if (!preview?.canReconcile) return;
    onReconcile(preview);
    handleOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Conciliar con estado de cuenta</DialogTitle>
          <DialogDescription>
            Elige el banco, el día del archivo y súbelo (.xls, .xlsx o CSV). Solo se cruzan los
            pagos de ese día. Banplus puede venir solo con la tabla de movimientos; la cuenta se
            toma del catálogo SAE. Las filas Saldo Inicial y Saldo Total no se cruzan.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="statement-bank">Documento</Label>
            <Select
              value={bank || undefined}
              onValueChange={(value) => {
                setBank(value as StatementBank);
                resetPreview();
              }}>
              <SelectTrigger id="statement-bank" className="w-full" aria-label="Banco del documento">
                <SelectValue placeholder="Elige Bancamiga o Banplus" />
              </SelectTrigger>
              <SelectContent>
                {STATEMENT_BANKS.map((option) => (
                  <SelectItem key={option} value={option}>
                    {option}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="statement-day">Día de los pagos</Label>
            <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
              <PopoverTrigger asChild>
                <Button
                  id="statement-day"
                  type="button"
                  variant="outline"
                  className="w-full justify-start gap-2 font-normal"
                  aria-label="Elegir el día de los pagos a conciliar">
                  <CalendarIcon className="size-4" aria-hidden="true" />
                  {format(parseIsoDate(paymentDate) || new Date(), "d MMM yyyy", { locale: es })}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar
                  mode="single"
                  locale={es}
                  disabled={{ after: new Date() }}
                  selected={parseIsoDate(paymentDate)}
                  onSelect={(date) => {
                    if (!date) return;
                    setPaymentDate(format(date, "yyyy-MM-dd"));
                    setCalendarOpen(false);
                    resetPreview();
                  }}
                />
              </PopoverContent>
            </Popover>
          </div>
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="statement-file">Archivo</Label>
            <input
              id="statement-file"
              type="file"
              accept=".xls,.xlsx,.txt,.csv,.tsv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/plain,text/csv"
              disabled={!bank}
              aria-label="Archivo del estado de cuenta"
              className={`block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-emerald-600 file:px-3 file:py-1.5 file:text-sm file:text-white disabled:opacity-50 ${CRM_SURFACES.textMuted}`}
              onChange={(event) => {
                setFile(event.target.files?.[0] || null);
                resetPreview();
              }}
            />
          </div>
        </div>

        {error ? <p className="text-sm text-red-600 dark:text-red-400">{error}</p> : null}

        {preview ? (
          <div className="space-y-3">
            <div className={`rounded-lg border px-3 py-2 text-sm ${CRM_SURFACES.border}`}>
              <p className={CRM_SURFACES.textPrimary}>{preview.header.institution}</p>
              <p className={`text-xs ${CRM_SURFACES.textMuted}`}>
                Cuenta {preview.account?.numero_cuenta || preview.header.accountNumber}
                {" · "}
                Día {formatStatementDay(preview.paymentDate)}
              </p>
              <p className={`text-xs ${CRM_SURFACES.textMuted}`}>
                Créditos {formatBolivares(preview.header.creditTotal)} (
                {preview.header.creditCount} operaciones) · Débitos{" "}
                {formatBolivares(preview.header.debitTotal)} ({preview.header.debitCount}{" "}
                operaciones)
              </p>
              <p className={`text-xs ${CRM_SURFACES.textMuted}`}>
                Saldo inicial {formatBolivares(preview.header.openingBalance)} · Saldo final{" "}
                {formatBolivares(preview.header.closingBalance)}
              </p>
            </div>

            {preview.blockReason ? (
              <p className="text-sm text-amber-700 dark:text-amber-300">{preview.blockReason}</p>
            ) : null}
            {preview.warnings.map((warning) => (
              <p key={warning} className={`text-xs ${CRM_SURFACES.textMuted}`}>
                {warning}
              </p>
            ))}

            <ScrollArea className="h-64 rounded-lg border">
              <div className="space-y-4 p-3">
                <section>
                  <h3 className={`text-sm font-medium ${CRM_SURFACES.textPrimary}`}>
                    Listos para conciliar ({preview.ready.length})
                  </h3>
                  <ul className={`mt-1 space-y-1 text-xs ${CRM_SURFACES.textMuted}`}>
                    {preview.ready.slice(0, 40).map((item) => (
                      <li key={item.paymentId}>
                        {item.clientName} · {item.reference} · {formatBolivares(item.amount)}
                      </li>
                    ))}
                    {!preview.ready.length ? <li>Ninguno</li> : null}
                  </ul>
                </section>
                <section>
                  <h3 className={`text-sm font-medium ${CRM_SURFACES.textPrimary}`}>
                    Ambiguos o sin registrar ({preview.held.length})
                  </h3>
                  <ul className={`mt-1 space-y-1 text-xs ${CRM_SURFACES.textMuted}`}>
                    {preview.held.slice(0, 40).map((item) => (
                      <li key={`${item.reason}-${item.reference}-${item.clients.join()}`}>
                        {HELD_LABELS[item.reason]} · {item.reference} · {item.clients.join(", ")}
                      </li>
                    ))}
                    {!preview.held.length ? <li>Ninguno</li> : null}
                  </ul>
                </section>
                <section>
                  <h3 className={`text-sm font-medium ${CRM_SURFACES.textPrimary}`}>
                    Referencias del archivo sin pago ({preview.missing.length})
                  </h3>
                  <ul className={`mt-1 space-y-1 text-xs ${CRM_SURFACES.textMuted}`}>
                    {preview.missing.slice(0, 40).map((item) => (
                      <li key={`${item.reference}-${item.amount}`}>
                        {item.reference}
                        {item.description ? ` · ${item.description}` : ""} ·{" "}
                        {formatBolivares(item.amount)}
                      </li>
                    ))}
                    {!preview.missing.length ? <li>Ninguna</li> : null}
                  </ul>
                </section>
              </div>
            </ScrollArea>
          </div>
        ) : null}

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => handleOpenChange(false)}>
            Cancelar
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!bank || !file || !paymentDate || isReading || !agentId}
            onClick={() => void handleAnalyze()}>
            {isReading ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
            Analizar
          </Button>
          <Button
            type="button"
            disabled={!preview?.canReconcile || isReading}
            onClick={handleReconcile}
            aria-label="Conciliar pagos encontrados en el estado de cuenta">
            <Landmark className="size-4" aria-hidden="true" />
            Conciliar {preview?.ready.length || 0}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
