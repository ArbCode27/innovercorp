import type { SupabaseClient } from "@supabase/supabase-js";
import { buildPhoneOrFilter } from "@/app/crm/_lib/client-identity";
import { phonesMatch } from "@/lib/phone-match";
import {
  directoryAccountStatus,
  digitsOnly,
  isSaeImportFranchise,
  readAbonado,
  SAE_IMPORT_FRANCHISE,
  saeFranchiseNamesMatch,
  type SaeAbonadoListItem,
} from "./contract";
import {
  buildDirectoryClientPatch,
  decideSaeDirectoryLink,
  phonePassCursor,
  prepareDirectoryAbonado,
  readPhonePassCursor,
  SAE_PHONE_PASS_BATCH,
  usableSaePhone,
  type DirectoryLinkClient,
} from "./directory-link";
import { getSaeAbonado, searchSaeAbonados, type SaeCredentials } from "./http";
import { isMissingNroContratoColumn, withoutNroContrato } from "./nro-contrato";
import { formatSubscriberLog, subscriberLabel } from "./subscriber-number";
import { listChildFranchises, loadOrganization, loadSaeCredentials } from "./store";

type SyncCounts = {
  created: number;
  updated: number;
  skipped: number;
  conflicts: number;
  linkedByPhone: number;
  cedulaOnly: number;
  scanned: number;
};

const DIRECTORY_PAGE_LIMIT = 25;

type UpsertResult = {
  status: "created" | "updated" | "skipped" | "conflict";
  linkedByPhone: boolean;
  cedulaOnly: boolean;
  message: string | null;
};

type SyncError = {
  cedula: string | null;
  sae_abonado_id: string | null;
  message: string;
};

type SyncLog = {
  status: "ok" | "error" | "skipped";
  message: string;
};

const logOutcome = (item: SaeAbonadoListItem, result: UpsertResult): SyncLog => {
  const subscriber = subscriberLabel(item);
  const name = item.nombreAbonado;
  if (result.status === "created") {
    return { status: "ok", message: formatSubscriberLog({ subscriber, name, status: "registered" }) };
  }
  if (result.status === "updated") {
    return { status: "ok", message: formatSubscriberLog({ subscriber, name, status: "updated" }) };
  }
  if (result.status === "skipped") {
    return {
      status: "skipped",
      message: formatSubscriberLog({ subscriber, name, status: "skipped" }),
    };
  }
  return {
    status: "error",
    message: formatSubscriberLog({
      subscriber,
      name,
      status: "error",
      detail: result.message,
    }),
  };
};

type ClientRow = DirectoryLinkClient;

const CLIENT_SELECT =
  "id, name, phone, whatsapp_id, zone, plan, account, cedula, sae_abonado_id, franquicia, organization_id";

const emptyCounts = (): SyncCounts => ({
  created: 0,
  updated: 0,
  skipped: 0,
  conflicts: 0,
  linkedByPhone: 0,
  cedulaOnly: 0,
  scanned: 0,
});

const parseCounts = (value: unknown): SyncCounts => {
  const row = value && typeof value === "object" ? (value as Partial<SyncCounts>) : {};
  return {
    created: Number(row.created) || 0,
    updated: Number(row.updated) || 0,
    skipped: Number(row.skipped) || 0,
    conflicts: Number(row.conflicts) || 0,
    linkedByPhone: Number(row.linkedByPhone) || 0,
    cedulaOnly: Number(row.cedulaOnly) || 0,
    scanned: Number(row.scanned) || 0,
  };
};

const addCounts = (left: SyncCounts, right: SyncCounts): SyncCounts => ({
  created: left.created + right.created,
  updated: left.updated + right.updated,
  skipped: left.skipped + right.skipped,
  conflicts: left.conflicts + right.conflicts,
  linkedByPhone: left.linkedByPhone + right.linkedByPhone,
  cedulaOnly: left.cedulaOnly + right.cedulaOnly,
  scanned: left.scanned + right.scanned,
});

const initialsFor = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || "")
    .join("") || "SA";

const eligible = (row: ClientRow, organizationId: string) => {
  const org = row.organization_id ? String(row.organization_id) : "";
  return !org || org === organizationId;
};

