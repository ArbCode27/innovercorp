import type { SupabaseClient } from "@supabase/supabase-js";
import type { CrmPayment } from "@/app/api/crm/_lib/crm-payments";
import { identifySaeClientByCedula } from "@/lib/sae/identify";
import { refreshClientBillingFromSae } from "@/lib/sae/billing-snapshot";
import { digitsOnly, readSaeSaldo } from "@/lib/sae/contract";
import { getSaeAbonadoSaldo } from "@/lib/sae/http";
import { loadSaeCredentials, resolveRootOrganizationId } from "@/lib/sae/store";
import {
  canDisablePaymentPromise,
  coverageFromPayment,
  isWisproPayment,
  PROMISE_BLOCKING_STATUSES,
  PROMISE_DURATION_MS,
  PROMISE_EXPIRABLE_STATUSES,
  PROMISE_REASON_LABELS,
  readPaymentSaeAbonadoId,
  shouldMarkPromiseExpired,
  shouldStartPaymentPromise,
  type PaymentPromiseNotice,
} from "./coverage";
import { getOnuDetails } from "./http";
import { listClientOnus, updateClientOnuAdministrativeStatus } from "./onus";
import { adminStatusMatchesAction, readOnuAdministrativeStatus } from "./parse";
import { loadSmartOltCredentials } from "./store";
import { applyTaskStatusToPromise, enqueueOnuAction, syncTaskFromSmartOlt } from "./tasks";

type PromiseRow = {
  id: string;
  organization_id: string;
  client_id: number;
  payment_id: string;
  status: string;
  monthly_amount: number | string;
  paid_amount: number | string;
  onu_external_ids: string[] | null;
  starts_at: string;
  expires_at: string;
  skip_reason: string | null;
  smartolt_enable_task_id: string | null;
  smartolt_disable_task_id: string | null;
  created_at: string;
};

type ClientIdentity = {
  id: number;
  organization_id: string | null;
  sae_abonado_id: string | null;
  wispro_id: string | null;
  cedula: string | null;
};

const skippedNotice = (reason: string): PaymentPromiseNotice => ({
  outcome: "skipped",
  reason,
  expiresAt: null,
  promiseId: null,
});

const noticeFromRow = (row: PromiseRow): PaymentPromiseNotice => {
  const granted = ["pending_enable", "active", "partial", "kept_enabled"].includes(row.status);
  return {
    outcome: granted ? "granted" : row.status === "failed" ? "failed" : "skipped",
    reason: row.skip_reason,
    expiresAt: row.expires_at,
    promiseId: row.id,
  };
};

const resolveMonthlyAmount = async (
  supabase: SupabaseClient,
  organizationId: string,
  clientId: number,
  abonadoId: string,
) => {
  if (abonadoId) {
    const loaded = await loadSaeCredentials(supabase, organizationId);
    if (loaded.credentials) {
      try {
        const payload = await getSaeAbonadoSaldo(loaded.credentials, abonadoId);
        const saldo = readSaeSaldo(payload);
        if (saldo && saldo.suscripcion > 0) return saldo.suscripcion;
      } catch (error) {
        console.warn("[PROMISE] saldo_failed", {
          clientId,
          message: error instanceof Error ? error.message : error,
        });
      }
    }
  }

  const snapshot = await refreshClientBillingFromSae(supabase, clientId);
  return snapshot.pendingInvoice?.monto ?? null;
};

const insertPromise = async (supabase: SupabaseClient, row: Record<string, unknown>) => {
  const { data, error } = await supabase
    .from("payment_promises")
    .insert(row)
    .select("*")
    .maybeSingle<PromiseRow>();
  if (error?.code === "23505") {
    const paymentId = String(row.payment_id || "");
    if (paymentId) {
      const { data: existing } = await supabase
        .from("payment_promises")
        .select("*")
        .eq("payment_id", paymentId)
        .maybeSingle<PromiseRow>();
      if (existing) return existing;
    }
  }
  if (error || !data) throw new Error(error?.message || "No se pudo guardar la promesa");
  return data;
};

const isSaeConnected = async (supabase: SupabaseClient, organizationId: string) => {
  const loaded = await loadSaeCredentials(supabase, organizationId);
  return Boolean(loaded.credentials && loaded.row?.status === "connected");
};

