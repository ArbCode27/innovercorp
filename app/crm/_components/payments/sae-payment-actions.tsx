"use client";

import {
  isFalseAlreadyRegisteredConciliado,
  readSaePaymentSnapshot,
} from "@/lib/sae/contract";
import { CRM_SURFACES } from "../../_lib/crm-theme";
import type { CrmPayment } from "../../_lib/payments";

interface SaePaymentActionsProps {
  payment: CrmPayment;
  agentId?: number | null;
  onUpdated?: (payment: CrmPayment) => void;
}

/** Solo estado SAE. Conciliar + aprobar va por el botón Aprobar de la fila. */
export const SaePaymentActions = ({ payment }: SaePaymentActionsProps) => {
  const snapshot = readSaePaymentSnapshot(payment.receipt_metadata);
  const accountLine = [
    payment.receipt_metadata?.sae_banco,
    payment.receipt_metadata?.sae_numero_cuenta,
  ]
    .filter((value): value is string => typeof value === "string" && Boolean(value.trim()))
    .join(" · ");
  const falseConciliado = isFalseAlreadyRegisteredConciliado(payment.receipt_metadata);
  const legacyReportes = Boolean(snapshot.registro_at) && !snapshot.conciliado_at;

  return (
    <div className="min-w-36 space-y-1.5">
      <p className={`text-xs font-medium ${CRM_SURFACES.textPrimary}`}>
        {snapshot.label || "Sin etapa"}
      </p>
      {accountLine ? (
        <p className={`text-[11px] ${CRM_SURFACES.textMuted}`}>{accountLine}</p>
      ) : null}
      {snapshot.error ? (
        <p
          className="line-clamp-2 text-[11px] text-amber-700 dark:text-amber-300"
          title={snapshot.error}>
          {snapshot.error}
        </p>
      ) : null}
      {falseConciliado ? (
        <p className="line-clamp-2 text-[11px] text-amber-700 dark:text-amber-300">
          Conciliación SAE incompleta: usa Aprobar para reintentar
        </p>
      ) : null}
      {legacyReportes ? (
        <p className="line-clamp-2 text-[11px] text-amber-700 dark:text-amber-300">
          Registro SAE legado: concilia en SAE
        </p>
      ) : null}
    </div>
  );
};
