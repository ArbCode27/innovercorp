export const SMARTOLT_ASYNC_CHUNK = 2_000;
export const SMARTOLT_STATUS_CHUNK = 500;

const asRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
};

export const chunkExternalIds = (ids: string[], size: number) => {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  const chunks: string[][] = [];
  const width = Math.max(1, size);
  for (let index = 0; index < unique.length; index += width) {
    chunks.push(unique.slice(index, index + width));
  }
  return chunks;
};

export type NormalizedOnuResult = {
  onuExternalId: string;
  status: string;
  reason: string | null;
  errorCode: string | null;
  attempts: number;
};

const readId = (row: Record<string, unknown>) => {
  const value =
    row.onu_external_id ??
    row.unique_external_id ??
    row.external_id ??
    row.id;
  return typeof value === "string" ? value.trim() : "";
};

const readStatus = (row: Record<string, unknown>) => {
  if (row.queued === true) return "queued";
  if (typeof row.status === "string" && row.status.trim()) return row.status.trim();
  if (typeof row.result === "string" && row.result.trim()) return row.result.trim();
  return "";
};

const readReason = (row: Record<string, unknown>) => {
  const value = row.error_message ?? row.error ?? row.reason ?? row.skip_reason ?? row.message;
  return typeof value === "string" && value.trim() ? value.trim() : null;
};

const pushRow = (target: NormalizedOnuResult[], row: Record<string, unknown>, fallbackId = "") => {
  const onuExternalId = readId(row) || fallbackId;
  if (!onuExternalId) return;
  const status = readStatus(row) || "queued";
  target.push({
    onuExternalId,
    status,
    reason: readReason(row),
    errorCode: typeof row.error_code === "string" ? row.error_code : null,
    attempts: Number(row.attempts) || 0,
  });
};

const walk = (value: unknown, target: NormalizedOnuResult[]) => {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const row = asRecord(entry);
      if (row) pushRow(target, row);
    }
    return;
  }

  const record = asRecord(value);
  if (!record) return;

  const looksLikeMap = Object.values(record).every((entry) => asRecord(entry));
  if (looksLikeMap && Object.keys(record).length > 0) {
    for (const [key, entry] of Object.entries(record)) {
      const row = asRecord(entry);
      if (row) pushRow(target, row, key);
    }
  }
};

export const normalizeOnuResults = (
  payload: unknown,
  submittedIds: string[],
): NormalizedOnuResult[] => {
  const root = asRecord(payload);
  const target: NormalizedOnuResult[] = [];
  walk(root?.response, target);
  if (target.length === 0) walk(root?.onus, target);
  if (target.length === 0) walk(root, target);

  const byId = new Map(target.map((row) => [row.onuExternalId, row]));
  if (byId.size === 0) {
    const accepted = root?.status === true || root?.queued === true;
    return submittedIds.map((onuExternalId) => ({
      onuExternalId,
      status: accepted ? "queued" : "failed",
      reason: accepted ? null : "SmartOLT no devolvió el resultado de la ONU",
      errorCode: null,
      attempts: 0,
    }));
  }

  return submittedIds.map(
    (onuExternalId) =>
      byId.get(onuExternalId) || {
        onuExternalId,
        status: root?.status === true ? "queued" : "failed",
        reason: root?.status === true ? null : "La ONU no vino en la respuesta",
        errorCode: null,
        attempts: 0,
      },
  );
};

export const readSmartOltFailure = (payload: unknown) => {
  const root = asRecord(payload);
  if (!root || root.status !== false) return null;
  const error = typeof root.error === "string" ? root.error.trim() : "";
  const response = typeof root.response === "string" ? root.response.trim() : "";
  return {
    message: error || response || "SmartOLT rechazó la operación",
    errorCode: typeof root.error_code === "string" ? root.error_code : null,
  };
};

export const taskStatusFromItems = (statuses: string[]) => {
  if (statuses.length === 0) return "failed";
  const open = statuses.some((status) =>
    ["pending", "queued", "in_progress", "retrying"].includes(status),
  );
  if (open) return statuses.every((status) => status === "pending") ? "pending" : "running";
  const succeeded = statuses.filter((status) => status === "succeeded").length;
  const failed = statuses.filter((status) => status !== "succeeded").length;
  if (succeeded === statuses.length) return "succeeded";
  if (succeeded > 0 && failed > 0) return "partial";
  return "failed";
};

export const promiseStatusFromTask = (taskStatus: string) => {
  if (taskStatus === "succeeded") return "active";
  if (taskStatus === "partial") return "partial";
  if (taskStatus === "failed") return "failed";
  return "pending_enable";
};
