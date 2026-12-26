import type { SupabaseClient } from "@supabase/supabase-js";
import { readAbonado } from "@/lib/sae/contract";
import { getSaeAbonado } from "@/lib/sae/http";
import { isMissingNroContratoColumn } from "@/lib/sae/nro-contrato";
import { loadSaeCredentials } from "@/lib/sae/store";
import { getAllOnusDetails } from "./http";
import {
  ONU_CATALOG_PAGE_SIZE,
  ONU_LINK_BATCH,
  clientSubscriberCode,
  decideOnuLink,
  looksLikeSubscriberCode,
  subscriberOnuKey,
  type CatalogOnu,
} from "./onu-match";
import { linkClientOnu } from "./onus";
import { loadSmartOltCredentials } from "./store";

/** Menos clientes por tanda: cada uno puede pedir su número a SAE. */
const ONU_MATCH_BATCH = 40;

export type OnuLinkStatus = "pendiente" | "vinculado" | "no_encontrado" | "conflicto";
export type OnuLinkPhase = "enqueue" | "catalog" | "match";

export type OnuLinkCounts = {
  pendiente: number;
  vinculado: number;
  noEncontrado: number;
  conflicto: number;
};

export type OnuLinkListItem = {
  clientId: number;
  name: string | null;
  cedula: string | null;
  subscriberNumber: string | null;
  status: OnuLinkStatus;
  onuExternalIds: string[];
  message: string | null;
};

export type OnuLinkLog = {
  status: "ok" | "error" | "skipped";
  message: string;
};

const LIST_PAGE_SIZE = 50;
const QUERY_CHUNK = 80;

type RunRow = {
  id: string;
  status: string;
  phase: OnuLinkPhase;
  cursor: string | null;
  page: number;
  counts: unknown;
};

const emptyCounts = (): OnuLinkCounts => ({
  pendiente: 0,
  vinculado: 0,
  noEncontrado: 0,
  conflicto: 0,
});

const chunk = <T>(items: T[], size: number) => {
  const groups: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    groups.push(items.slice(index, index + size));
  }
  return groups;
};

const mapPool = async <T>(items: T[], size: number, worker: (item: T) => Promise<void>) => {
  if (!items.length) return;
  let cursor = 0;
  const run = async () => {
    while (cursor < items.length) {
      const current = items[cursor];
      cursor += 1;
      await worker(current);
    }
  };
  const width = Math.min(size, items.length);
  await Promise.all(Array.from({ length: width }, () => run()));
};

const readCatalogPages = (value: unknown) => {
  const record = value && typeof value === "object" ? (value as { catalogPages?: unknown }) : {};
  const pages = Number(record.catalogPages);
  return Number.isInteger(pages) && pages > 0 ? pages : null;
};

const cursorFor = (phase: OnuLinkPhase, value: number) => `${phase}:${value}`;

const readCursorValue = (cursor: string | null, phase: OnuLinkPhase) => {
  const raw = String(cursor || "");
  const [prefix, numberRaw] = raw.split(":");
  if (prefix !== phase) return phase === "catalog" ? 1 : 0;
  const number = Number(numberRaw);
  if (!Number.isInteger(number) || number < 0) return phase === "catalog" ? 1 : 0;
  return phase === "catalog" ? Math.max(1, number) : number;
};

const loadCounts = async (
  supabase: SupabaseClient,
  organizationId: string,
): Promise<OnuLinkCounts> => {
  const counts = emptyCounts();
  const statuses: OnuLinkStatus[] = ["pendiente", "vinculado", "no_encontrado", "conflicto"];
  await Promise.all(
    statuses.map(async (status) => {
      const { count, error } = await supabase
        .from("smartolt_onu_link_items")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", organizationId)
        .eq("status", status);
      if (error) throw new Error(error.message);
      if (status === "no_encontrado") counts.noEncontrado = count || 0;
      else if (status === "conflicto") counts.conflicto = count || 0;
      else counts[status] = count || 0;
    }),
  );
  return counts;
};

