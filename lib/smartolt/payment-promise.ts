import type { SupabaseClient } from "@supabase/supabase-js";
import type { CrmPayment } from "@/app/api/crm/_lib/crm-payments";
import { refreshClientBillingFromSae } from "@/lib/sae/billing-snapshot";
import { asRecord, readSaeSaldo } from "@/lib/sae/contract";
import { getSaeAbonadoSaldo } from "@/lib/sae/http";
import { loadSaeCredentials } from "@/lib/sae/store";
import {
  canDisablePaymentPromise,
  coverageFromPayment,
  promiseExpiryDecision,
  remainingPromiseDebtUsd,
  PROMISE_DURATION_MS,
  PROMISE_REASON_LABELS,
  shouldStartPaymentPromise,
  type PaymentPromiseNotice,
} from "./coverage";
import { getOnuDetails } from "./http";
import { listClientOnus, updateClientOnuAdministrativeStatus } from "./onus";
import { adminStatusMatchesAction, readOnuAdministrativeStatus } from "./parse";
import { loadSmartOltCredentials } from "./store";
import { applyTaskStatusToPromise, enqueueOnuAction, syncTaskFromSmartOlt } from "./tasks";

const OPEN_PROMISE = ["pending_enable", "active", "partial"];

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

const noticeFromRow = (row: PromiseRow): PaymentPromiseNotice => {
  const granted = ["pending_enable", "active", "partial", "kept_enabled"].includes(row.status);
  return {
    outcome: granted ? "granted" : row.status === "failed" ? "failed" : "skipped",
    reason: row.skip_reason,
    expiresAt: row.expires_at,
    promiseId: row.id,
  };
};

