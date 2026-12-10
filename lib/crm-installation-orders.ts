import type { SupabaseClient } from "@supabase/supabase-js";
import { documentDigits, phoneLast10 } from "./phone-match";
import type { TicketPriority } from "./wispro-types";

export type InstallationOrderStatus =
  | "open"
  | "scheduled"
  | "done"
  | "cancelled";

export type InstallationMediaKind = "facade" | "other";

export type InstallationOrderMedia = {
  id: string;
  mediaUrl: string;
  mediaKind: InstallationMediaKind;
  sortOrder: number;
  createdAt: string | null;
};

export type CrmInstallationOrder = {
  id: string;
  publicId: number;
  contactName: string;
  contactPhone: string | null;
  contactDocument: string | null;
  contactEmail: string | null;
  crmClientId: number | null;
  conversationId: number | null;
  addressText: string;
  mapsUrl: string | null;
  latitude: number | null;
  longitude: number | null;
  city: string | null;
  neighborhood: string | null;
  title: string;
  description: string | null;
  notes: string | null;
  priority: TicketPriority;
  status: InstallationOrderStatus;
  employeeId: string | null;
  employeeName: string | null;
  employeePhone: string | null;
  employeeDocument: string | null;
  windowStart: string | null;
  windowEnd: string | null;
  closedAt: string | null;
  resolutionNotes: string | null;
  resolutionObservation: string | null;
  resolutionSolution: string | null;
  createdBy: number | null;
  createdAt: string | null;
  updatedAt: string | null;
  media: InstallationOrderMedia[];
  hasFacade: boolean;
};

export type UpsertInstallationOrderInput = {
  id?: string;
  publicId?: number | null;
  contactName: string;
  contactPhone?: string | null;
  contactDocument?: string | null;
  contactEmail?: string | null;
  crmClientId?: number | null;
  conversationId?: number | null;
  addressText: string;
  mapsUrl?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  city?: string | null;
  neighborhood?: string | null;
  title?: string | null;
  description?: string | null;
  notes?: string | null;
  priority?: TicketPriority | null;
  status: InstallationOrderStatus;
  employeeId?: string | null;
  employeeName?: string | null;
  employeePhone?: string | null;
  employeeDocument?: string | null;
  windowStart?: string | null;
  windowEnd?: string | null;
  closedAt?: string | null;
  resolutionNotes?: string | null;
  resolutionObservation?: string | null;
  resolutionSolution?: string | null;
  createdBy?: number | null;
};

export type InstallationMediaInput = {
  mediaUrl: string;
  mediaKind?: InstallationMediaKind;
  sortOrder?: number;
};

const OPEN_STATUSES: InstallationOrderStatus[] = ["open", "scheduled"];

const mediaFromRow = (row: Record<string, unknown>): InstallationOrderMedia => ({
  id: String(row.id),
  mediaUrl: String(row.media_url || ""),
  mediaKind: ((row.media_kind as string) || "facade") as InstallationMediaKind,
  sortOrder: Number(row.sort_order) || 0,
  createdAt: (row.created_at as string | null) ?? null,
});