const loadRun = async (
  supabase: SupabaseClient,
  organizationId: string,
  runId: string,
) => {
  const { data, error } = await supabase
    .from("smartolt_onu_link_runs")
    .select("id, status, phase, cursor, page, counts")
    .eq("id", runId)
    .eq("organization_id", organizationId)
    .maybeSingle<RunRow>();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("No se encontró la corrida de vinculación");
  return data;
};

const openRun = async (supabase: SupabaseClient, organizationId: string) => {
  const { data, error } = await supabase
    .from("smartolt_onu_link_runs")
    .insert({
      organization_id: organizationId,
      status: "running",
      phase: "enqueue",
      cursor: cursorFor("enqueue", 0),
      page: 0,
      counts: emptyCounts(),
    })
    .select("id")
    .maybeSingle<{ id: string }>();
  if (error || !data) throw new Error(error?.message || "No se pudo abrir la vinculación");
  return data.id;
};

const enqueueClients = async (
  supabase: SupabaseClient,
  organizationId: string,
  afterId: number,
) => {
  const { data, error } = await supabase
    .from("clients")
    .select("id, name, sae_abonado_id")
    .eq("organization_id", organizationId)
    .gt("id", afterId)
    .order("id", { ascending: true })
    .limit(ONU_LINK_BATCH);
  if (error) throw new Error(error.message);
  const clients = (data || []) as {
    id: number;
    name: string | null;
    sae_abonado_id: string | null;
  }[];
  if (!clients.length) return { scanned: 0, lastId: afterId };

  const ids = clients.map((client) => client.id);
  const [onusResult, itemsResult] = await Promise.all([
    supabase
      .from("client_onus")
      .select("client_id")
      .eq("organization_id", organizationId)
      .in("client_id", ids),
    supabase
      .from("smartolt_onu_link_items")
      .select("client_id, status")
      .eq("organization_id", organizationId)
      .in("client_id", ids),
  ]);
  if (onusResult.error) throw new Error(onusResult.error.message);
  if (itemsResult.error) throw new Error(itemsResult.error.message);

  const withOnu = new Set(
    (onusResult.data || []).map((row) => Number(row.client_id)).filter((id) => id > 0),
  );
  const statusByClient = new Map<number, string>();
  for (const row of itemsResult.data || []) {
    statusByClient.set(Number(row.client_id), String(row.status || ""));
  }

  const now = new Date().toISOString();
  const inserts = clients.flatMap((client) => {
    if (withOnu.has(client.id) || statusByClient.has(client.id)) return [];
    return [
      {
        organization_id: organizationId,
        client_id: client.id,
        status: "pendiente",
        name_key: subscriberOnuKey(
          clientSubscriberCode({
            saeAbonadoId: client.sae_abonado_id,
          }),
        ),
        onu_external_ids: [],
        message: null,
        updated_at: now,
      },
    ];
  });

  for (const group of chunk(inserts, 200)) {
    const { error: insertError } = await supabase.from("smartolt_onu_link_items").insert(group);
    if (insertError && insertError.code !== "23505") throw new Error(insertError.message);
  }

  return { scanned: clients.length, lastId: clients[clients.length - 1].id };
};

const replaceCatalogPage = async (
  supabase: SupabaseClient,
  organizationId: string,
  page: number,
  onus: CatalogOnu[],
) => {
  if (page === 1) {
    const { error } = await supabase
      .from("smartolt_onu_catalog")
      .delete()
      .eq("organization_id", organizationId);
    if (error) throw new Error(error.message);
  }
  if (!onus.length) return;

  const now = new Date().toISOString();
  const rows = onus.map((onu) => ({
    organization_id: organizationId,
    unique_external_id: onu.uniqueExternalId,
    name: onu.name,
    name_key: onu.nameKey,
    sn: onu.sn,
    olt_name: onu.oltName,
    administrative_status: onu.administrativeStatus,
    synced_at: now,
  }));
  for (const group of chunk(rows, 200)) {
    const { error } = await supabase
      .from("smartolt_onu_catalog")
      .upsert(group, { onConflict: "organization_id,unique_external_id" });
    if (error) throw new Error(error.message);
  }
};

