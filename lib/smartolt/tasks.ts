import type { SupabaseClient } from "@supabase/supabase-js";
import { SmartOltApiError } from "./errors";
import {
  getOnuDetails,
  postBulkTaskStatus,
  postOnuBulkAction,
  type SmartOltCredentials,
} from "./http";
import { updateClientOnuAdministrativeStatus } from "./onus";
import {
  adminStatusMatchesAction,
  chunkExternalIds,
  normalizeOnuResults,
  promiseStatusFromTask,
  readOnuAdministrativeStatus,
  SMARTOLT_ASYNC_CHUNK,
  SMARTOLT_STATUS_CHUNK,
  taskStatusFromItems,
  type NormalizedOnuResult,
} from "./parse";
import { loadSmartOltCredentials } from "./store";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type OnuTaskItemRow = {
  id: string;
  task_id: string;
  onu_external_id: string;
  client_id: number | null;
  status: string;
  skip_reason: string | null;
  error_code: string | null;
  error_message: string | null;
  attempts: number;
};

export type OnuTaskRow = {
  id: string;
  organization_id: string;
  action: "enable" | "disable";
  mode: "async" | "sync";
  source: "manual" | "bulk_ui" | "billing";
  status: string;
  last_polled_at: string | null;
  counts: unknown;
  error: string | null;
  requested_at?: string | null;
};

const OPEN_ITEM_STATUSES = ["pending", "queued", "in_progress", "retrying", "no_task"];
const CONFIRM_WAIT_MS = 15 * 60 * 1000;

const countsFor = (results: NormalizedOnuResult[]) => ({
  requested: results.length,
  queued: results.filter((row) =>
    ["queued", "in_progress", "retrying", "pending", "no_task"].includes(row.status),
  ).length,
  succeeded: results.filter((row) => row.status === "succeeded").length,
  failed: results.filter(
    (row) =>
      !["queued", "in_progress", "retrying", "pending", "no_task", "succeeded"].includes(row.status),
  ).length,
});

const persistAdminStatus = async (
  supabase: SupabaseClient,
  organizationId: string,
  onuExternalId: string,
  administrativeStatus: string | null,
) => {
  if (!administrativeStatus) return;
  try {
    await updateClientOnuAdministrativeStatus(supabase, {
      organizationId,
      onuExternalId,
      administrativeStatus,
    });
  } catch (error) {
    console.warn("[SMARTOLT] admin_status_persist_failed", {
      onuExternalId,
      message: error instanceof Error ? error.message : error,
    });
  }
};

/** Si SmartOLT no deja rastro de la tarea, confirma con el estado administrativo de la ONU. */
export const confirmOnuResultFromAdminStatus = async (
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    credentials: SmartOltCredentials;
    action: "enable" | "disable";
    result: NormalizedOnuResult;
    requestedAt?: string | null;
  },
) => {
  if (input.result.status === "succeeded") {
    await persistAdminStatus(
      supabase,
      input.organizationId,
      input.result.onuExternalId,
      input.action === "enable" ? "Enabled" : "Disabled",
    );
    return input.result;
  }

  if (!["queued", "pending", "no_task"].includes(input.result.status)) {
    return input.result;
  }

  try {
    const payload = await getOnuDetails(input.credentials, input.result.onuExternalId);
    const administrativeStatus = readOnuAdministrativeStatus(payload);
    await persistAdminStatus(
      supabase,
      input.organizationId,
      input.result.onuExternalId,
      administrativeStatus,
    );
    if (adminStatusMatchesAction(input.action, administrativeStatus)) {
      return { ...input.result, status: "succeeded", reason: null, errorCode: null };
    }
  } catch (error) {
    console.warn("[SMARTOLT] onu_details_failed", {
      onuExternalId: input.result.onuExternalId,
      message: error instanceof Error ? error.message : error,
    });
    return input.result.status === "no_task"
      ? { ...input.result, status: "queued" }
      : input.result;
  }

  if (input.result.status !== "no_task") return input.result;

  const requestedAt = input.requestedAt ? new Date(input.requestedAt).getTime() : 0;
  const waitedLongEnough = requestedAt > 0 && Date.now() - requestedAt >= CONFIRM_WAIT_MS;
  if (!waitedLongEnough) {
    return { ...input.result, status: "queued" };
  }

  return {
    ...input.result,
    status: "failed",
    reason: input.result.reason || "SmartOLT no dejó la ONU en el estado pedido",
    errorCode: input.result.errorCode || "onu_enable_failed",
  };
};