const fromRow = (
  row: Record<string, unknown>,
  media: InstallationOrderMedia[] = [],
): CrmInstallationOrder => ({
  id: String(row.id),
  publicId: Number(row.public_id),
  contactName: String(row.contact_name || ""),
  contactPhone: (row.contact_phone as string | null) ?? null,
  contactDocument: (row.contact_document as string | null) ?? null,
  contactEmail: (row.contact_email as string | null) ?? null,
  crmClientId: row.crm_client_id == null ? null : Number(row.crm_client_id),
  conversationId:
    row.conversation_id == null ? null : Number(row.conversation_id),
  addressText: String(row.address_text || ""),
  mapsUrl: (row.maps_url as string | null) ?? null,
  latitude: row.latitude == null ? null : Number(row.latitude),
  longitude: row.longitude == null ? null : Number(row.longitude),
  city: (row.city as string | null) ?? null,
  neighborhood: (row.neighborhood as string | null) ?? null,
  title: String(row.title || "Instalación nueva"),
  description: (row.description as string | null) ?? null,
  notes: (row.notes as string | null) ?? null,
  priority: ((row.priority as string) || "medium") as TicketPriority,
  status: String(row.status) as InstallationOrderStatus,
  employeeId: (row.employee_id as string | null) ?? null,
  employeeName: (row.employee_name as string | null) ?? null,
  employeePhone: (row.employee_phone as string | null) ?? null,
  employeeDocument: (row.employee_document as string | null) ?? null,
  windowStart: (row.window_start as string | null) ?? null,
  windowEnd: (row.window_end as string | null) ?? null,
  closedAt: (row.closed_at as string | null) ?? null,
  resolutionNotes: (row.resolution_notes as string | null) ?? null,
  resolutionObservation:
    (row.resolution_observation as string | null) ?? null,
  resolutionSolution: (row.resolution_solution as string | null) ?? null,
  createdBy: row.created_by == null ? null : Number(row.created_by),
  createdAt: (row.created_at as string | null) ?? null,
  updatedAt: (row.updated_at as string | null) ?? null,
  media,
  hasFacade: media.some(
    (item) => item.mediaKind === "facade" && Boolean(item.mediaUrl.trim()),
  ),
});

const toRow = (input: UpsertInstallationOrderInput) => ({
  ...(input.id ? { id: input.id } : {}),
  ...(input.publicId != null && input.publicId > 0
    ? { public_id: input.publicId }
    : {}),
  contact_name: input.contactName,
  contact_phone: input.contactPhone ?? null,
  contact_phone_last10: phoneLast10(input.contactPhone),
  contact_document: input.contactDocument ?? null,
  contact_email: input.contactEmail ?? null,
  crm_client_id: input.crmClientId ?? null,
  conversation_id: input.conversationId ?? null,
  address_text: input.addressText,
  maps_url: input.mapsUrl ?? null,
  latitude: input.latitude ?? null,
  longitude: input.longitude ?? null,
  city: input.city ?? null,
  neighborhood: input.neighborhood ?? null,
  title: input.title?.trim() || "Instalación nueva",
  description: input.description ?? null,
  notes: input.notes ?? null,
  priority: input.priority || "medium",
  status: input.status,
  employee_id: input.employeeId ?? null,
  employee_name: input.employeeName ?? null,
  employee_phone: input.employeePhone ?? null,
  employee_phone_last10: phoneLast10(input.employeePhone),
  employee_document: input.employeeDocument ?? null,
  employee_document_digits: documentDigits(input.employeeDocument),
  window_start: input.windowStart ?? null,
  window_end: input.windowEnd ?? null,
  closed_at: input.closedAt ?? null,
  resolution_notes: input.resolutionNotes ?? null,
  resolution_observation: input.resolutionObservation ?? null,
  resolution_solution: input.resolutionSolution ?? null,
  created_by: input.createdBy ?? null,
  updated_at: new Date().toISOString(),
});

const loadMediaForOrders = async (
  supabase: SupabaseClient,
  orderIds: string[],
) => {
  if (!orderIds.length) return new Map<string, InstallationOrderMedia[]>();

  const { data, error } = await supabase
    .from("crm_installation_order_media")
    .select("*")
    .in("installation_order_id", orderIds)
    .order("sort_order", { ascending: true });

  if (error) {
    throw new Error(error.message || "No se pudieron cargar las fotos");
  }

  const byOrder = new Map<string, InstallationOrderMedia[]>();
  for (const row of data || []) {
    const orderId = String(
      (row as Record<string, unknown>).installation_order_id,
    );
    const current = byOrder.get(orderId) || [];
    current.push(mediaFromRow(row as Record<string, unknown>));
    byOrder.set(orderId, current);
  }
  return byOrder;
};

