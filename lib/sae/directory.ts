import type { SupabaseClient } from "@supabase/supabase-js";
import {
  directoryAccountStatus,
  digitsOnly,
  keepAbonadoForFranchise,
  readAbonado,
  saeFranchiseNamesMatch,
  type SaeAbonadoListItem,
} from "./contract";
import { searchSaeAbonados, type SaeCredentials } from "./http";
import { listChildFranchises, loadOrganization, loadSaeCredentials } from "./store";

type SyncCounts = {
  created: number;
  updated: number;
  skipped: number;
  conflicts: number;
};

type SyncError = {
  cedula: string | null;
  sae_abonado_id: string | null;
  message: string;
};

type ClientRow = {
  id: number;
  name: string | null;
  phone: string | null;
  zone: string | null;
  plan: string | null;
  account: string | null;
  cedula: string | null;
  sae_abonado_id: string | null;
  franquicia: string | null;
  organization_id: string | null;
};

const emptyCounts = (): SyncCounts => ({
  created: 0,
  updated: 0,
  skipped: 0,
  conflicts: 0,
});

const parseCounts = (value: unknown): SyncCounts => {
  const row = value && typeof value === "object" ? (value as Partial<SyncCounts>) : {};
  return {
    created: Number(row.created) || 0,
    updated: Number(row.updated) || 0,
    skipped: Number(row.skipped) || 0,
    conflicts: Number(row.conflicts) || 0,
  };
};

const addCounts = (left: SyncCounts, right: SyncCounts): SyncCounts => ({
  created: left.created + right.created,
  updated: left.updated + right.updated,
  skipped: left.skipped + right.skipped,
  conflicts: left.conflicts + right.conflicts,
});