export const findOpenOnuItems = async (
  supabase: SupabaseClient,
  organizationId: string,
  externalIds: string[],
) => {
  if (externalIds.length === 0) return [];
  const { data: tasks, error: tasksError } = await supabase
    .from("smartolt_onu_tasks")
    .select("id")
    .eq("organization_id", organizationId)
    .in("status", ["pending", "queued", "running", "partial"]);
  if (tasksError) throw new Error(tasksError.message);
  const taskIds = (tasks || []).map((task) => String(task.id));
  if (taskIds.length === 0) return [];

  const { data, error } = await supabase
    .from("smartolt_onu_task_items")
    .select("id, task_id, onu_external_id, client_id, status, skip_reason, error_code, error_message, attempts")
    .in("task_id", taskIds)
    .in("onu_external_id", externalIds)
    .in("status", OPEN_ITEM_STATUSES);
  if (error) throw new Error(error.message);
  return (data || []) as OnuTaskItemRow[];
};

const insertItems = async (
  supabase: SupabaseClient,
  taskId: string,
  results: NormalizedOnuResult[],
  clientIdByOnu: Map<string, number | null>,
) => {
  if (results.length === 0) return;
  const rows = results.map((result) => ({
    task_id: taskId,
    onu_external_id: result.onuExternalId,
    client_id: clientIdByOnu.get(result.onuExternalId) ?? null,
    status: result.status,
    skip_reason: result.reason,
    error_code: result.errorCode,
    error_message: result.reason,
    attempts: result.attempts,
    updated_at: new Date().toISOString(),
  }));
  const { error } = await supabase.from("smartolt_onu_task_items").insert(rows);
  if (error) throw new Error(error.message);
};

export const enqueueOnuAction = async (
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    action: "enable" | "disable";
    externalIds: string[];
    clientIdByOnu?: Map<string, number | null>;
    source: "manual" | "bulk_ui" | "billing";
    requestedBy: number | null;
    credentials?: SmartOltCredentials | null;
  },
) => {
  const ids = chunkExternalIds(input.externalIds, Number.MAX_SAFE_INTEGER)[0] || [];
  if (ids.length === 0) {
    return { ok: false as const, reason: "sin_onu", taskId: null, results: [] as NormalizedOnuResult[] };
  }

  const credentials =
    input.credentials ??
    (await loadSmartOltCredentials(supabase, input.organizationId)).credentials;
  if (!credentials) {
    return {
      ok: false as const,
      reason: "smartolt_no_conectado",
      taskId: null,
      results: [] as NormalizedOnuResult[],
    };
  }

  const open = await findOpenOnuItems(supabase, input.organizationId, ids);
  if (open.length > 0) {
    return {
      ok: false as const,
      reason: "onu_busy",
      taskId: open[0]?.task_id || null,
      results: [] as NormalizedOnuResult[],
    };
  }

  const now = new Date().toISOString();
  const { data: task, error } = await supabase
    .from("smartolt_onu_tasks")
    .insert({
      organization_id: input.organizationId,
      action: input.action,
      mode: "async",
      source: input.source,
      status: "pending",
      requested_by: input.requestedBy,
      requested_at: now,
    })
    .select("id")
    .maybeSingle<{ id: string }>();
  if (error || !task) throw new Error(error?.message || "No se pudo crear la tarea de SmartOLT");

  const chunks = chunkExternalIds(ids, SMARTOLT_ASYNC_CHUNK);
  const results: NormalizedOnuResult[] = [];
  let chunkError: string | null = null;

  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index] || [];
    if (index > 0) await wait(400);
    try {
      const payload = await postOnuBulkAction(credentials, input.action, chunk, true);
      const chunkResults = normalizeOnuResults(payload, chunk);
      for (const result of chunkResults) {
        results.push(
          await confirmOnuResultFromAdminStatus(supabase, {
            organizationId: input.organizationId,
            credentials,
            action: input.action,
            result,
            requestedAt: now,
          }),
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "SmartOLT rechazó el lote";
      const errorCode = error instanceof SmartOltApiError ? error.errorCode : null;
      chunkError = message;
      results.push(
        ...chunk.map((onuExternalId) => ({
          onuExternalId,
          status: "failed",
          reason: message,
          errorCode,
          attempts: 0,
        })),
      );
      if (error instanceof SmartOltApiError && error.status === 403) break;
    }
  }

  await insertItems(supabase, task.id, results, input.clientIdByOnu || new Map());
  const status = taskStatusFromItems(results.map((row) => row.status));
  await supabase
    .from("smartolt_onu_tasks")
    .update({
      status: status === "pending" ? "queued" : status,
      counts: countsFor(results),
      error: chunkError,
      finished_at: ["succeeded", "failed", "partial"].includes(status) ? now : null,
    })
    .eq("id", task.id);

  const queued = results.some((row) => row.status === "queued" || row.status === "succeeded");
  return {
    ok: queued,
    reason: queued ? null : chunkError || "onu_enable_failed",
    taskId: task.id,
    results,
  };
};