const loadPage = async (
  credentials: SaeCredentials,
  cursor: string | null,
  franquiciaNombre: string | null,
) => {
  const requestPage = (limit: number) =>
    searchSaeAbonados(credentials, {
      limit,
      cursor,
      franquiciaNombre,
      timeoutMs: 20_000,
    });

  try {
    return await requestPage(DIRECTORY_PAGE_LIMIT);
  } catch (error) {
    try {
      return await requestPage(15);
    } catch (retryError) {
      throw retryError instanceof Error ? retryError : error;
    }
  }
};

const findBySaeId = async (
  supabase: SupabaseClient,
  saeId: string,
  organizationId: string,
) => {
  const { data, error } = await supabase
    .from("clients")
    .select(CLIENT_SELECT)
    .eq("sae_abonado_id", saeId)
    .limit(10);

  if (error) throw new Error(error.message);
  return ((data || []) as ClientRow[]).filter((row) => eligible(row, organizationId));
};

const findByCedula = async (
  supabase: SupabaseClient,
  cedula: string,
  organizationId: string,
) => {
  const { data, error } = await supabase
    .from("clients")
    .select(CLIENT_SELECT)
    .eq("cedula", cedula)
    .limit(10);

  if (error) throw new Error(error.message);
  return ((data || []) as ClientRow[]).filter((row) => eligible(row, organizationId));
};

const dedupeClients = (rows: ClientRow[]) => {
  const byId = new Map<number, ClientRow>();
  for (const row of rows) byId.set(row.id, row);
  return [...byId.values()];
};

const findByPhone = async (
  supabase: SupabaseClient,
  phone: string,
  organizationId: string,
) => {
  const orFilter = buildPhoneOrFilter(["phone", "whatsapp_id"], phone);
  if (!orFilter) return [];

  const { data, error } = await supabase
    .from("clients")
    .select(CLIENT_SELECT)
    .or(orFilter)
    .limit(20);
  if (error) throw new Error(error.message);

  return ((data || []) as ClientRow[]).filter(
    (row) =>
      eligible(row, organizationId) &&
      (phonesMatch(row.phone, phone) || phonesMatch(row.whatsapp_id, phone)),
  );
};

const findByConversationPhone = async (
  supabase: SupabaseClient,
  phone: string,
  organizationId: string,
) => {
  const orFilter = buildPhoneOrFilter(["customer_phone"], phone);
  if (!orFilter) return [];

  const { data, error } = await supabase
    .from("conversations")
    .select("client_id, customer_phone")
    .not("client_id", "is", null)
    .or(orFilter)
    .limit(20);
  if (error) throw new Error(error.message);

  const ids = [
    ...new Set(
      (data || [])
        .filter((row) => phonesMatch(String(row.customer_phone || ""), phone))
        .map((row) => Number(row.client_id))
        .filter((id) => Number.isInteger(id) && id > 0),
    ),
  ];
  if (!ids.length) return [];

  const loaded = await supabase.from("clients").select(CLIENT_SELECT).in("id", ids);
  if (loaded.error) throw new Error(loaded.error.message);
  return ((loaded.data || []) as ClientRow[]).filter((row) => eligible(row, organizationId));
};

const emptyResult = (
  status: UpsertResult["status"],
  extra?: Partial<UpsertResult>,
): UpsertResult => ({
  status,
  linkedByPhone: false,
  cedulaOnly: false,
  message: null,
  ...extra,
});

const insertClient = async (
  supabase: SupabaseClient,
  item: SaeAbonadoListItem,
  organizationId: string,
  phone: string | null,
) => {
  const name = String(item.nombreAbonado || "").trim();
  const row = {
    name,
    phone,
    zone: item.direccionServicio || "Sin asignar",
    plan: "Sin asignar",
    account: directoryAccountStatus(item.estado),
    cedula: digitsOnly(item.cedula) || null,
    sae_abonado_id: String(item.abonadoId || "").trim() || null,
    nro_contrato: item.nroContrato,
    franquicia: item.franquiciaNombre,
    organization_id: organizationId,
    color: "#4f8ef7",
    bg: "rgba(79,142,247,.15)",
    initials: initialsFor(name),
  };

  let { error } = await supabase.from("clients").insert(row);
  if (error && isMissingNroContratoColumn(error.message)) {
    const retry = await supabase.from("clients").insert(withoutNroContrato(row));
    error = retry.error;
  }
  if (!error) return emptyResult("created");
  if (error.code === "23505") {
    return emptyResult("conflict", {
      message: "La cédula o el id SAE ya pertenecen a otro cliente",
    });
  }
  if (String(error.message || "").toLowerCase().includes("phone")) {
    const base = isMissingNroContratoColumn(error.message) ? withoutNroContrato(row) : row;
    const retry = await supabase.from("clients").insert({ ...base, phone: "" });
    if (!retry.error) return emptyResult("created");
    if (retry.error.code === "23505") {
      return emptyResult("conflict", {
        message: "La cédula o el id SAE ya pertenecen a otro cliente",
      });
    }
    throw new Error(retry.error.message);
  }
  throw new Error(error.message);
};