const readAbonadoId = (payment: CrmPayment) => {
  const meta = asRecord(payment.receipt_metadata);
  const fromMeta = typeof meta?.sae_abonado_id === "string" ? meta.sae_abonado_id.trim() : "";
  return fromMeta;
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

const insertPromise = async (
  supabase: SupabaseClient,
  row: Record<string, unknown>,
) => {
  const { data, error } = await supabase
    .from("payment_promises")
    .insert(row)
    .select("*")
    .maybeSingle<PromiseRow>();
  if (error || !data) throw new Error(error?.message || "No se pudo guardar la promesa");
  return data;
};

const resolvePromiseOrganizationId = async (
  supabase: SupabaseClient,
  payment: CrmPayment,
) => {
  if (payment.client_id) {
    const { data } = await supabase
      .from("clients")
      .select("organization_id")
      .eq("id", payment.client_id)
      .maybeSingle<{ organization_id: string | null }>();
    const organizationId = String(data?.organization_id || "").trim();
    if (organizationId) return organizationId;
  }

  const { data, error } = await supabase
    .from("organization_integrations")
    .select("organization_id")
    .eq("provider", "smartolt")
    .eq("status", "connected");
  if (error || !data || data.length !== 1) return null;
  return String(data[0].organization_id);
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
    return {
      outcome: "skipped" as const,
      reason: "sin_organizacion",
      expiresAt: null,
      promiseId: null,
    };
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
  const clientId = input.payment.client_id;
  if (!clientId) {
    return { outcome: "skipped", reason: "sin_cliente", expiresAt: null, promiseId: null };
  }

  const { data: existing, error: existingError } = await supabase
    .from("payment_promises")
    .select("*")
    .eq("payment_id", input.payment.id)
    .maybeSingle<PromiseRow>();
  if (existingError) throw new Error(existingError.message);
  if (existing) return noticeFromRow(existing);

  const { data: open, error: openError } = await supabase
    .from("payment_promises")
    .select("*")
    .eq("organization_id", input.organizationId)
    .eq("client_id", clientId)
    .in("status", OPEN_PROMISE)
    .maybeSingle<PromiseRow>();
  if (openError) throw new Error(openError.message);
  if (open) {
    return {
      outcome: "skipped",
      reason: "promesa_activa",
      expiresAt: open.expires_at,
      promiseId: open.id,
    };
  }

  let abonadoId = readAbonadoId(input.payment);
  if (!abonadoId) {
    const { data: client } = await supabase
      .from("clients")
      .select("sae_abonado_id")
      .eq("id", clientId)
      .maybeSingle<{ sae_abonado_id: string | null }>();
    abonadoId = String(client?.sae_abonado_id || "").trim();
  }

  const monthlyAmount = await resolveMonthlyAmount(
    supabase,
    input.organizationId,
    clientId,
    abonadoId,
  );
  const coverage = coverageFromPayment(input.payment, monthlyAmount);
  if (!coverage.covers || coverage.paidAmount == null || coverage.monthlyAmount == null) {
    return {
      outcome: "skipped",
      reason: coverage.reason,
      expiresAt: null,
      promiseId: null,
    };
  }

  const onus = await listClientOnus(supabase, input.organizationId, clientId);
  const onuIds = onus.map((onu) => onu.onu_external_id);
  const startsAt = new Date();
  const expiresAt = new Date(startsAt.getTime() + PROMISE_DURATION_MS);
  const baseRow = {
    organization_id: input.organizationId,
    client_id: clientId,
    payment_id: input.payment.id,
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

  const { data: openOther, error: openError } = await supabase
    .from("payment_promises")
    .select("id, expires_at")
    .eq("organization_id", input.organizationId)
    .eq("client_id", row.client_id)
    .in("status", OPEN_PROMISE)
    .neq("id", row.id)
    .maybeSingle<{ id: string; expires_at: string }>();
  if (openError) throw new Error(openError.message);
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

export const sweepPaymentPromises = async (
  supabase: SupabaseClient,
  organizationId: string,
) => {
  const { data: pending, error: pendingError } = await supabase
    .from("payment_promises")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("status", "pending_enable")
    .limit(20);
  if (pendingError) throw new Error(pendingError.message);

  for (const row of (pending || []) as PromiseRow[]) {
    if (!row.smartolt_enable_task_id) continue;
    try {
      const task = await syncTaskFromSmartOlt(
        supabase,
        organizationId,
        row.smartolt_enable_task_id,
      );
      if (task) await applyTaskStatusToPromise(supabase, row.id, task.status);
    } catch (error) {
      console.warn("[PROMISE] sync_failed", {
        promiseId: row.id,
        message: error instanceof Error ? error.message : error,
      });
    }
  }

  await repairFailedEnablePromises(supabase, organizationId);

  const now = new Date().toISOString();
  const { data: due, error: dueError } = await supabase
    .from("payment_promises")
    .select("*")
    .eq("organization_id", organizationId)
    .in("status", ["active", "partial", "pending_enable"])
    .lte("expires_at", now)
    .limit(15);
  if (dueError) throw new Error(dueError.message);

  for (const row of (due || []) as PromiseRow[]) {
    try {
      const snapshot = await refreshClientBillingFromSae(supabase, row.client_id);
      const decision = promiseExpiryDecision(snapshot);
      if (decision === "retry") continue;
      if (decision === "keep_enabled") {
        const remaining = remainingPromiseDebtUsd(snapshot) ?? 0;
        await supabase
          .from("payment_promises")
          .update({
            status: "kept_enabled",
            skip_reason: remaining > 0 ? "saldo_residual" : null,
          })
          .eq("id", row.id);
        continue;
      }

      const stored = (row.onu_external_ids || []).filter(Boolean);
      const onuIds = stored.length
        ? stored
        : (await listClientOnus(supabase, organizationId, row.client_id)).map(
            (onu) => onu.onu_external_id,
          );
      if (onuIds.length === 0) {
        await supabase
          .from("payment_promises")
          .update({ status: "expired", skip_reason: "sin_onu" })
          .eq("id", row.id);
        continue;
      }

      const queued = await enqueueOnuAction(supabase, {
        organizationId,
        action: "disable",
        externalIds: onuIds,
        clientIdByOnu: new Map(onuIds.map((id) => [id, row.client_id] as const)),
        source: "billing",
        requestedBy: null,
      });
      if (!queued.ok && (queued.reason === "smartolt_no_conectado" || queued.reason === "onu_busy")) {
        continue;
      }

      await supabase
        .from("payment_promises")
        .update({
          status: "expired",
          smartolt_disable_task_id: queued.taskId,
          skip_reason: queued.ok ? null : queued.reason,
        })
        .eq("id", row.id);
    } catch (error) {
      console.warn("[PROMISE] expire_failed", {
        promiseId: row.id,
        message: error instanceof Error ? error.message : error,
      });
    }
  }
};

export type PaymentPromiseListItem = {
  id: string;
  client_id: number;
  client_name: string | null;
  cedula: string | null;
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

const OPEN_SWEEP_STATUSES = ["pending_enable", "active", "partial"] as const;

/** Recorre las organizaciones con promesas abiertas. Lo usa el job periódico. */
export const sweepAllPaymentPromises = async (supabase: SupabaseClient) => {
  const { data, error } = await supabase
    .from("payment_promises")
    .select("organization_id")
    .in("status", [...OPEN_SWEEP_STATUSES]);
  if (error) throw new Error(error.message);

  const organizationIds = [
    ...new Set(
      (data || [])
        .map((row) => String(row.organization_id || "").trim())
        .filter(Boolean),
    ),
  ];

  for (const organizationId of organizationIds) {
    await sweepPaymentPromises(supabase, organizationId);
  }

  return { organizations: organizationIds.length };
};

export const listPaymentPromises = async (
  supabase: SupabaseClient,
  organizationId: string,
) => {
  await sweepPaymentPromises(supabase, organizationId);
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

  const clientsById = new Map<number, { name: string | null; cedula: string | null }>();
  if (clientIds.length) {
    const { data: clients, error: clientsError } = await supabase
      .from("clients")
      .select("id, name, cedula")
      .in("id", clientIds);
    if (clientsError) throw new Error(clientsError.message);
    for (const client of clients || []) {
      clientsById.set(Number(client.id), {
        name: client.name ? String(client.name) : null,
        cedula: client.cedula ? String(client.cedula) : null,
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
