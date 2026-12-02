import {
  isFalseAlreadyRegisteredConciliado,
  readSaePaymentSnapshot,
} from "@/lib/sae/contract";
import type { CrmPayment } from "./payments";

export const isPaymentReadyToReconcile = (payment: {
  status: string;
  receipt_metadata?: unknown;
}) => {
  if (payment.status === "RECHAZADO" || payment.status === "DUPLICADO") return false;
  const snapshot = readSaePaymentSnapshot(payment.receipt_metadata);
  if (!snapshot.registro_at || !snapshot.id_cuba) return false;
  if (!snapshot.conciliado_at) return true;
  return isFalseAlreadyRegisteredConciliado(payment.receipt_metadata);
};

export type SaeReconcileClientResult = {
  payment: CrmPayment;
  alreadyInSae: boolean;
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
  };

  if (!response.ok || payload.ok === false || !payload.payment) {
    throw new Error(payload.error || "No se pudo conciliar en SAE");
  }

  return {
    payment: payload.payment,
    alreadyInSae: Boolean(payload.already_in_sae),
  };
};