const loadClientIdentity = async (supabase: SupabaseClient, clientId: number) => {
  const { data, error } = await supabase
    .from("clients")
    .select("id, organization_id, sae_abonado_id, wispro_id, cedula")
    .eq("id", clientId)
    .maybeSingle<ClientIdentity>();
  if (error) throw new Error(error.message);
  return data;
};

const findClientByCedula = async (
  supabase: SupabaseClient,
  organizationId: string,
  cedula: string,
) => {
  const digits = digitsOnly(cedula);
  if (!digits) return null;
  const { data, error } = await supabase
    .from("clients")
    .select("id, organization_id, sae_abonado_id, wispro_id, cedula")
    .eq("cedula", digits)
    .limit(10);
  if (error) throw new Error(error.message);
  const rows = (data || []) as ClientIdentity[];
  return (
    rows.find((row) => String(row.organization_id || "") === organizationId) ||
    rows.find((row) => !row.organization_id) ||
    rows[0] ||
    null
  );
};

const persistPaymentClientId = async (
  supabase: SupabaseClient,
  payment: CrmPayment,
  clientId: number,
) => {
  if (payment.client_id === clientId) return payment;
  const { data, error } = await supabase
    .from("crm_payments")
    .update({ client_id: clientId })
    .eq("id", payment.id)
    .select("*")
    .maybeSingle<CrmPayment>();
  if (error) throw new Error(error.message);
  return data || { ...payment, client_id: clientId };
};

const resolvePromiseOrganizationId = async (
  supabase: SupabaseClient,
  payment: CrmPayment,
  client?: ClientIdentity | null,
) => {
  const fromClient = String(client?.organization_id || "").trim();
  if (fromClient) return fromClient;

  if (payment.client_id) {
    const loaded = await loadClientIdentity(supabase, payment.client_id);
    const organizationId = String(loaded?.organization_id || "").trim();
    if (organizationId) return organizationId;
  }

  const { data, error } = await supabase
    .from("organization_integrations")
    .select("organization_id")
    .eq("provider", "sae")
    .eq("status", "connected");
  if (!error && data?.length === 1) return String(data[0].organization_id);

  return resolveRootOrganizationId(supabase);
};

const resolveSaeClientForPayment = async (
  supabase: SupabaseClient,
  payment: CrmPayment,
  organizationId: string,
) => {
  if (payment.client_id) {
    const client = await loadClientIdentity(supabase, payment.client_id);
    if (client) return { payment, client };
  }

  const byCedula = payment.cedula
    ? await findClientByCedula(supabase, organizationId, payment.cedula)
    : null;
  if (byCedula) {
    const saved = await persistPaymentClientId(supabase, payment, byCedula.id);
    return { payment: saved, client: byCedula };
  }

  if (payment.conversation_id && payment.cedula) {
    const identified = await identifySaeClientByCedula({
      supabase,
      cedula: payment.cedula,
      conversationId: payment.conversation_id,
      conversationPhone: payment.phone_id,
    });
    if (identified.ok && identified.clientId) {
      const client = await loadClientIdentity(supabase, identified.clientId);
      if (client) {
        const saved = await persistPaymentClientId(supabase, payment, client.id);
        return { payment: saved, client };
      }
    }
  }

  return { payment, client: null };
};

const findBlockingPromise = async (
  supabase: SupabaseClient,
  organizationId: string,
  clientId: number,
  exceptId?: string,
) => {
  let query = supabase
    .from("payment_promises")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("client_id", clientId)
    .in("status", [...PROMISE_BLOCKING_STATUSES]);
  if (exceptId) query = query.neq("id", exceptId);
  const { data, error } = await query.maybeSingle<PromiseRow>();
  if (error) throw new Error(error.message);
  return data;
};

/** Otorga la promesa cuando el pago ya quedó registrado en la tabla. */
export const grantPromiseForRegisteredPayment = async (
  supabase: SupabaseClient,
  payment: CrmPayment,
  requestedBy?: number | null,
) => {
  if (!shouldStartPaymentPromise(payment)) return null;

  const organizationId = await resolvePromiseOrganizationId(supabase, payment);
  if (!organizationId) {
    console.warn("[PROMISE] sin_organizacion", { paymentId: payment.id });
    return skippedNotice("sin_organizacion");
  }

  return grantPaymentPromise(supabase, {
    organizationId,
    payment,
    requestedBy: requestedBy ?? payment.submitted_by_agent_id ?? null,
  });
};

