import type { SupabaseClient } from "@supabase/supabase-js";
import type { CrmPayment } from "@/app/api/crm/_lib/crm-payments";
import { prepareSaePaymentLocally } from "./payments-flow";
import { loadSaeCredentials } from "./store";

const resolvePaymentOrganizationId = async (
  supabase: SupabaseClient,
  payment: CrmPayment,
) => {
  if (payment.client_id) {
    const { data } = await supabase
      .from("clients")
      .select("organization_id")
      .eq("id", payment.client_id)
      .maybeSingle<{ organization_id: string | null }>();

    if (data?.organization_id) {
      const connection = await loadSaeCredentials(supabase, String(data.organization_id));
      if (connection.credentials && connection.row?.status === "connected") {
        return String(data.organization_id);
      }
    }
  }

  const { data, error } = await supabase
    .from("organization_integrations")
    .select("organization_id, status")
    .eq("provider", "sae")
    .eq("status", "connected");

  if (error || !data || data.length !== 1) return null;
  return String(data[0].organization_id);
};

/**
 * Prepara contrato/cuenta en metadata local. No envía nada a SAE.
 * La conciliación se hace después desde la tabla de pagos.
 */
export const maybePrepareSaePayment = async (
  supabase: SupabaseClient,
  payment: CrmPayment,
) => {
  try {
    if (!payment?.id) return payment;
    if (payment.status === "RECHAZADO" || payment.status === "DUPLICADO") {
      return payment;
    }

    const organizationId = await resolvePaymentOrganizationId(supabase, payment);
    if (!organizationId) return payment;

    const connection = await loadSaeCredentials(supabase, organizationId);
    if (!connection.credentials || connection.row?.status !== "connected") {
      return payment;
    }

    const result = await prepareSaePaymentLocally({
      supabase,
      organizationId,
      payment,
      credentials: connection.credentials,
      force: false,
    });
    return result.payment;
  } catch (error) {
    console.error(
      "[SAE] auto_prepare_failed",
      error instanceof Error ? error.message : error,
    );
    return payment;
  }
};

/** @deprecated Use maybePrepareSaePayment. */
export const maybeAutoRegisterSaePayment = maybePrepareSaePayment;