export const syncTaskFromSmartOlt = async (
  supabase: SupabaseClient,
  organizationId: string,
  taskId: string,
) => {
  const { data: task, error } = await supabase
    .from("smartolt_onu_tasks")
    .select("id, organization_id, action, mode, source, status, last_polled_at, counts, error, requested_at")
    .eq("id", taskId)
    .eq("organization_id", organizationId)
    .maybeSingle<OnuTaskRow>();
  if (error) throw new Error(error.message);
  if (!task) return null;
  if (["succeeded", "failed"].includes(task.status)) return task;

  const polledAt = task.last_polled_at ? new Date(task.last_polled_at).getTime() : 0;
  if (polledAt && Date.now() - polledAt < 30_000) return task;

  const { data: items, error: itemsError } = await supabase
    .from("smartolt_onu_task_items")
    .select("id, task_id, onu_external_id, client_id, status, skip_reason, error_code, error_message, attempts")
    .eq("task_id", taskId);
  if (itemsError) throw new Error(itemsError.message);
  const rows = (items || []) as OnuTaskItemRow[];
  const openIds = rows
    .filter((row) => OPEN_ITEM_STATUSES.includes(row.status))
    .map((row) => row.onu_external_id);
  if (openIds.length === 0) return task;

  const { credentials } = await loadSmartOltCredentials(supabase, organizationId);
  if (!credentials) return task;

  const now = new Date().toISOString();
  const updates = new Map<string, NormalizedOnuResult>();
  for (const chunk of chunkExternalIds(openIds, SMARTOLT_STATUS_CHUNK)) {
    try {
      const payload = await postBulkTaskStatus(credentials, chunk);
      for (const result of normalizeOnuResults(payload, chunk)) {
        updates.set(result.onuExternalId, result);
      }
    } catch (error) {
      console.warn("[SMARTOLT] status_poll_failed", {
        taskId,
        message: error instanceof Error ? error.message : error,
      });
      break;
    }
  }

  for (const row of rows) {
    if (!OPEN_ITEM_STATUSES.includes(row.status) && row.status !== "queued") continue;
    const polled = updates.get(row.onu_external_id) || {
      onuExternalId: row.onu_external_id,
      status: row.status,
      reason: row.error_message,
      errorCode: row.error_code,
      attempts: row.attempts,
    };
    const next = await confirmOnuResultFromAdminStatus(supabase, {
      organizationId,
      credentials,
      action: task.action,
      result: polled,
      requestedAt: task.requested_at,
    });
    if (next.status === row.status && next.reason === row.error_message) continue;
    await supabase
      .from("smartolt_onu_task_items")
      .update({
        status: next.status,
        error_code: next.errorCode,
        error_message: next.reason,
        skip_reason: next.reason,
        attempts: next.attempts || row.attempts,
        updated_at: now,
      })
      .eq("id", row.id);
    row.status = next.status;
    row.error_message = next.reason;
  }

  const status = taskStatusFromItems(rows.map((row) => row.status));
  const finished = ["succeeded", "failed", "partial"].includes(status);
  await supabase
    .from("smartolt_onu_tasks")
    .update({
      status,
      last_polled_at: now,
      counts: countsFor(
        rows.map((row) => ({
          onuExternalId: row.onu_external_id,
          status: row.status,
          reason: row.error_message,
          errorCode: row.error_code,
          attempts: row.attempts,
        })),
      ),
      finished_at: finished ? now : null,
    })
    .eq("id", taskId);

  return { ...task, status, last_polled_at: now };
};

export const applyTaskStatusToPromise = async (
  supabase: SupabaseClient,
  promiseId: string,
  taskStatus: string,
) => {
  const next = promiseStatusFromTask(taskStatus);
  if (next === "pending_enable") return;
  await supabase
    .from("payment_promises")
    .update({
      status: next,
      ...(next === "failed" ? { skip_reason: "onu_enable_failed" } : { skip_reason: null }),
    })
    .eq("id", promiseId)
    .in("status", ["pending_enable", "partial"]);
};