export const listInstallationOrderMedia = async (
  supabase: SupabaseClient,
  orderId: string,
) => {
  const { data, error } = await supabase
    .from("crm_installation_order_media")
    .select("*")
    .eq("installation_order_id", orderId)
    .order("sort_order", { ascending: true });

  if (error) {
    throw new Error(error.message || "No se pudieron cargar las fotos");
  }

  return (data || []).map((row) =>
    mediaFromRow(row as Record<string, unknown>),
  );
};

export const replaceInstallationOrderMedia = async (
  supabase: SupabaseClient,
  orderId: string,
  media: InstallationMediaInput[],
) => {
  const { error: deleteError } = await supabase
    .from("crm_installation_order_media")
    .delete()
    .eq("installation_order_id", orderId);

  if (deleteError) {
    throw new Error(deleteError.message || "No se pudieron actualizar las fotos");
  }

  const rows = media
    .map((item, index) => ({
      installation_order_id: orderId,
      media_url: item.mediaUrl.trim(),
      media_kind: item.mediaKind || "facade",
      sort_order: item.sortOrder ?? index,
    }))
    .filter((item) => item.media_url);

  if (!rows.length) return [] as InstallationOrderMedia[];

  const { data, error } = await supabase
    .from("crm_installation_order_media")
    .insert(rows)
    .select("*");

  if (error) {
    throw new Error(error.message || "No se pudieron guardar las fotos");
  }

  return (data || []).map((row) =>
    mediaFromRow(row as Record<string, unknown>),
  );
};

export const getInstallationOrderById = async (
  supabase: SupabaseClient,
  id: string,
) => {
  const { data, error } = await supabase
    .from("crm_installation_orders")
    .select("*")
    .eq("id", id)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || "No se pudo leer la orden de instalación");
  }
  if (!data) return null;

  const media = await listInstallationOrderMedia(supabase, String(data.id));
  return fromRow(data as Record<string, unknown>, media);
};

export const createInstallationOrder = async (
  supabase: SupabaseClient,
  input: UpsertInstallationOrderInput,
  media: InstallationMediaInput[] = [],
) => {
  const row = toRow(input);
  const { data, error } = await supabase
    .from("crm_installation_orders")
    .insert(row)
    .select("*")
    .single();

  if (error) {
    throw new Error(error.message || "No se pudo crear la orden de instalación");
  }

  const orderId = String(data.id);
  const savedMedia = await replaceInstallationOrderMedia(
    supabase,
    orderId,
    media,
  );
  return fromRow(data as Record<string, unknown>, savedMedia);
};

