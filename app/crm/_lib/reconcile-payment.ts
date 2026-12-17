import {
  isFalseAlreadyRegisteredConciliado,
  readSaePaymentSnapshot,
} from "@/lib/sae/contract";
import {
  paymentPromiseNoticeText,
  type PaymentPromiseNotice,
} from "@/lib/smartolt/coverage";
import type { CrmPayment } from "./payments";

/** Listo para POST /api/crm/payments/:id/sae action=conciliar (solo /v1/pagos/conciliados). */
export const isPaymentReadyToReconcile = (payment: {
  status: string;
  receipt_metadata?: unknown;
}) => {
  if (payment.status === "RECHAZADO" || payment.status === "DUPLICADO") return false;
  const snapshot = readSaePaymentSnapshot(payment.receipt_metadata);
  // Legado: ya enviado por /reportes; no se puede usar /conciliados.
  if (snapshot.registro_at) return false;
  if (!snapshot.id_cuba) return false;
  if (!snapshot.conciliado_at) return true;
  return isFalseAlreadyRegisteredConciliado(payment.receipt_metadata);
};

export type SaeReconcileClientResult = {
  payment: CrmPayment;
  alreadyInSae: boolean;
  newlyConciliado: boolean;
  promise: PaymentPromiseNotice | null;
};

export type SaeReconcileRequestSnapshot = {
  id_contrato: string | null;
  id_cuba: string | null;
  monto: number | null;
  referencia: string | null;
  fecha: string | null;
  cambio: string | null;
};

export class SaeReconcileClientError extends Error {
  readonly saeRaw: string | null;
  readonly reasonCode: string | null;
  readonly request: SaeReconcileRequestSnapshot | null;

  constructor(input: {
    message: string;
    saeRaw?: string | null;
    reasonCode?: string | null;
    request?: SaeReconcileRequestSnapshot | null;
  }) {
    super(input.message);
    this.name = "SaeReconcileClientError";
    this.saeRaw = input.saeRaw || null;
    this.reasonCode = input.reasonCode || null;
    this.request = input.request || null;
  }
}

export const formatSaeReconcileErrorDetail = (error: unknown) => {
  if (!(error instanceof SaeReconcileClientError)) {
    return error instanceof Error ? error.message : "No se pudo conciliar en SAE";
  }

  const lines = [error.message];
  if (error.saeRaw && error.saeRaw !== error.message) {
    lines.push(`SAE: ${error.saeRaw}`);
  }
  if (error.reasonCode) {
    lines.push(`Código: ${error.reasonCode}`);
  }
  if (error.request) {
    const { referencia, monto, fecha, id_cuba, cambio, id_contrato } = error.request;
    lines.push(
      [
        referencia ? `ref ${referencia}` : null,
        monto != null ? `monto ${monto}` : null,
        fecha ? `fecha ${fecha}` : null,
        cambio ? `cambio ${cambio}` : null,
        id_cuba ? `id_cuba ${id_cuba}` : null,
        id_contrato ? `contrato ${id_contrato}` : null,
      ]
        .filter(Boolean)
        .join(" · "),
    );
  }
  return lines.filter(Boolean).join("\n");
};

export const postSaeReconcile = async (input: {
  paymentId: string;
  agentId: number;
  idCuba: string;
}): Promise<SaeReconcileClientResult> => {
  const response = await fetch(`/api/crm/payments/${input.paymentId}/sae`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      agent_id: input.agentId,
      action: "conciliar",
      id_cuba: input.idCuba,
    }),
  });
  const payload = (await response.json()) as {
    ok?: boolean;
    error?: string;
    payment?: CrmPayment;
    already_in_sae?: boolean;
    newly_conciliado?: boolean;
    promise?: PaymentPromiseNotice | null;
    sae_raw?: string | null;
    reason_code?: string | null;
    request?: SaeReconcileRequestSnapshot | null;
  };

  if (!response.ok || payload.ok === false || !payload.payment) {
    throw new SaeReconcileClientError({
      message: payload.error || "No se pudo conciliar en SAE",
      saeRaw: payload.sae_raw,
      reasonCode: payload.reason_code,
      request: payload.request,
    });
  }

  return {
    payment: payload.payment,
    alreadyInSae: Boolean(payload.already_in_sae),
    newlyConciliado: Boolean(payload.newly_conciliado),
    promise: payload.promise || null,
  };
};

export const reconcilePromiseDescription = (result: Pick<SaeReconcileClientResult, "promise">) =>
  paymentPromiseNoticeText(result.promise);

export type ApprovePaymentClientResult = {
  payment: CrmPayment;
  clientNotified: boolean;
  notificationSkipped: string | null;
};

/** Aprueba en CRM (o reintenta el aviso si ya estaba aprobado) y envía la confirmación. */
export const postApprovePayment = async (input: {
  paymentId: string;
  agentId: number;
}): Promise<ApprovePaymentClientResult> => {
  const response = await fetch("/api/crm/payments", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: input.paymentId,
      action: "approve",
      agent_id: input.agentId,
    }),
  });
  const payload = (await response.json()) as {
    ok?: boolean;
    error?: string;
    payment?: CrmPayment;
    client_notified?: boolean;
    notification_skipped?: string | null;
  };

  if (!response.ok || payload.ok === false || !payload.payment) {
    throw new Error(payload.error || "No se pudo aprobar el pago");
  }

  return {
    payment: payload.payment,
    clientNotified: Boolean(payload.client_notified),
    notificationSkipped: payload.notification_skipped || null,
  };
};

export const paymentApprovalNoticeMessage = (
  result: Pick<ApprovePaymentClientResult, "clientNotified" | "notificationSkipped">,
) => {
  if (result.clientNotified) return "Confirmación enviada al cliente";
  if (result.notificationSkipped === "missing_phone") {
    return "Aprobado. No hay teléfono de WhatsApp para avisar al cliente";
  }
  if (result.notificationSkipped === "notify_failed") {
    return "Aprobado. No se pudo enviar la confirmación por WhatsApp";
  }
  return null;
};