export const grantPaymentPromise = async (
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    payment: CrmPayment;
    requestedBy: number | null;
  },
): Promise<PaymentPromiseNotice> => {
  if (!shouldStartPaymentPromise(input.payment)) {
    return skippedNotice(
      isWisproPayment(input.payment) ? "pago_wispro" : "pago_incompleto",
    );
  }

  if (!(await isSaeConnected(supabase, input.organizationId))) {
    return skippedNotice("sae_no_conectado");
  }

  const resolved = await resolveSaeClientForPayment(
    supabase,
    input.payment,
    input.organizationId,
  );
  const payment = resolved.payment;
  const client = resolved.client;
  const clientId = payment.client_id;
  if (!clientId || !client) return skippedNotice("sin_cliente");
  if (isWisproPayment(payment, client)) return skippedNotice("pago_wispro");

  const abonadoId =
    readPaymentSaeAbonadoId(payment) || String(client.sae_abonado_id || "").trim();
  if (!abonadoId) return skippedNotice("sin_cliente");

  const { data: existing, error: existingError } = await supabase
    .from("payment_promises")
    .select("*")
    .eq("payment_id", payment.id)
    .maybeSingle<PromiseRow>();
  if (existingError) throw new Error(existingError.message);
  if (existing) return noticeFromRow(existing);

  const open = await findBlockingPromise(supabase, input.organizationId, clientId);
  if (open) {
    return {
      outcome: "skipped",
      reason: "promesa_activa",
      expiresAt: open.expires_at,
      promiseId: open.id,
    };
  }

  const monthlyAmount = await resolveMonthlyAmount(
    supabase,
    input.organizationId,
    clientId,
    abonadoId,
  );
  const coverage = coverageFromPayment(payment, monthlyAmount);
  if (!coverage.covers || coverage.paidAmount == null || coverage.monthlyAmount == null) {
    return skippedNotice(coverage.reason);
  }

  const onus = await listClientOnus(supabase, input.organizationId, clientId);
  const onuIds = onus.map((onu) => onu.onu_external_id);
  const startsAt = new Date();
  const expiresAt = new Date(startsAt.getTime() + PROMISE_DURATION_MS);
  const baseRow = {
    organization_id: input.organizationId,
    client_id: clientId,
    payment_id: payment.id,
    monthly_amount: coverage.monthlyAmount,
    paid_amount: coverage.paidAmount,
    onu_external_ids: onuIds,
    starts_at: startsAt.toISOString(),
    expires_at: expiresAt.toISOString(),
    created_by: input.requestedBy,
  };

  if (onuIds.length === 0) {
    const row = await insertPromise(supabase, {
      ...baseRow,
      status: "failed",
      skip_reason: "sin_onu",
    });
    return noticeFromRow(row);
  }

  const row = await insertPromise(supabase, {
    ...baseRow,
    status: "pending_enable",
    skip_reason: null,
  });

  try {
    const queued = await enqueueOnuAction(supabase, {
      organizationId: input.organizationId,
      action: "enable",
      externalIds: onuIds,
      clientIdByOnu: new Map(onuIds.map((id) => [id, clientId] as const)),
      source: "billing",
      requestedBy: input.requestedBy,
    });
    const allSucceeded =
      queued.results.length > 0 && queued.results.every((item) => item.status === "succeeded");
    const status = queued.ok ? (allSucceeded ? "active" : "pending_enable") : "failed";
    await supabase
      .from("payment_promises")
      .update({
        status,
        skip_reason: queued.ok ? null : queued.reason,
        smartolt_enable_task_id: queued.taskId,
      })
      .eq("id", row.id);
    return {
      outcome: queued.ok ? "granted" : "failed",
      reason: queued.ok ? null : queued.reason,
      expiresAt: row.expires_at,
      promiseId: row.id,
    };
  } catch (error) {
    await supabase
      .from("payment_promises")
      .update({ status: "failed", skip_reason: "onu_enable_failed" })
      .eq("id", row.id);
    return {
      outcome: "failed",
      reason: error instanceof Error ? error.message : "onu_enable_failed",
      expiresAt: row.expires_at,
      promiseId: row.id,
    };
  }
};