const rememberCatalogOnu = (index: Map<string, CatalogOnu[]>, onu: CatalogOnu) => {
  const keys = new Set<string>();
  if (looksLikeSubscriberCode(onu.nameKey)) keys.add(onu.nameKey);
  for (const token of onu.nameKey.split(" ")) {
    if (looksLikeSubscriberCode(token)) keys.add(token);
  }
  for (const key of keys) {
    const list = index.get(key) || [];
    if (!list.some((item) => item.uniqueExternalId === onu.uniqueExternalId)) {
      list.push(onu);
    }
    index.set(key, list);
  }
};

const loadCatalogBySubscriber = async (supabase: SupabaseClient, organizationId: string) => {
  const index = new Map<string, CatalogOnu[]>();
  const pageSize = 1000;
  let from = 0;
  for (;;) {
    const { data, error } = await supabase
      .from("smartolt_onu_catalog")
      .select("unique_external_id, name, name_key, sn, olt_name, administrative_status")
      .eq("organization_id", organizationId)
      .range(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    const rows = data || [];
    for (const row of rows) {
      const nameKey = String(row.name_key || "");
      const onu: CatalogOnu = {
        uniqueExternalId: String(row.unique_external_id || ""),
        name: row.name ? String(row.name) : null,
        nameKey,
        sn: row.sn ? String(row.sn) : null,
        oltName: row.olt_name ? String(row.olt_name) : null,
        administrativeStatus: row.administrative_status
          ? String(row.administrative_status)
          : null,
      };
      if (!onu.uniqueExternalId) continue;
      rememberCatalogOnu(index, onu);
    }
    if (rows.length < pageSize) break;
    from += pageSize;
  }
  return index;
};

const loadOnuOwners = async (
  supabase: SupabaseClient,
  organizationId: string,
  externalIds: string[],
) => {
  const owners = new Map<string, number | null>();
  for (const group of chunk(externalIds, QUERY_CHUNK)) {
    const { data, error } = await supabase
      .from("client_onus")
      .select("onu_external_id, client_id")
      .eq("organization_id", organizationId)
      .in("onu_external_id", group);
    if (error) throw new Error(error.message);
    for (const row of data || []) {
      const id = String(row.onu_external_id || "");
      if (!id) continue;
      const clientId = Number(row.client_id);
      owners.set(id, Number.isInteger(clientId) && clientId > 0 ? clientId : null);
    }
  }
  return owners;
};

const countSiblings = async (
  supabase: SupabaseClient,
  organizationId: string,
  nameKeys: string[],
) => {
  const counts = new Map<string, number>();
  for (const group of chunk(nameKeys, QUERY_CHUNK)) {
    const { data, error } = await supabase
      .from("smartolt_onu_link_items")
      .select("name_key")
      .eq("organization_id", organizationId)
      .in("name_key", group);
    if (error) throw new Error(error.message);
    for (const row of data || []) {
      const key = String(row.name_key || "");
      if (!key) continue;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  return counts;
};

type PendingClient = {
  clientId: number;
  name: string | null;
  saeAbonadoId: string | null;
  subscriberNumber: string | null;
  resolveError: string | null;
};

type MatchLog = OnuLinkLog;

const linkLog = (input: {
  subscriber: string | null;
  name: string | null;
  outcome: "vinculada" | "no encontrada" | "conflicto";
  detail?: string | null;
}): MatchLog => {
  const who = [input.subscriber || "sin número", input.name].filter(Boolean).join(" · ");
  if (input.outcome === "vinculada") {
    return { status: "ok", message: `${who} · vinculada` };
  }
  if (input.outcome === "conflicto") {
    return {
      status: "error",
      message: `${who} · conflicto${input.detail ? ` · ${input.detail}` : ""}`,
    };
  }
  return {
    status: "error",
    message: `${who} · no encontrada${input.detail ? ` · ${input.detail}` : ""}`,
  };
};

const readSaeDetailNumber = (payload: unknown) => {
  const wrapped =
    payload && typeof payload === "object" && "data" in payload
      ? (payload as { data?: unknown }).data
      : null;
  return String(readAbonado(wrapped ?? payload).nroContrato || "").trim() || null;
};

const rememberSubscriberNumber = async (
  supabase: SupabaseClient,
  clientId: number,
  subscriberNumber: string,
) => {
  const { error } = await supabase
    .from("clients")
    .update({ nro_contrato: subscriberNumber })
    .eq("id", clientId);
  if (error && !isMissingNroContratoColumn(error.message)) return;
};

const fillSubscriberNumbers = async (
  supabase: SupabaseClient,
  organizationId: string,
  pending: PendingClient[],
) => {
  const missing = pending.filter((client) => !client.subscriberNumber && client.saeAbonadoId);
  if (!missing.length) return;

  const loaded = await loadSaeCredentials(supabase, organizationId);
  if (!loaded.credentials || loaded.row?.status !== "connected") {
    for (const client of missing) client.resolveError = "SAE no está conectado";
    return;
  }

  await mapPool(missing, 6, async (client) => {
    const saeId = String(client.saeAbonadoId || "").trim();
    if (!saeId) return;
    try {
      const detail = await getSaeAbonado(loaded.credentials!, saeId);
      const number = readSaeDetailNumber(detail);
      if (!number) {
        client.resolveError = "SAE no devolvió el número de abonado";
        return;
      }
      client.subscriberNumber = number;
      await rememberSubscriberNumber(supabase, client.clientId, number);
    } catch (error) {
      client.resolveError =
        error instanceof Error ? error.message : "No se pudo leer el número en SAE";
    }
  });
};

const matchBatch = async (
  supabase: SupabaseClient,
  organizationId: string,
  afterId: number,
) => {
  const { data, error } = await supabase
    .from("smartolt_onu_link_items")
    .select("client_id, name_key, clients(name, sae_abonado_id)")
    .eq("organization_id", organizationId)
    .eq("status", "pendiente")
    .gt("client_id", afterId)
    .order("client_id", { ascending: true })
    .limit(ONU_MATCH_BATCH);
  if (error) throw new Error(error.message);

  const pending: PendingClient[] = [];
  for (const row of data || []) {
    const clientId = Number(row.client_id);
    if (!Number.isInteger(clientId) || clientId <= 0) continue;
    const client = Array.isArray(row.clients) ? row.clients[0] : row.clients;
    const record = client && typeof client === "object" ? client : null;
    const name = record && "name" in record && record.name ? String(record.name) : null;
    const saeAbonadoId =
      record && "sae_abonado_id" in record && record.sae_abonado_id
        ? String(record.sae_abonado_id)
        : null;
    const storedKey = looksLikeSubscriberCode(row.name_key) ? String(row.name_key) : null;
    pending.push({
      clientId,
      name,
      saeAbonadoId,
      subscriberNumber: clientSubscriberCode({ saeAbonadoId }) || storedKey,
      resolveError: null,
    });
  }
  if (!pending.length) return { scanned: 0, lastId: afterId, logs: [] as MatchLog[] };

  await fillSubscriberNumbers(supabase, organizationId, pending);

  const ownedResult = await supabase
    .from("client_onus")
    .select("client_id, onu_external_id")
    .eq("organization_id", organizationId)
    .in(
      "client_id",
      pending.map((client) => client.clientId),
    );
  if (ownedResult.error) throw new Error(ownedResult.error.message);
  const ownedByClient = new Map<number, string[]>();
  for (const row of ownedResult.data || []) {
    const clientId = Number(row.client_id);
    const externalId = String(row.onu_external_id || "");
    if (!clientId || !externalId) continue;
    const list = ownedByClient.get(clientId) || [];
    list.push(externalId);
    ownedByClient.set(clientId, list);
  }

  const now = new Date().toISOString();
  const keyed = pending.map((client) => ({
    ...client,
    nameKey: subscriberOnuKey(client.subscriberNumber),
  }));
  for (const group of chunk(keyed, 200)) {
    const { error: nameError } = await supabase.from("smartolt_onu_link_items").upsert(
      group.map((client) => ({
        organization_id: organizationId,
        client_id: client.clientId,
        status: "pendiente",
        name_key: client.nameKey,
        updated_at: now,
      })),
      { onConflict: "organization_id,client_id" },
    );
    if (nameError) throw new Error(nameError.message);
  }

  const searchable = [...new Set(keyed.map((client) => client.nameKey).filter(looksLikeSubscriberCode))];
  const [siblings, catalog] = await Promise.all([
    countSiblings(supabase, organizationId, searchable),
    loadCatalogBySubscriber(supabase, organizationId),
  ]);
  const externalIds = [...catalog.values()].flat().map((onu) => onu.uniqueExternalId);
  const owners = await loadOnuOwners(supabase, organizationId, externalIds);

  const updates: Array<{
    clientId: number;
    status: OnuLinkStatus;
    onuExternalIds: string[];
    message: string | null;
  }> = [];
  const logs: MatchLog[] = [];

  await mapPool(keyed, 8, async (client) => {
    const alreadyLinked = ownedByClient.get(client.clientId);
    if (alreadyLinked?.length) {
      updates.push({
        clientId: client.clientId,
        status: "vinculado",
        onuExternalIds: alreadyLinked,
        message: null,
      });
      logs.push(
        linkLog({
          subscriber: client.subscriberNumber,
          name: client.name,
          outcome: "vinculada",
        }),
      );
      return;
    }

    if (!client.subscriberNumber && client.resolveError) {
      updates.push({
        clientId: client.clientId,
        status: "no_encontrado",
        onuExternalIds: [],
        message: client.resolveError,
      });
      logs.push(
        linkLog({
          subscriber: client.saeAbonadoId,
          name: client.name,
          outcome: "no encontrada",
          detail: client.resolveError,
        }),
      );
      return;
    }

    const decision = decideOnuLink({
      subscriberNumber: client.subscriberNumber,
      siblingClientCount: Math.max(0, (siblings.get(client.nameKey) || 0) - 1),
      onus: catalog.get(client.nameKey) || [],
      ownerByOnu: owners,
      clientId: client.clientId,
    });
    if (decision.status === "pendiente") return;

    if (decision.status === "vinculado") {
      try {
        for (const onu of decision.onus) {
          await linkClientOnu(supabase, {
            organizationId,
            clientId: client.clientId,
            onuExternalId: onu.uniqueExternalId,
            sn: onu.sn,
            oltName: onu.oltName,
            administrativeStatus: onu.administrativeStatus,
          });
        }
        updates.push({
          clientId: client.clientId,
          status: "vinculado",
          onuExternalIds: decision.onus.map((onu) => onu.uniqueExternalId),
          message: null,
        });
        logs.push(
          linkLog({
            subscriber: client.subscriberNumber,
            name: client.name,
            outcome: "vinculada",
          }),
        );
      } catch (linkError) {
        const message =
          linkError instanceof Error
            ? linkError.message
            : "La ONU ya está vinculada a otro cliente";
        updates.push({
          clientId: client.clientId,
          status: "conflicto",
          onuExternalIds: [],
          message,
        });
        logs.push(
          linkLog({
            subscriber: client.subscriberNumber,
            name: client.name,
            outcome: "conflicto",
            detail: message,
          }),
        );
      }
      return;
    }

    const detail = "message" in decision ? decision.message ?? null : null;
    updates.push({
      clientId: client.clientId,
      status: decision.status,
      onuExternalIds: [],
      message: detail,
    });
    logs.push(
      linkLog({
        subscriber: client.subscriberNumber,
        name: client.name,
        outcome: decision.status === "conflicto" ? "conflicto" : "no encontrada",
        detail,
      }),
    );
  });

  for (const group of chunk(updates, 200)) {
    const { error: updateError } = await supabase.from("smartolt_onu_link_items").upsert(
      group.map((item) => ({
        organization_id: organizationId,
        client_id: item.clientId,
        status: item.status,
        onu_external_ids: item.onuExternalIds,
        message: item.message,
        updated_at: now,
      })),
      { onConflict: "organization_id,client_id" },
    );
    if (updateError) throw new Error(updateError.message);
  }

  return { scanned: pending.length, lastId: pending[pending.length - 1].clientId, logs };
};

export const advanceOnuLinkRun = async (input: {
  supabase: SupabaseClient;
  organizationId: string;
  runId?: string | null;
}) => {
  let runId = input.runId || null;
  let phase: OnuLinkPhase = "enqueue";
  let cursorValue = 0;
  let page = 0;
  let catalogPages: number | null = null;

  if (runId) {
    const run = await loadRun(input.supabase, input.organizationId, runId);
    if (run.status === "done") {
      return {
        ok: true as const,
        runId,
        status: "done" as const,
        phase: run.phase,
        cursor: null,
        page: run.page,
        done: true,
        counts: await loadCounts(input.supabase, input.organizationId),
      };
    }
    phase = run.phase;
    cursorValue = readCursorValue(run.cursor, phase);
    page = run.page;
    catalogPages = readCatalogPages(run.counts);
  } else {
    const { error: resetError } = await input.supabase
      .from("smartolt_onu_link_items")
      .update({ status: "pendiente", message: null, updated_at: new Date().toISOString() })
      .eq("organization_id", input.organizationId)
      .in("status", ["no_encontrado", "conflicto"]);
    if (resetError) throw new Error(resetError.message);
    runId = await openRun(input.supabase, input.organizationId);
  }

  const persist = async (result: {
    status: "done" | "incomplete" | "error";
    phase: OnuLinkPhase;
    cursor: string | null;
    page: number;
    done: boolean;
    error?: string;
    catalogPages?: number | null;
  }) => {
    const counts = await loadCounts(input.supabase, input.organizationId);
    await input.supabase
      .from("smartolt_onu_link_runs")
      .update({
        status: result.status,
        phase: result.phase,
        cursor: result.cursor,
        page: result.page,
        counts: { ...counts, catalogPages: result.catalogPages ?? catalogPages },
        error: result.error || null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", runId);
    return {
      ok: result.status !== "error",
      error: result.error,
      runId,
      status: result.status,
      phase: result.phase,
      cursor: result.cursor,
      page: result.page,
      done: result.done,
      counts,
      logs: [] as OnuLinkLog[],
    };
  };

  try {
    if (phase === "enqueue") {
      const enqueued = await enqueueClients(input.supabase, input.organizationId, cursorValue);
      const finished = enqueued.scanned < ONU_LINK_BATCH;
      const saved = await persist({
        status: "incomplete",
        phase: finished ? "catalog" : "enqueue",
        cursor: finished ? cursorFor("catalog", 1) : cursorFor("enqueue", enqueued.lastId),
        page: page + 1,
        done: false,
        catalogPages,
      });
      return {
        ...saved,
        logs: [
          {
            status: "skipped" as const,
            message: `En cola · ${enqueued.scanned} clientes revisados`,
          },
        ],
      };
    }

    if (phase === "catalog") {
      const loaded = await loadSmartOltCredentials(input.supabase, input.organizationId);
      if (!loaded.credentials || loaded.row?.status !== "connected") {
        throw new Error("SmartOLT no está conectado");
      }
      const catalogPage = await getAllOnusDetails(loaded.credentials, cursorValue);
      await replaceCatalogPage(
        input.supabase,
        input.organizationId,
        catalogPage.page,
        catalogPage.onus,
      );
      const knownPages = catalogPage.totalPages || catalogPages;
      const finished =
        !catalogPage.paginated ||
        catalogPage.onus.length < ONU_CATALOG_PAGE_SIZE ||
        (knownPages !== null && catalogPage.page >= knownPages);
      const saved = await persist({
        status: "incomplete",
        phase: finished ? "match" : "catalog",
        cursor: finished ? cursorFor("match", 0) : cursorFor("catalog", catalogPage.page + 1),
        page: catalogPage.page,
        done: false,
        catalogPages: knownPages,
      });
      return {
        ...saved,
        logs: [
          {
            status: "skipped" as const,
            message: `Inventario · página ${catalogPage.page} · ${catalogPage.onus.length} ONU`,
          },
        ],
      };
    }

    const matched = await matchBatch(input.supabase, input.organizationId, cursorValue);
    const finished = matched.scanned < ONU_MATCH_BATCH;
    const saved = await persist({
      status: finished ? "done" : "incomplete",
      phase: "match",
      cursor: finished ? null : cursorFor("match", matched.lastId),
      page: page + 1,
      done: finished,
      catalogPages,
    });
    return { ...saved, logs: matched.logs };
  } catch (error) {
    const message = error instanceof Error ? error.message : "No se pudo vincular las ONU";
    const failed = await persist({
      status: "error",
      phase,
      cursor: cursorFor(phase, cursorValue),
      page,
      done: false,
      error: message,
      catalogPages,
    });
    return { ...failed, ok: false as const, error: message };
  }
};

export const retryMissingOnuLinks = async (input: {
  supabase: SupabaseClient;
  organizationId: string;
  clientIds?: number[];
}) => {
  let query = input.supabase
    .from("smartolt_onu_link_items")
    .update(
      { status: "pendiente", message: null, updated_at: new Date().toISOString() },
      { count: "exact" },
    )
    .eq("organization_id", input.organizationId);

  if (input.clientIds?.length) {
    query = query
      .in("client_id", input.clientIds)
      .in("status", ["no_encontrado", "conflicto"]);
  } else {
    query = query.eq("status", "no_encontrado");
  }

  const { error, count } = await query;
  if (error) throw new Error(error.message);
  return {
    reset: count || 0,
    counts: await loadCounts(input.supabase, input.organizationId),
  };
};

const isLinkStatus = (value: string): value is OnuLinkStatus =>
  value === "pendiente" ||
  value === "vinculado" ||
  value === "no_encontrado" ||
  value === "conflicto";

export const listOnuLinkItems = async (input: {
  supabase: SupabaseClient;
  organizationId: string;
  status: string;
  page: number;
}) => {
  const status = isLinkStatus(input.status) ? input.status : "pendiente";
  const page = Number.isInteger(input.page) && input.page > 0 ? input.page : 1;
  const from = (page - 1) * LIST_PAGE_SIZE;
  const { data, error, count } = await input.supabase
    .from("smartolt_onu_link_items")
    .select(
      "client_id, status, name_key, onu_external_ids, message, clients(name, cedula, sae_abonado_id)",
      {
      count: "exact",
    })
    .eq("organization_id", input.organizationId)
    .eq("status", status)
    .order("client_id", { ascending: true })
    .range(from, from + LIST_PAGE_SIZE - 1);
  if (error) throw new Error(error.message);

  const items: OnuLinkListItem[] = (data || []).map((row) => {
    const client = Array.isArray(row.clients) ? row.clients[0] : row.clients;
    const record = client && typeof client === "object" ? client : null;
    return {
      clientId: Number(row.client_id),
      name: record && "name" in record && record.name ? String(record.name) : null,
      cedula: record && "cedula" in record && record.cedula ? String(record.cedula) : null,
      subscriberNumber:
        clientSubscriberCode({
          saeAbonadoId:
            record && "sae_abonado_id" in record && record.sae_abonado_id
              ? String(record.sae_abonado_id)
              : null,
        }) ||
        (looksLikeSubscriberCode(row.name_key) ? String(row.name_key).toUpperCase() : null),
      status,
      onuExternalIds: Array.isArray(row.onu_external_ids)
        ? row.onu_external_ids.map((id) => String(id))
        : [],
      message: row.message ? String(row.message) : null,
    };
  });

  return {
    items,
    status,
    page,
    pageSize: LIST_PAGE_SIZE,
    total: count || 0,
    counts: await loadCounts(input.supabase, input.organizationId),
  };
};