export const updateInstallationOrder = async (
  supabase: SupabaseClient,
  id: string,
  patch: Partial<UpsertInstallationOrderInput>,
  media?: InstallationMediaInput[] | null,
) => {
  const existing = await getInstallationOrderById(supabase, id);
  if (!existing) {
    throw new Error("No existe esa orden de instalación");
  }

  const nextInput: UpsertInstallationOrderInput = {
    id: existing.id,
    publicId: existing.publicId,
    contactName: patch.contactName ?? existing.contactName,
    contactPhone:
      patch.contactPhone !== undefined
        ? patch.contactPhone
        : existing.contactPhone,
    contactDocument:
      patch.contactDocument !== undefined
        ? patch.contactDocument
        : existing.contactDocument,
    contactEmail:
      patch.contactEmail !== undefined
        ? patch.contactEmail
        : existing.contactEmail,
    crmClientId:
      patch.crmClientId !== undefined ? patch.crmClientId : existing.crmClientId,
    conversationId:
      patch.conversationId !== undefined
        ? patch.conversationId
        : existing.conversationId,
    addressText: patch.addressText ?? existing.addressText,
    mapsUrl: patch.mapsUrl !== undefined ? patch.mapsUrl : existing.mapsUrl,
    latitude: patch.latitude !== undefined ? patch.latitude : existing.latitude,
    longitude:
      patch.longitude !== undefined ? patch.longitude : existing.longitude,
    city: patch.city !== undefined ? patch.city : existing.city,
    neighborhood:
      patch.neighborhood !== undefined
        ? patch.neighborhood
        : existing.neighborhood,
    title: patch.title !== undefined ? patch.title : existing.title,
    description:
      patch.description !== undefined ? patch.description : existing.description,
    notes: patch.notes !== undefined ? patch.notes : existing.notes,
    priority: patch.priority ?? existing.priority,
    status: patch.status ?? existing.status,
    employeeId:
      patch.employeeId !== undefined ? patch.employeeId : existing.employeeId,
    employeeName:
      patch.employeeName !== undefined
        ? patch.employeeName
        : existing.employeeName,
    employeePhone:
      patch.employeePhone !== undefined
        ? patch.employeePhone
        : existing.employeePhone,
    employeeDocument:
      patch.employeeDocument !== undefined
        ? patch.employeeDocument
        : existing.employeeDocument,
    windowStart:
      patch.windowStart !== undefined ? patch.windowStart : existing.windowStart,
    windowEnd:
      patch.windowEnd !== undefined ? patch.windowEnd : existing.windowEnd,
    closedAt: patch.closedAt !== undefined ? patch.closedAt : existing.closedAt,
    resolutionNotes:
      patch.resolutionNotes !== undefined
        ? patch.resolutionNotes
        : existing.resolutionNotes,
    resolutionObservation:
      patch.resolutionObservation !== undefined
        ? patch.resolutionObservation
        : existing.resolutionObservation,
    resolutionSolution:
      patch.resolutionSolution !== undefined
        ? patch.resolutionSolution
        : existing.resolutionSolution,
    createdBy: existing.createdBy,
  };

  const { data, error } = await supabase
    .from("crm_installation_orders")
    .update(toRow(nextInput))
    .eq("id", id)
    .select("*")
    .single();

  if (error) {
    throw new Error(
      error.message || "No se pudo actualizar la orden de instalación",
    );
  }

  let savedMedia = existing.media;
  if (media !== undefined && media !== null) {
    savedMedia = await replaceInstallationOrderMedia(supabase, id, media);
  }

  return fromRow(data as Record<string, unknown>, savedMedia);
};

export const deleteInstallationOrder = async (
  supabase: SupabaseClient,
  id: string,
) => {
  const { error } = await supabase
    .from("crm_installation_orders")
    .delete()
    .eq("id", id);

  if (error) {
    throw new Error(
      error.message || "No se pudo eliminar la orden de instalación",
    );
  }
  return true;
};

export const listInstallationOrders = async (
  supabase: SupabaseClient,
  input?: { status?: InstallationOrderStatus[] },
) => {
  let query = supabase
    .from("crm_installation_orders")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(200);

  if (input?.status?.length) {
    query = query.in("status", input.status);
  }

  const { data, error } = await query;
  if (error) {
    throw new Error(
      error.message || "No se pudieron listar las órdenes de instalación",
    );
  }

  const rows = data || [];
  const mediaByOrder = await loadMediaForOrders(
    supabase,
    rows.map((row) => String((row as Record<string, unknown>).id)),
  );

  return rows.map((row) => {
    const record = row as Record<string, unknown>;
    const id = String(record.id);
    return fromRow(record, mediaByOrder.get(id) || []);
  });
};

export type TechnicianInstallationScope = "pending" | "done" | "all";