export const retryPaymentPromise = async (
  supabase: SupabaseClient,
  input: { organizationId: string; promiseId: string; requestedBy: number | null },
) => {
  const { data: row, error } = await supabase
    .from("payment_promises")
    .select("*")
    .eq("id", input.promiseId)
    .eq("organization_id", input.organizationId)
    .maybeSingle<PromiseRow>();
  if (error) throw new Error(error.message);
  if (!row) throw new Error("La promesa no existe");
  if (row.status !== "failed") {
    return noticeFromRow(row);
  }

  const openOther = await findBlockingPromise(
    supabase,
    input.organizationId,
    row.client_id,
    row.id,
  );
  if (openOther) {
    return {
      outcome: "skipped",
      reason: "promesa_activa",
      expiresAt: openOther.expires_at,
      promiseId: openOther.id,
    };
  }

  const onus = await listClientOnus(supabase, input.organizationId, row.client_id);
  const onuIds = onus.map((onu) => onu.onu_external_id);
  if (onuIds.length === 0) {
    await supabase
      .from("payment_promises")
      .update({ skip_reason: "sin_onu", onu_external_ids: [] })
      .eq("id", row.id);
    return { outcome: "failed" as const, reason: "sin_onu", expiresAt: row.expires_at, promiseId: row.id };
  }

  const queued = await enqueueOnuAction(supabase, {
    organizationId: input.organizationId,
    action: "enable",
    externalIds: onuIds,
    clientIdByOnu: new Map(onuIds.map((id) => [id, row.client_id] as const)),
    source: "billing",
    requestedBy: input.requestedBy,
  });

  const nextStatus = queued.ok ? "pending_enable" : "failed";
  await supabase
    .from("payment_promises")
    .update({
      status: nextStatus,
      skip_reason: queued.ok ? null : queued.reason,
      onu_external_ids: onuIds,
      smartolt_enable_task_id: queued.taskId,
    })
    .eq("id", row.id);

  return {
    outcome: queued.ok ? ("granted" as const) : ("failed" as const),
    reason: queued.ok ? null : queued.reason,
    expiresAt: row.expires_at,
    promiseId: row.id,
  };
};

const repairFailedEnablePromises = async (
  supabase: SupabaseClient,
  organizationId: string,
) => {
  const now = new Date().toISOString();
  const { data: failed, error } = await supabase
    .from("payment_promises")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("status", "failed")
    .eq("skip_reason", "onu_enable_failed")
    .gt("expires_at", now)
    .limit(20);
  if (error) throw new Error(error.message);
  if (!failed?.length) return;

  const { credentials } = await loadSmartOltCredentials(supabase, organizationId);
  if (!credentials) return;

  for (const row of failed as PromiseRow[]) {
    try {
      const stored = (row.onu_external_ids || []).filter(Boolean);
      const onuIds = stored.length
        ? stored
        : (await listClientOnus(supabase, organizationId, row.client_id)).map(
            (onu) => onu.onu_external_id,
          );
      if (onuIds.length === 0) continue;

      let allEnabled = true;
      for (const onuExternalId of onuIds) {
        const payload = await getOnuDetails(credentials, onuExternalId);
        const administrativeStatus = readOnuAdministrativeStatus(payload);
        if (administrativeStatus) {
          await updateClientOnuAdministrativeStatus(supabase, {
            organizationId,
            onuExternalId,
            administrativeStatus,
          });
        }
        if (!adminStatusMatchesAction("enable", administrativeStatus)) {
          allEnabled = false;
          break;
        }
      }
      if (!allEnabled) continue;

      await supabase
        .from("payment_promises")
        .update({ status: "active", skip_reason: null })
        .eq("id", row.id)
        .eq("status", "failed");
    } catch (repairError) {
      console.warn("[PROMISE] repair_failed", {
        promiseId: row.id,
        message: repairError instanceof Error ? repairError.message : repairError,
      });
    }
  }
};