const isBlank = (value: unknown) => !String(value ?? "").trim();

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
    });

  try {
    return await requestPage(100);
  } catch (error) {
    try {
      return await requestPage(40);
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
    .select("id, name, phone, zone, plan, account, cedula, sae_abonado_id, franquicia, organization_id")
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
    .select("id, name, phone, zone, plan, account, cedula, sae_abonado_id, franquicia, organization_id")
    .eq("cedula", cedula)
    .limit(10);

  if (error) throw new Error(error.message);
  return ((data || []) as ClientRow[]).filter((row) => eligible(row, organizationId));
};

const upsertAbonado = async (
  supabase: SupabaseClient,
  item: SaeAbonadoListItem,
  organizationId: string,
): Promise<"created" | "updated" | "skipped" | "conflict"> => {
  const name = String(item.nombreAbonado || "").trim();
  const cedula = digitsOnly(item.cedula);
  const saeId = String(item.abonadoId || "").trim();
  if (!name) return "skipped";
  if (!cedula && !saeId) return "skipped";

  const bySae = saeId ? await findBySaeId(supabase, saeId, organizationId) : [];
  const byCedula = cedula ? await findByCedula(supabase, cedula, organizationId) : [];
  const saeClient = bySae[0] || null;
  const cedulaClients = byCedula;

  if (saeClient && cedulaClients.some((client) => client.id !== saeClient.id)) {
    return "conflict";
  }
  if (!saeClient && cedulaClients.length > 1) return "conflict";

  const existing = saeClient || cedulaClients[0] || null;
  const franquicia = item.franquiciaNombre;
  const account = directoryAccountStatus(item.estado);
  const zone = item.direccionServicio || "Sin asignar";

  if (!existing) {
    const payload = {
      name,
      phone: null,
      zone,
      plan: "Sin asignar",
      account,
      cedula: cedula || null,
      sae_abonado_id: saeId || null,
      franquicia,
      organization_id: organizationId,
      color: "#4f8ef7",
      bg: "rgba(79,142,247,.15)",
      initials: initialsFor(name),
    };
    const { error } = await supabase.from("clients").insert(payload);
    if (error) {
      if (error.code === "23505") return "conflict";
      if (String(error.message || "").toLowerCase().includes("phone")) {
        const retry = await supabase.from("clients").insert({ ...payload, phone: "" });
        if (retry.error) {
          if (retry.error.code === "23505") return "conflict";
          throw new Error(retry.error.message);
        }
        return "created";
      }
      throw new Error(error.message);
    }
    return "created";
  }

  const next: Record<string, unknown> = {};
  if (isBlank(existing.organization_id)) next.organization_id = organizationId;
  if (isBlank(existing.name)) next.name = name;
  if (isBlank(existing.cedula) && cedula) next.cedula = cedula;
  if (isBlank(existing.zone)) next.zone = zone;
  if (isBlank(existing.plan)) next.plan = "Sin asignar";
  if (isBlank(existing.account)) next.account = account;
  if (isBlank(existing.sae_abonado_id) && saeId) next.sae_abonado_id = saeId;
  if (franquicia) next.franquicia = franquicia;

  if (!Object.keys(next).length) return "updated";

  const { error } = await supabase.from("clients").update(next).eq("id", existing.id);
  if (error) {
    if (error.code === "23505") return "conflict";
    throw new Error(error.message);
  }
  return "updated";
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
  let franchiseName: string | null = null;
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
    const name = String(franchise.name || "la franquicia").trim() || "la franquicia";
    if (!String(franchise.sae_franchise_name || "").trim()) {
      throw new Error("Esta franquicia no tiene el nombre SAE configurado");
    }
    const connection = await loadSaeCredentials(input.supabase, String(franchise.id));
    if (!connection.credentials || connection.row?.status !== "connected") {
      throw new Error(
        `SAE no está conectado en ${name}. Agrega sus credenciales antes de importar.`,
      );
    }
    credentialOrganizationId = String(franchise.id);
    franchiseName = String(franchise.sae_franchise_name).trim();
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
        franchise: requestedFranchise,
      })
      .select("id")
      .maybeSingle<{ id: string }>();
    if (error || !data) throw new Error(error?.message || "No se pudo abrir la importación");
    runId = data.id;
  }

  const cursor = String(input.cursor || "").trim();
  const pageCursor = !cursor || cursor === "start" ? null : cursor;

  let fetched: Awaited<ReturnType<typeof loadPage>>;
  try {
    fetched = await loadPage(connection.credentials, pageCursor, franchiseName);
  } catch (error) {
    const message = error instanceof Error ? error.message : "No se pudo leer el padrón";
    const errors = [...storedErrors, { cedula: null, sae_abonado_id: null, message }].slice(-100);
    await input.supabase
      .from("client_directory_sync_runs")
      .update({
        status: "error",
        cursor: pageCursor,
        errors,
        updated_at: new Date().toISOString(),
      })
      .eq("id", runId);
    return {
      ok: false as const,
      error: message,
      runId,
      provider: "sae" as const,
      status: "error" as const,
      cursor: pageCursor,
      page,
      done: false,
      counts: storedCounts,
      errors,
    };
  }

  const pageCounts = emptyCounts();
  const pageErrors: SyncError[] = [];

  for (const raw of fetched.data) {
    const item = readAbonado(raw);
    if (!keepAbonadoForFranchise(item.franquiciaNombre, franchiseName)) continue;

    let destinationId = destinationOverride || input.organizationId;
    if (!destinationOverride && item.franquiciaNombre) {
      const child = children.find(
        (candidate) =>
          candidate.sae_franchise_name &&
          saeFranchiseNamesMatch(String(candidate.sae_franchise_name), item.franquiciaNombre || ""),
      );
      if (child?.id) destinationId = String(child.id);
    }

    try {
      const outcome = await upsertAbonado(input.supabase, item, destinationId);
      if (outcome === "created") pageCounts.created += 1;
      else if (outcome === "updated") pageCounts.updated += 1;
      else if (outcome === "skipped") pageCounts.skipped += 1;
      else {
        pageCounts.conflicts += 1;
        pageErrors.push({
          cedula: digitsOnly(item.cedula) || null,
          sae_abonado_id: item.abonadoId,
          message: "La cédula y el id SAE apuntan a clientes distintos",
        });
      }
    } catch (error) {
      pageCounts.conflicts += 1;
      pageErrors.push({
        cedula: digitsOnly(item.cedula) || null,
        sae_abonado_id: item.abonadoId,
        message: error instanceof Error ? error.message : "No se pudo guardar el abonado",
      });
    }
  }

  const nextCursor = fetched.pagination?.nextPageToken || null;
  const done = !nextCursor;
  const counts = addCounts(storedCounts, pageCounts);
  const errors = [...storedErrors, ...pageErrors].slice(-100);
  const status = done ? "done" : "incomplete";
  const nextPage = page + 1;

  await input.supabase
    .from("client_directory_sync_runs")
    .update({
      status,
      cursor: nextCursor,
      page: nextPage,
      counts,
      errors,
      updated_at: new Date().toISOString(),
    })
    .eq("id", runId);

  return {
    ok: true as const,
    runId,
    provider: "sae" as const,
    status,
    cursor: nextCursor,
    page: nextPage,
    done,
    counts,
    errors,
  };
};