const clearDirectoryShell = async (supabase: SupabaseClient, shellId: number) => {
  const { error } = await supabase
    .from("clients")
    .update({ sae_abonado_id: null, cedula: null })
    .eq("id", shellId);
  if (error) throw new Error(error.message);
};

const deleteDirectoryShellIfOrphan = async (supabase: SupabaseClient, shellId: number) => {
  const { count, error } = await supabase
    .from("conversations")
    .select("id", { count: "exact", head: true })
    .eq("client_id", shellId);
  if (error || count) return;
  await supabase.from("clients").delete().eq("id", shellId);
};

const upsertAbonado = async (
  supabase: SupabaseClient,
  item: SaeAbonadoListItem,
  organizationId: string,
  options?: { finalizePhone?: boolean },
): Promise<UpsertResult> => {
  const name = String(item.nombreAbonado || "").trim();
  const cedula = digitsOnly(item.cedula);
  const saeId = String(item.abonadoId || "").trim();
  const phone = usableSaePhone(item);
  if (!name || (!cedula && !saeId)) return emptyResult("skipped");

  const bySae = saeId ? await findBySaeId(supabase, saeId, organizationId) : [];
  const byCedula = cedula ? await findByCedula(supabase, cedula, organizationId) : [];
  const byPhone = phone
    ? dedupeClients([
        ...(await findByPhone(supabase, phone, organizationId)),
        ...(await findByConversationPhone(supabase, phone, organizationId)),
      ])
    : [];

  const decision = decideSaeDirectoryLink({
    item,
    bySae,
    byCedula,
    byPhone,
    finalizePhone: Boolean(options?.finalizePhone),
  });

  if (decision.action === "skip") return emptyResult("skipped");
  if (decision.action === "conflict") {
    return emptyResult("conflict", { message: decision.message });
  }
  if (decision.action === "create") {
    const created = await insertClient(supabase, item, organizationId, decision.phone);
    return {
      ...created,
      cedulaOnly: created.status === "created" && decision.cedulaOnly,
    };
  }

  const existing =
    [...bySae, ...byCedula, ...byPhone].find((row) => row.id === decision.clientId) || null;
  if (!existing) return emptyResult("skipped");

  const patch = buildDirectoryClientPatch(existing, item, organizationId, phone);
  if (!Object.keys(patch).length && !decision.releaseShellId) {
    return emptyResult("updated", {
      linkedByPhone: decision.linkedByPhone,
      cedulaOnly: decision.cedulaOnly,
    });
  }

  if (decision.releaseShellId) {
    await clearDirectoryShell(supabase, decision.releaseShellId);
  }

  if (Object.keys(patch).length) {
    let { error } = await supabase.from("clients").update(patch).eq("id", existing.id);
    if (error && isMissingNroContratoColumn(error.message)) {
      const retry = await supabase
        .from("clients")
        .update(withoutNroContrato(patch))
        .eq("id", existing.id);
      error = retry.error;
    }
    if (error) {
      if (decision.releaseShellId) {
        await supabase
          .from("clients")
          .update({
            sae_abonado_id: saeId || null,
            cedula: cedula || null,
          })
          .eq("id", decision.releaseShellId);
      }
      if (error.code === "23505") {
        return emptyResult("conflict", {
          message: "La cédula o el id SAE ya pertenecen a otro cliente",
        });
      }
      throw new Error(error.message);
    }
  }

  if (decision.releaseShellId) {
    await deleteDirectoryShellIfOrphan(supabase, decision.releaseShellId);
  }

  return emptyResult("updated", {
    linkedByPhone: decision.linkedByPhone,
    cedulaOnly: decision.cedulaOnly,
  });
};