export const listInstallationOrdersForEmployee = async (
  supabase: SupabaseClient,
  employeeId: string,
  options?: {
    scope?: TechnicianInstallationScope;
    limit?: number;
    phoneLast10?: string | null;
  },
): Promise<CrmInstallationOrder[]> => {
  const scope = options?.scope || "pending";
  const limit = Math.min(
    100,
    Math.max(1, options?.limit ?? (scope === "done" ? 15 : 20)),
  );

  let statuses: InstallationOrderStatus[];
  if (scope === "done") {
    statuses = ["done"];
  } else if (scope === "all") {
    statuses = ["open", "scheduled", "done"];
  } else {
    statuses = OPEN_STATUSES;
  }

  let query = supabase
    .from("crm_installation_orders")
    .select("*")
    .in("status", statuses);

  if (employeeId.startsWith("supervisor-phone:")) {
    const digits = employeeId.replace("supervisor-phone:", "").trim();
    query = query.eq("employee_phone_last10", digits);
  } else if (options?.phoneLast10) {
    query = query.or(
      `employee_id.eq.${employeeId},employee_phone_last10.eq.${options.phoneLast10}`,
    );
  } else {
    query = query.eq("employee_id", employeeId);
  }

  if (scope === "done") {
    const since = new Date(
      Date.now() - 7 * 24 * 60 * 60 * 1000,
    ).toISOString();
    query = query
      .gte("closed_at", since)
      .order("closed_at", { ascending: false, nullsFirst: false });
  } else {
    query = query.order("window_start", {
      ascending: true,
      nullsFirst: false,
    });
  }

  const { data, error } = await query.limit(limit);
  if (error) {
    throw new Error(
      error.message || "No se pudieron leer las instalaciones del técnico",
    );
  }

  const rows = data || [];
  const mediaByOrder = await loadMediaForOrders(
    supabase,
    rows.map((row) => String((row as Record<string, unknown>).id)),
  );

  return rows.map((row) => {
    const record = row as Record<string, unknown>;
    const id = String(record.id);
    return fromRow(record, mediaByOrder.get(id) || []);
  });
};

export const listAllOpenTeamInstallations = async (
  supabase: SupabaseClient,
  options?: {
    scope?: TechnicianInstallationScope;
    limit?: number;
  },
): Promise<CrmInstallationOrder[]> => {
  const scope = options?.scope || "pending";
  const limit = Math.min(200, Math.max(1, options?.limit ?? 100));

  let statuses: InstallationOrderStatus[];
  if (scope === "done") {
    statuses = ["done"];
  } else if (scope === "all") {
    statuses = ["open", "scheduled", "done"];
  } else {
    statuses = OPEN_STATUSES;
  }

  let query = supabase
    .from("crm_installation_orders")
    .select("*")
    .in("status", statuses)
    .not("employee_id", "is", null);

  if (scope === "done") {
    const since = new Date(
      Date.now() - 7 * 24 * 60 * 60 * 1000,
    ).toISOString();
    query = query
      .gte("closed_at", since)
      .order("closed_at", { ascending: false, nullsFirst: false });
  } else {
    query = query.order("window_start", {
      ascending: true,
      nullsFirst: false,
    });
  }

  const { data, error } = await query.limit(limit);
  if (error) {
    throw new Error(
      error.message || "No se pudieron leer las instalaciones del equipo",
    );
  }

  const rows = data || [];
  const mediaByOrder = await loadMediaForOrders(
    supabase,
    rows.map((row) => String((row as Record<string, unknown>).id)),
  );

  return rows.map((row) => {
    const record = row as Record<string, unknown>;
    const id = String(record.id);
    return fromRow(record, mediaByOrder.get(id) || []);
  });
};

export const finalizeInstallationOrder = async (
  supabase: SupabaseClient,
  input: {
    id: string;
    resolutionObservation: string;
    resolutionSolution?: string | null;
  },
) => {
  const existing = await getInstallationOrderById(supabase, input.id);
  if (!existing) {
    throw new Error("No existe esa orden de instalación");
  }
  if (existing.status === "done" || existing.status === "cancelled") {
    throw new Error("Esta orden ya está cerrada");
  }

  return updateInstallationOrder(supabase, input.id, {
    status: "done",
    closedAt: new Date().toISOString(),
    resolutionObservation: input.resolutionObservation,
    resolutionSolution: input.resolutionSolution ?? null,
    resolutionNotes: input.resolutionObservation,
  });
};

export const isOpenInstallationStatus = (status: InstallationOrderStatus) =>
  OPEN_STATUSES.includes(status);

export const stripMediaUrlsForList = (
  order: CrmInstallationOrder,
): CrmInstallationOrder => ({
  ...order,
  media: order.media.map((item) => ({
    ...item,
    mediaUrl: "",
  })),
  hasFacade: order.hasFacade || order.media.length > 0,
});