const syncPendingEnablePromises = async (
  supabase: SupabaseClient,
  organizationId: string,
  clientId?: number,
) => {
  let query = supabase
    .from("payment_promises")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("status", "pending_enable")
    .limit(20);
  if (clientId) query = query.eq("client_id", clientId);
  const { data: pending, error } = await query;
  if (error) throw new Error(error.message);

  for (const row of (pending || []) as PromiseRow[]) {
    if (!row.smartolt_enable_task_id) continue;
    try {
      const task = await syncTaskFromSmartOlt(
        supabase,
        organizationId,
        row.smartolt_enable_task_id,
      );
      if (task) await applyTaskStatusToPromise(supabase, row.id, task.status);
    } catch (syncError) {
      console.warn("[PROMISE] sync_failed", {
        promiseId: row.id,
        message: syncError instanceof Error ? syncError.message : syncError,
      });
    }
  }
};

const markExpiredPromises = async (
  supabase: SupabaseClient,
  organizationId: string,
  clientId?: number,
) => {
  const nowIso = new Date().toISOString();
  let query = supabase
    .from("payment_promises")
    .select("id, status, expires_at")
    .eq("organization_id", organizationId)
    .in("status", [...PROMISE_EXPIRABLE_STATUSES])
    .lte("expires_at", nowIso)
    .limit(100);
  if (clientId) query = query.eq("client_id", clientId);
  const { data, error } = await query;
  if (error) throw new Error(error.message);

  const dueIds = ((data || []) as Array<{ id: string; status: string; expires_at: string }>)
    .filter((row) => shouldMarkPromiseExpired(row.status, row.expires_at))
    .map((row) => row.id);
  if (!dueIds.length) return 0;

  const { error: updateError } = await supabase
    .from("payment_promises")
    .update({ status: "expired" })
    .in("id", dueIds)
    .in("status", [...PROMISE_EXPIRABLE_STATUSES]);
  if (updateError) throw new Error(updateError.message);
  return dueIds.length;
};

/** Marca vencidas y sincroniza habilitaciones pendientes. No consulta SAE ni corta la ONU. */
export const refreshPromisesOnRead = async (
  supabase: SupabaseClient,
  organizationId: string,
  clientId?: number,
) => {
  await syncPendingEnablePromises(supabase, organizationId, clientId);
  await repairFailedEnablePromises(supabase, organizationId);
  await markExpiredPromises(supabase, organizationId, clientId);
};

export const countExpiredPaymentPromises = async (
  supabase: SupabaseClient,
  organizationId: string,
) => {
  await refreshPromisesOnRead(supabase, organizationId);
  const { count, error } = await supabase
    .from("payment_promises")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", organizationId)
    .eq("status", "expired");
  if (error) throw new Error(error.message);
  return count ?? 0;
};

export const resolvePaymentsOrganizationId = async (
  supabase: SupabaseClient,
  agentId?: number | null,
) => {
  if (agentId) {
    const { data } = await supabase
      .from("agents")
      .select("organization_id")
      .eq("id", agentId)
      .maybeSingle<{ organization_id: string | null }>();
    const organizationId = String(data?.organization_id || "").trim();
    if (organizationId) return organizationId;
  }
  return resolveRootOrganizationId(supabase);
};

const loadPromiseForPayment = async (
  supabase: SupabaseClient,
  payment: Pick<CrmPayment, "id" | "client_id">,
) => {
  const { data: byPayment, error: paymentError } = await supabase
    .from("payment_promises")
    .select("*")
    .eq("payment_id", payment.id)
    .maybeSingle<PromiseRow>();
  if (paymentError) throw new Error(paymentError.message);
  if (byPayment) return byPayment;
  if (!payment.client_id) return null;

  const { data: byClient, error: clientError } = await supabase
    .from("payment_promises")
    .select("*")
    .eq("client_id", payment.client_id)
    .in("status", [...PROMISE_BLOCKING_STATUSES])
    .maybeSingle<PromiseRow>();
  if (clientError) throw new Error(clientError.message);
  return byClient;
};

const resolvePromiseOnuIds = async (
  supabase: SupabaseClient,
  organizationId: string,
  row: PromiseRow,
) => {
  const stored = (row.onu_external_ids || []).filter(Boolean);
  if (stored.length) return stored;
  const onus = await listClientOnus(supabase, organizationId, row.client_id);
  return onus.map((onu) => onu.onu_external_id);
};

const enqueueEnableForPromise = async (
  supabase: SupabaseClient,
  row: PromiseRow,
  requestedBy: number | null,
) => {
  const onuIds = await resolvePromiseOnuIds(supabase, row.organization_id, row);
  if (onuIds.length === 0) return;
  await enqueueOnuAction(supabase, {
    organizationId: row.organization_id,
    action: "enable",
    externalIds: onuIds,
    clientIdByOnu: new Map(onuIds.map((id) => [id, row.client_id] as const)),
    source: "billing",
    requestedBy,
  });
};