const tallyAbonado = (
  counts: SyncCounts,
  errors: SyncError[],
  item: SaeAbonadoListItem,
  result: UpsertResult,
) => {
  if (result.status === "created") counts.created += 1;
  else if (result.status === "updated") counts.updated += 1;
  else if (result.status === "skipped") counts.skipped += 1;
  else {
    counts.conflicts += 1;
    errors.push({
      cedula: digitsOnly(item.cedula) || null,
      sae_abonado_id: item.abonadoId,
      message: result.message || "No se pudo guardar el abonado",
    });
  }
  if (result.linkedByPhone) counts.linkedByPhone += 1;
  if (result.cedulaOnly) counts.cedulaOnly += 1;
};

export const importSaeDirectoryPage = async (input: {
  supabase: SupabaseClient;
  organizationId: string;
  cursor?: string | null;
  runId?: string | null;
  franchiseId?: string | null;
}) => {
  const requestedFranchise = String(input.franchiseId || "").trim() || null;
  let credentialOrganizationId = input.organizationId;
  const franchiseName = SAE_IMPORT_FRANCHISE;
  let destinationOverride: string | null = null;

  if (requestedFranchise) {
    const franchise = await loadOrganization(input.supabase, requestedFranchise);
    if (!franchise) throw new Error("No se encontró la franquicia");
    const parentId = franchise.parent_organization_id
      ? String(franchise.parent_organization_id)
      : "";
    if (
      String(franchise.id) !== input.organizationId &&
      parentId !== input.organizationId
    ) {
      throw new Error("La franquicia no pertenece a esta organización");
    }
    if (!isSaeImportFranchise(franchise.sae_franchise_name)) {
      throw new Error("En este CRM solo se importan los clientes de la franquicia CUA");
    }
    const name = String(franchise.name || "la franquicia").trim() || "la franquicia";
    const connection = await loadSaeCredentials(input.supabase, String(franchise.id));
    if (!connection.credentials || connection.row?.status !== "connected") {
      throw new Error(
        `SAE no está conectado en ${name}. Agrega sus credenciales antes de importar.`,
      );
    }
    credentialOrganizationId = String(franchise.id);
    destinationOverride = String(franchise.id);
  }

  const connection = await loadSaeCredentials(input.supabase, credentialOrganizationId);
  if (!connection.credentials || connection.row?.status !== "connected") {
    const organization = await loadOrganization(input.supabase, credentialOrganizationId);
    const name = String(organization?.name || "la organización").trim();
    throw new Error(
      requestedFranchise
        ? `SAE no está conectado en ${name}. Agrega sus credenciales antes de importar.`
        : "SAE no está conectado",
    );
  }

  const children = destinationOverride
    ? []
    : await listChildFranchises(input.supabase, input.organizationId);

  let runId = input.runId || null;
  let storedCounts = emptyCounts();
  let storedErrors: SyncError[] = [];
  let page = 0;

  if (runId) {
    const { data, error } = await input.supabase
      .from("client_directory_sync_runs")
      .select("*")
      .eq("id", runId)
      .eq("organization_id", input.organizationId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new Error("No se encontró la corrida de importación");
    if (data.status === "done") {
      return {
        ok: true as const,
        runId,
        provider: "sae" as const,
        status: "done" as const,
        phase: "list" as const,
        cursor: null,
        page: Number(data.page) || 0,
        done: true,
        counts: parseCounts(data.counts),
        errors: Array.isArray(data.errors) ? data.errors : [],
      };
    }
    storedCounts = parseCounts(data.counts);
    storedErrors = Array.isArray(data.errors) ? (data.errors as SyncError[]) : [];
    page = Number(data.page) || 0;
  } else {
    const { data, error } = await input.supabase
      .from("client_directory_sync_runs")
      .insert({
        organization_id: input.organizationId,
        provider: "sae",
        status: "running",
        cursor: null,
        page: 0,
        counts: emptyCounts(),
        errors: [],
        franchise: SAE_IMPORT_FRANCHISE,
      })
      .select("id")
      .maybeSingle<{ id: string }>();
    if (error || !data) throw new Error(error?.message || "No se pudo abrir la importación");
    runId = data.id;
  }

  const cursor = String(input.cursor || "").trim();
  const phoneAfterId = readPhonePassCursor(cursor);
  const pageCursor = !cursor || cursor === "start" ? null : cursor;

  const destinationFor = (franquiciaNombre: string | null) => {
    let destinationId = destinationOverride || input.organizationId;
    if (!destinationOverride && franquiciaNombre) {
      const child = children.find(
        (candidate) =>
          candidate.sae_franchise_name &&
          saeFranchiseNamesMatch(String(candidate.sae_franchise_name), franquiciaNombre),
      );
      if (child?.id) destinationId = String(child.id);
    }
    return destinationId;
  };

  const organizationIds = () => {
    const ids = new Set<string>([destinationOverride || input.organizationId]);
    if (!destinationOverride) {
      for (const child of children) {
        if (child.id) ids.add(String(child.id));
      }
    }
    return [...ids];
  };

  const persist = async (result: {
    ok: boolean;
    error?: string;
    status: "done" | "incomplete" | "error";
    phase: "list" | "phones";
    cursor: string | null;
    page: number;
    done: boolean;
    counts: SyncCounts;
    errors: SyncError[];
    logs?: SyncLog[];
    total?: number | null;
  }) => {
    await input.supabase
      .from("client_directory_sync_runs")
      .update({
        status: result.status,
        cursor: result.cursor,
        page: result.page,
        counts: result.counts,
        errors: result.errors,
        updated_at: new Date().toISOString(),
      })
      .eq("id", runId);

    if (!result.ok) {
      return {
        ok: false as const,
        error: result.error || "No se pudo importar el padrón",
        runId,
        provider: "sae" as const,
        status: result.status,
        phase: result.phase,
        cursor: result.cursor,
        page: result.page,
        done: result.done,
        counts: result.counts,
        errors: result.errors,
        logs: result.logs || [],
        total: result.total ?? null,
      };
    }

    return {
      ok: true as const,
      runId,
      provider: "sae" as const,
      status: result.status,
      phase: result.phase,
      cursor: result.cursor,
      page: result.page,
      done: result.done,
      counts: result.counts,
      errors: result.errors,
      logs: result.logs || [],
      total: result.total ?? null,
    };
  };

  if (phoneAfterId !== null) {
    const pageCounts = emptyCounts();
    const pageErrors: SyncError[] = [];
    const pageLogs: SyncLog[] = [];
    let batch: ClientRow[] = [];
    try {
      batch = await loadClientsMissingPhone(
        input.supabase,
        organizationIds(),
        phoneAfterId,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "No se pudo leer clientes sin teléfono";
      const errors = [...storedErrors, { cedula: null, sae_abonado_id: null, message }].slice(-100);
      return persist({
        ok: false,
        error: message,
        status: "error",
        phase: "phones",
        cursor: pageCursor,
        page,
        done: false,
        counts: storedCounts,
        errors,
      });
    }

    for (const client of batch) {
      if (!isSaeImportFranchise(client.franquicia)) {
        pageCounts.skipped += 1;
        pageLogs.push({
          status: "skipped",
          message: formatSubscriberLog({
            subscriber: subscriberLabel({ abonadoId: client.sae_abonado_id }),
            name: client.name,
            status: "skipped",
            detail: "otra franquicia",
          }),
        });
        continue;
      }
      const saeId = String(client.sae_abonado_id || "").trim();
      if (!saeId) {
        pageCounts.skipped += 1;
        continue;
      }

      try {
        const detail = await getSaeAbonado(connection.credentials, saeId);
        const item = readDetailAbonado(detail, client);
        if (!isSaeImportFranchise(item.franquiciaNombre)) {
          pageCounts.skipped += 1;
          pageLogs.push(logOutcome(item, emptyResult("skipped")));
          continue;
        }
        const destinationId = String(
          client.organization_id || destinationOverride || input.organizationId,
        );
        const outcome = await upsertAbonado(input.supabase, item, destinationId, {
          finalizePhone: true,
        });
        tallyAbonado(pageCounts, pageErrors, item, outcome);
        pageLogs.push(logOutcome(item, outcome));
      } catch (error) {
        const message = error instanceof Error ? error.message : "No se pudo leer el teléfono SAE";
        pageCounts.conflicts += 1;
        pageErrors.push({
          cedula: digitsOnly(client.cedula) || null,
          sae_abonado_id: saeId,
          message,
        });
        pageLogs.push({
          status: "error",
          message: formatSubscriberLog({
            subscriber: subscriberLabel({ abonadoId: saeId }),
            name: client.name,
            status: "error",
            detail: message,
          }),
        });
      }
    }

    const lastId = batch.length ? batch[batch.length - 1].id : phoneAfterId;
    const done = batch.length < SAE_PHONE_PASS_BATCH;
    const counts = addCounts(storedCounts, pageCounts);
    const errors = [...storedErrors, ...pageErrors].slice(-100);
    return persist({
      ok: true,
      status: done ? "done" : "incomplete",
      phase: "phones",
      cursor: done ? null : phonePassCursor(lastId),
      page: page + 1,
      done,
      counts,
      errors,
      logs: pageLogs,
    });
  }

  let fetched: Awaited<ReturnType<typeof loadPage>>;
  try {
    fetched = await loadPage(connection.credentials, pageCursor, franchiseName);
  } catch (error) {
    const message = error instanceof Error ? error.message : "No se pudo leer el padrón";
    const errors = [...storedErrors, { cedula: null, sae_abonado_id: null, message }].slice(-100);
    return persist({
      ok: false,
      error: message,
      status: "error",
      phase: "list",
      cursor: pageCursor,
      page,
      done: false,
      counts: storedCounts,
      errors,
    });
  }

  const pageCounts = emptyCounts();
  const pageErrors: SyncError[] = [];
  const pageLogs: SyncLog[] = [];

  for (const raw of fetched.data) {
    pageCounts.scanned += 1;
    const read = readAbonado(raw);
    const item = prepareDirectoryAbonado(read, franchiseName);
    if (!item) {
      pageCounts.skipped += 1;
      pageLogs.push({
        status: "skipped",
        message: formatSubscriberLog({
          subscriber: subscriberLabel(read),
          name: read.nombreAbonado,
          status: "skipped",
          detail: read.franquiciaNombre ? `franquicia ${read.franquiciaNombre}` : "sin franquicia CUA",
        }),
      });
      continue;
    }

    try {
      const outcome = await upsertAbonado(
        input.supabase,
        item,
        destinationFor(item.franquiciaNombre),
      );
      tallyAbonado(pageCounts, pageErrors, item, outcome);
      pageLogs.push(logOutcome(item, outcome));
    } catch (error) {
      const message = error instanceof Error ? error.message : "No se pudo guardar el abonado";
      pageCounts.conflicts += 1;
      pageErrors.push({
        cedula: digitsOnly(item.cedula) || null,
        sae_abonado_id: item.abonadoId,
        message,
      });
      pageLogs.push(logOutcome(item, emptyResult("conflict", { message })));
    }
  }

  const saeNext = fetched.pagination?.nextPageToken || null;
  const stalled = Boolean(saeNext && pageCursor && saeNext === pageCursor);
  if (stalled) {
    pageErrors.push({
      cedula: null,
      sae_abonado_id: null,
      message: "SAE repitió la misma página y se cortó el listado para no quedar en un bucle.",
    });
  }
  const counts = addCounts(storedCounts, pageCounts);
  const errors = [...storedErrors, ...pageErrors].slice(-100);
  return persist({
    ok: true,
    status: "incomplete",
    phase: "list",
    cursor: !saeNext || stalled ? phonePassCursor(0) : saeNext,
    page: page + 1,
    done: false,
    counts,
    errors,
    logs: pageLogs,
    total: fetched.pagination?.total ?? null,
  });
};

const loadClientsMissingPhone = async (
  supabase: SupabaseClient,
  organizationIds: string[],
  afterId: number,
) => {
  let query = supabase
    .from("clients")
    .select(CLIENT_SELECT)
    .not("sae_abonado_id", "is", null)
    .or("phone.is.null,phone.eq.")
    .gt("id", afterId)
    .order("id", { ascending: true })
    .limit(SAE_PHONE_PASS_BATCH);

  query =
    organizationIds.length === 1
      ? query.eq("organization_id", organizationIds[0])
      : query.in("organization_id", organizationIds);

  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data || []) as ClientRow[];
};

const readDetailAbonado = (payload: unknown, client: ClientRow): SaeAbonadoListItem => {
  const wrapped =
    payload && typeof payload === "object" && "data" in payload
      ? (payload as { data?: unknown }).data
      : null;
  const item = readAbonado(wrapped ?? payload);
  return {
    ...item,
    abonadoId: item.abonadoId || client.sae_abonado_id,
    cedula: item.cedula || client.cedula,
    nombreAbonado: item.nombreAbonado || client.name,
    franquiciaNombre: item.franquiciaNombre || client.franquicia,
  };
};