/** Tras conciliar o aprobar: deja la ONU habilitada y borra la promesa. */
export const settlePromiseForPayment = async (
  supabase: SupabaseClient,
  payment: Pick<CrmPayment, "id" | "client_id">,
  requestedBy?: number | null,
) => {
  const row = await loadPromiseForPayment(supabase, payment);
  if (!row) return { settled: false, promiseId: null as string | null };

  try {
    await enqueueEnableForPromise(supabase, row, requestedBy ?? null);
  } catch (error) {
    console.warn("[PROMISE] settle_enable_failed", {
      promiseId: row.id,
      message: error instanceof Error ? error.message : error,
    });
  }

  const { error } = await supabase.from("payment_promises").delete().eq("id", row.id);
  if (error) throw new Error(error.message || "No se pudo cerrar la promesa");
  return { settled: true, promiseId: row.id };
};

export const settlePromiseForPaymentSafe = async (
  supabase: SupabaseClient,
  payment: Pick<CrmPayment, "id" | "client_id">,
  requestedBy?: number | null,
) => {
  try {
    return await settlePromiseForPayment(supabase, payment, requestedBy);
  } catch (error) {
    console.error(
      "[PROMISE] settle_failed",
      error instanceof Error ? error.message : error,
    );
    return { settled: false, promiseId: null as string | null };
  }
};

/** Al rechazar el pago: borra la promesa ligada y no corta la ONU. */
export const discardPromiseForRejectedPayment = async (
  supabase: SupabaseClient,
  paymentId: string,
) => {
  const { error } = await supabase.from("payment_promises").delete().eq("payment_id", paymentId);
  if (error) throw new Error(error.message || "No se pudo eliminar la promesa");
};

export const discardPromiseForRejectedPaymentSafe = async (
  supabase: SupabaseClient,
  paymentId: string,
) => {
  try {
    await discardPromiseForRejectedPayment(supabase, paymentId);
  } catch (error) {
    console.error(
      "[PROMISE] discard_failed",
      error instanceof Error ? error.message : error,
    );
  }
};

export type PaymentPromiseListItem = {
  id: string;
  client_id: number;
  client_name: string | null;
  cedula: string | null;
  nro_contrato: string | null;
  payment_id: string;
  transaction_code: string | null;
  status: string;
  monthly_amount: number;
  paid_amount: number;
  onu_external_ids: string[];
  starts_at: string;
  expires_at: string;
  skip_reason: string | null;
};

const loadOrganizationPromise = async (
  supabase: SupabaseClient,
  organizationId: string,
  promiseId: string,
) => {
  const { data: row, error } = await supabase
    .from("payment_promises")
    .select("*")
    .eq("id", promiseId)
    .eq("organization_id", organizationId)
    .maybeSingle<PromiseRow>();
  if (error) throw new Error(error.message);
  if (!row) throw new Error("La promesa no existe");
  return row;
};

const disablePromiseOnus = async (
  supabase: SupabaseClient,
  input: { organizationId: string; row: PromiseRow; requestedBy: number | null },
) => {
  const onuIds = await resolvePromiseOnuIds(supabase, input.organizationId, input.row);
  if (onuIds.length === 0) {
    return { onuDisabled: false, taskId: null as string | null, onuIds };
  }

  const queued = await enqueueOnuAction(supabase, {
    organizationId: input.organizationId,
    action: "disable",
    externalIds: onuIds,
    clientIdByOnu: new Map(onuIds.map((id) => [id, input.row.client_id] as const)),
    source: "manual",
    requestedBy: input.requestedBy,
  });

  if (!queued.ok) {
    const reason = queued.reason || "";
    const message =
      reason === "onu_enable_failed"
        ? "No se pudo inhabilitar la ONU"
        : PROMISE_REASON_LABELS[reason] || "No se pudo inhabilitar la ONU";
    throw new Error(message);
  }

  return { onuDisabled: true, taskId: queued.taskId, onuIds };
};

export const disablePaymentPromise = async (
  supabase: SupabaseClient,
  input: { organizationId: string; promiseId: string; requestedBy: number | null },
) => {
  await refreshPromisesOnRead(supabase, input.organizationId);
  const row = await loadOrganizationPromise(supabase, input.organizationId, input.promiseId);
  if (!canDisablePaymentPromise(row.status)) {
    throw new Error("Esta promesa no tiene el servicio habilitado");
  }

  const cut = await disablePromiseOnus(supabase, {
    organizationId: input.organizationId,
    row,
    requestedBy: input.requestedBy,
  });

  const { error } = await supabase
    .from("payment_promises")
    .update({
      status: "cancelled",
      smartolt_disable_task_id: cut.taskId,
      skip_reason: cut.onuDisabled ? null : "sin_onu",
      onu_external_ids: cut.onuIds,
    })
    .eq("id", row.id)
    .eq("organization_id", input.organizationId);
  if (error) throw new Error(error.message);

  return { id: row.id, status: "cancelled" as const, onuDisabled: cut.onuDisabled };
};

export const deletePaymentPromise = async (
  supabase: SupabaseClient,
  input: { organizationId: string; promiseId: string; requestedBy: number | null },
) => {
  const row = await loadOrganizationPromise(supabase, input.organizationId, input.promiseId);

  const { error } = await supabase
    .from("payment_promises")
    .delete()
    .eq("id", row.id)
    .eq("organization_id", input.organizationId);
  if (error) throw new Error(error.message || "No se pudo eliminar la promesa");

  return { id: row.id, onuDisabled: false };
};

export const listPaymentPromises = async (
  supabase: SupabaseClient,
  organizationId: string,
) => {
  await refreshPromisesOnRead(supabase, organizationId);
  const { data, error } = await supabase
    .from("payment_promises")
    .select(
      "id, client_id, payment_id, status, monthly_amount, paid_amount, onu_external_ids, starts_at, expires_at, skip_reason, created_at",
    )
    .eq("organization_id", organizationId)
    .order("expires_at", { ascending: true })
    .limit(200);
  if (error) throw new Error(error.message);
  const rows = (data || []) as PromiseRow[];
  const clientIds = [...new Set(rows.map((row) => row.client_id))];
  const paymentIds = [...new Set(rows.map((row) => row.payment_id))];

  const clientsById = new Map<
    number,
    { name: string | null; cedula: string | null; nro_contrato: string | null }
  >();
  if (clientIds.length) {
    const primary = await supabase
      .from("clients")
      .select("id, name, cedula, nro_contrato")
      .in("id", clientIds);
    let clients = (primary.data || []) as Array<Record<string, unknown>>;
    if (primary.error) {
      const fallback = await supabase
        .from("clients")
        .select("id, name, cedula")
        .in("id", clientIds);
      if (fallback.error) throw new Error(fallback.error.message);
      clients = (fallback.data || []) as Array<Record<string, unknown>>;
    }
    for (const client of clients) {
      clientsById.set(Number(client.id), {
        name: client.name ? String(client.name) : null,
        cedula: client.cedula ? String(client.cedula) : null,
        nro_contrato: client.nro_contrato ? String(client.nro_contrato) : null,
      });
    }
  }

  const paymentsById = new Map<string, string | null>();
  if (paymentIds.length) {
    const { data: payments, error: paymentsError } = await supabase
      .from("crm_payments")
      .select("id, transaction_code")
      .in("id", paymentIds);
    if (paymentsError) throw new Error(paymentsError.message);
    for (const payment of payments || []) {
      paymentsById.set(
        String(payment.id),
        payment.transaction_code ? String(payment.transaction_code) : null,
      );
    }
  }

  return rows.map((row) => {
    const client = clientsById.get(row.client_id);
    return {
      id: row.id,
      client_id: row.client_id,
      client_name: client?.name || null,
      cedula: client?.cedula || null,
      nro_contrato: client?.nro_contrato || null,
      payment_id: row.payment_id,
      transaction_code: paymentsById.get(row.payment_id) || null,
      status: row.status,
      monthly_amount: Number(row.monthly_amount) || 0,
      paid_amount: Number(row.paid_amount) || 0,
      onu_external_ids: row.onu_external_ids || [],
      starts_at: row.starts_at,
      expires_at: row.expires_at,
      skip_reason: row.skip_reason,
    } satisfies PaymentPromiseListItem;
  });
};
