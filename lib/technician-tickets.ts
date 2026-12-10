import type { SupabaseClient } from "@supabase/supabase-js";
import { orderKindLabels } from "@/app/crm/_lib/wispro-caso-schema";
import {
  listAllOpenTeamInstallations,
  listInstallationOrdersForEmployee,
  type CrmInstallationOrder,
} from "./crm-installation-orders";
import {
  listAllOpenTeamCasos,
  listCasosForEmployee,
  type TechnicianTicketScope,
} from "./crm-wispro-casos";
import { recordTechnicianEvent, updateTechnicianReportOffset } from "./crm-technicians";
import { matchTechnicianTicketDetail } from "./match-technician-ticket";
import { type MatchedWisproEmployee } from "./match-wispro-employee";
import { phoneLast10 } from "./phone-match";
import { resolveTechnicianByName } from "./resolve-technician-by-name";
import { technicianDeliveryFollowUp } from "./technician-delivery-text";
import {
  getCaracasDateKey,
  looksLikeTechnicianNextPage,
  looksLikeTechnicianResend,
  parseTemporalDateFilter,
  parseTechnicianQueueKind,
  parseTechnicianTicketDetailQuery,
  parseTechnicianTicketScope,
  technicianFirstName,
  type TechnicianQueueKind,
  type TemporalDateFilter,
} from "./technician-identity";
import { formatTechnicianNameMatchMessage } from "./technician-name-match";
import {
  formatScheduleDateKey,
  formatSupervisorTeamTicketsReport,
  buildTechnicianTicketCardPlan,
  formatTechnicianList,
  type TechnicianReportCaso,
} from "./technician-report";
import {
  sendWhatsAppImageFromUrl,
  sendWhatsAppText,
} from "./whatsapp-outbound";
import type { CrmWisproCaso } from "./wispro-types";

const PAGE_SIZE = 8;

export const TECHNICIAN_TOOL_NAMES = [
  "list_my_pending_tickets",
  "get_my_ticket_detail",
  "finalize_my_ticket",
] as const;

export const SUPERVISOR_TOOL_NAMES = [
  "get_technician_assigned_tickets",
] as const;

export type TechnicianTicketDelivery = {
  ok: boolean;
  identified: boolean;
  message: string;
  count: number;
  delivered: number;
  remaining: number;
  offset: number;
};

const emptyDelivery = (
  input: Partial<TechnicianTicketDelivery> & { message: string },
): TechnicianTicketDelivery => ({
  ok: false,
  identified: true,
  count: 0,
  delivered: 0,
  remaining: 0,
  offset: 0,
  ...input,
});

const toTechnicianReport = (caso: CrmWisproCaso): TechnicianReportCaso => ({
  wisproPublicId: caso.wisproPublicId,
  kindLabel:
    caso.kind && caso.kind in orderKindLabels
      ? orderKindLabels[caso.kind as keyof typeof orderKindLabels]
      : "Visita técnica",
  clientName: caso.clientName,
  clientPhone: caso.clientPhone,
  cause: caso.cause,
  title: caso.title,
  addressText: caso.addressText,
  mapsUrl: caso.mapsUrl,
  latitude: caso.latitude,
  longitude: caso.longitude,
  windowStart: caso.windowStart,
  windowEnd: caso.windowEnd,
  facadeMediaUrl: caso.facadeMediaUrl,
  status: caso.status,
  closedAt: caso.closedAt,
  priority: caso.priority,
  employeeName: caso.employeeName,
  resolutionObservation: caso.resolutionObservation,
  resolutionSolution: caso.resolutionSolution,
  clientStatus: caso.clientStatus,
  resolutionNotes: caso.resolutionNotes,
  source: "ticket",
  sourceId: caso.wisproIssueId,
});

const toInstallationReport = (
  order: CrmInstallationOrder,
): TechnicianReportCaso => {
  const facadeUrls = order.media
    .map((item) => item.mediaUrl.trim())
    .filter(Boolean);
  return {
    wisproPublicId: order.publicId,
    kindLabel: "Instalación nueva",
    clientName: order.contactName,
    clientPhone: order.contactPhone,
    cause: order.description || order.title,
    title: order.title,
    addressText: order.addressText,
    mapsUrl: order.mapsUrl,
    latitude: order.latitude,
    longitude: order.longitude,
    windowStart: order.windowStart,
    windowEnd: order.windowEnd,
    facadeMediaUrl: facadeUrls[0] || null,
    facadeMediaUrls: facadeUrls,
    status: order.status,
    closedAt: order.closedAt,
    priority: order.priority,
    employeeName: order.employeeName,
    resolutionObservation: order.resolutionObservation,
    resolutionSolution: order.resolutionSolution,
    clientStatus: null,
    resolutionNotes: order.resolutionNotes,
    source: "installation",
    sourceId: order.id,
  };
};

const sortReportsBySchedule = (reports: TechnicianReportCaso[]) =>
  [...reports].sort((left, right) => {
    const leftTime = left.windowStart
      ? new Date(left.windowStart).getTime()
      : Number.POSITIVE_INFINITY;
    const rightTime = right.windowStart
      ? new Date(right.windowStart).getTime()
      : Number.POSITIVE_INFINITY;
    if (leftTime !== rightTime) return leftTime - rightTime;
    return (left.wisproPublicId || 0) - (right.wisproPublicId || 0);
  });

const filterReportsByTemporal = (
  reports: TechnicianReportCaso[],
  temporal: TemporalDateFilter,
  scope: TechnicianTicketScope,
) => {
  if (temporal !== "today" && temporal !== "tomorrow") return reports;
  const dayKey = getCaracasDateKey(temporal === "tomorrow" ? 1 : 0);
  return reports.filter((item) => {
    const dateToCheck =
      scope === "done" ? item.closedAt || item.windowStart : item.windowStart;
    return formatScheduleDateKey(dateToCheck) === dayKey;
  });
};

const loadTechnicianWorkQueue = async (
  supabase: SupabaseClient,
  employeeId: string,
  options?: {
    scope?: TechnicianTicketScope;
    limit?: number;
    phoneLast10?: string | null;
    queueKind?: TechnicianQueueKind;
  },
): Promise<
  | { reports: TechnicianReportCaso[]; message?: undefined }
  | { reports: null; message: string }
> => {
  const scope = options?.scope || "pending";
  const queueKind = options?.queueKind || "all";
  const includeTickets = queueKind === "all" || queueKind === "tickets";
  const includeInstallations =
    queueKind === "all" || queueKind === "installations";

  try {
    const [tickets, installations] = await Promise.all([
      includeTickets
        ? listCasosForEmployee(supabase, employeeId, {
            scope,
            limit: options?.limit,
            phoneLast10: options?.phoneLast10,
          })
        : Promise.resolve([] as CrmWisproCaso[]),
      includeInstallations
        ? listInstallationOrdersForEmployee(supabase, employeeId, {
            scope,
            limit: options?.limit,
            phoneLast10: options?.phoneLast10,
          })
        : Promise.resolve([] as CrmInstallationOrder[]),
    ]);

    return {
      reports: sortReportsBySchedule([
        ...tickets.map(toTechnicianReport),
        ...installations.map(toInstallationReport),
      ]),
    };
  } catch (error) {
    return {
      reports: null,
      message:
        error instanceof Error
          ? error.message
          : "No se pudieron leer los trabajos del técnico",
    };
  }
};

const sendTechnicianTicketCard = async (input: {
  supabase: SupabaseClient;
  conversationId: number;
  to: string;
  report: TechnicianReportCaso;
}) => {
  const plan = buildTechnicianTicketCardPlan(input.report);
  const metadata = {
    engine: "ai",
    action: "technician_report",
    ticket: input.report.wisproPublicId,
    source: input.report.source || "ticket",
  };

  await sendWhatsAppText({
    to: input.to,
    body: plan.text,
    supabase: input.supabase,
    conversationId: input.conversationId,
    metadata,
  });

  const facadeUrls = plan.facadeUrls?.length
    ? plan.facadeUrls
    : plan.facadeUrl
      ? [plan.facadeUrl]
      : [];

  for (const [index, imageUrl] of facadeUrls.slice(0, 4).entries()) {
    try {
      await sendWhatsAppImageFromUrl({
        to: input.to,
        imageUrl,
        caption:
          facadeUrls.length > 1
            ? `${plan.facadeCaption} (${index + 1}/${Math.min(facadeUrls.length, 4)})`
            : plan.facadeCaption,
        supabase: input.supabase,
        conversationId: input.conversationId,
        metadata: { ...metadata, action: "technician_report_facade" },
      });
    } catch (error) {
      console.warn("[TECHNICIAN_TICKETS] facade_image_skipped", error);
    }
  }
};

export const listPendingTechnicianWork = async (
  supabase: SupabaseClient,
  employeeId: string,
) => {
  const loaded = await loadTechnicianWorkQueue(supabase, employeeId, {
    scope: "pending",
  });
  if (!loaded.reports) {
    throw new Error(loaded.message || "No se pudieron leer los trabajos pendientes");
  }
  return loaded.reports;
};

export const listAndMatchTechnicianWork = async (
  supabase: SupabaseClient,
  employeeId: string,
  input: { publicId?: number | null; clientName?: string | null },
) => {
  const pending = await listPendingTechnicianWork(supabase, employeeId);
  return {
    pending,
    matches: matchTechnicianTicketDetail(pending, {
      publicId: input.publicId,
      clientName: input.clientName,
    }),
  };
};

export const deliverTechnicianPendingTickets = async (input: {
  supabase: SupabaseClient;
  conversationId: number;
  to: string;
  employee: MatchedWisproEmployee;
  technicianId?: string | null;
  inboundText?: string | null;
  storedOffset?: number;
  justVerified?: boolean;
  scope?: TechnicianTicketScope;
  temporal?: TemporalDateFilter;
  queueKind?: TechnicianQueueKind;
}): Promise<TechnicianTicketDelivery> => {
  const scope = input.scope || parseTechnicianTicketScope(input.inboundText);
  const temporal =
    input.temporal || parseTemporalDateFilter(input.inboundText);
  const queueKind =
    input.queueKind || parseTechnicianQueueKind(input.inboundText);
  const phone10 = phoneLast10(input.employee.phone);
  const loaded = await loadTechnicianWorkQueue(input.supabase, input.employee.id, {
    scope,
    phoneLast10: phone10,
    queueKind,
  });
  if (!loaded.reports) {
    return emptyDelivery({
      message: loaded.message || "No se pudieron leer los trabajos",
    });
  }

  const all = filterReportsByTemporal(loaded.reports, temporal, scope);
  const storedOffset = Math.max(0, input.storedOffset || 0);
  const offset = looksLikeTechnicianNextPage(input.inboundText)
    ? storedOffset >= all.length
      ? 0
      : storedOffset
    : 0;
  const page = all.slice(offset, offset + PAGE_SIZE);
  const firstName = technicianFirstName(input.employee.name);
  const workLabel =
    queueKind === "installations"
      ? "instalaciones"
      : queueKind === "tickets"
        ? "tickets"
        : "trabajos";

  if (!page.length) {
    await updateTechnicianReportOffset(input.supabase, input.conversationId, 0);
    const todayKey = getCaracasDateKey(0);
    const emptyMsg =
      offset > 0
        ? `No hay más ${workLabel} en este lote.`
        : input.employee.isSupervisor
          ? `Hola ${firstName}, no tienes ${workLabel} pendientes asignados a tu nombre. Escribe «tickets» para ver el listado del equipo o «tickets de [Nombre]» para consultar a un técnico.`
          : scope === "done"
            ? `Hola ${firstName}, no tienes ${workLabel} resueltos en los últimos 7 días. Puedes consultar tus pendientes.`
            : temporal === "today"
              ? `Hola ${firstName}, no tienes ${workLabel} agendados para hoy (${todayKey}).`
              : `Hola ${firstName}, no tienes ${workLabel} pendientes asignados.`;
    return emptyDelivery({
      ok: true,
      message: emptyMsg,
    });
  }

  const remaining = Math.max(0, all.length - offset - page.length);
  const reports = page;
  const heading =
    temporal === "today"
      ? queueKind === "installations"
        ? `Tienes ${all.length} instalación${all.length === 1 ? "" : "es"} para hoy:`
        : `Tienes ${all.length} ${workLabel} para hoy:`
      : undefined;

  try {
    await sendWhatsAppText({
      to: input.to,
      body: formatTechnicianList(reports, {
        startIndex: offset,
        remaining,
        scope,
        heading,
      }),
      supabase: input.supabase,
      conversationId: input.conversationId,
      metadata: {
        engine: "ai",
        action: "technician_report_index",
        queueKind,
        temporal,
      },
    });
  } catch (error) {
    return emptyDelivery({
      message:
        error instanceof Error
          ? error.message
          : "No se pudo enviar el listado al técnico",
      count: all.length,
      remaining,
      offset,
    });
  }

  await updateTechnicianReportOffset(
    input.supabase,
    input.conversationId,
    offset + page.length,
  );

  await recordTechnicianEvent(input.supabase, {
    technicianId: input.technicianId ?? null,
    conversationId: input.conversationId,
    event: "tickets_delivered",
    method: looksLikeTechnicianResend(input.inboundText) ? "resend" : "pending",
    metadata: {
      delivered: reports.length,
      remaining,
      count: all.length,
      mode: "list",
      scope,
      temporal,
      queueKind,
    },
  });

  return {
    ok: true,
    identified: true,
    message: technicianDeliveryFollowUp({
      delivered: reports.length,
      remaining,
    }),
    count: all.length,
    delivered: reports.length,
    remaining,
    offset: offset + page.length,
  };
};

export const deliverTechnicianTicketDetail = async (input: {
  supabase: SupabaseClient;
  conversationId: number;
  to: string;
  employee: MatchedWisproEmployee;
  technicianId?: string | null;
  inboundText?: string | null;
  publicId?: number | null;
  clientName?: string | null;
  listIndex?: number | null;
}): Promise<TechnicianTicketDelivery> => {
  const queueKind = parseTechnicianQueueKind(input.inboundText);
  const loaded = await loadTechnicianWorkQueue(input.supabase, input.employee.id, {
    scope: "pending",
    queueKind,
  });
  if (!loaded.reports) {
    return emptyDelivery({
      message: loaded.message || "No se pudieron leer los trabajos pendientes",
    });
  }

  const all = loaded.reports;
  const parsed = parseTechnicianTicketDetailQuery(input.inboundText);
  const query = {
    publicId: input.publicId ?? parsed.publicId,
    clientName: input.clientName ?? parsed.clientName,
    listIndex: input.listIndex ?? parsed.listIndex,
  };
  const hasFilter =
    query.publicId != null ||
    Boolean(query.clientName?.trim()) ||
    query.listIndex != null;
  const matches = matchTechnicianTicketDetail(all, query);

  if (!all.length) {
    return emptyDelivery({
      ok: true,
      message: "No tienes tickets ni instalaciones pendientes asignadas.",
    });
  }

  if (!matches.length) {
    return {
      ok: true,
      identified: true,
      message: hasFilter
        ? "No encontré ese caso en tu cola. Escribe el número o el nombre de la lista."
        : "¿De cuál caso necesitas la ficha? Escribe el número o el nombre de la lista.",
      count: all.length,
      delivered: 0,
      remaining: all.length,
      offset: 0,
    };
  }

  if (matches.length > 1) {
    return {
      ok: true,
      identified: true,
      message: formatTechnicianList(matches, {
        heading: "Hay varios casos con ese dato:",
      }),
      count: all.length,
      delivered: 0,
      remaining: all.length,
      offset: 0,
    };
  }

  const target = matches[0];
  try {
    await sendTechnicianTicketCard({
      supabase: input.supabase,
      conversationId: input.conversationId,
      to: input.to,
      report: target,
    });
  } catch (error) {
    return emptyDelivery({
      message:
        error instanceof Error
          ? error.message
          : "No se pudo enviar la ficha del trabajo",
      count: all.length,
      remaining: all.length,
    });
  }

  await recordTechnicianEvent(input.supabase, {
    technicianId: input.technicianId ?? null,
    conversationId: input.conversationId,
    event: "ticket_detail_delivered",
    method: "detail",
    metadata: {
      public_id: target.wisproPublicId,
      client_name: target.clientName,
      source: target.source || "ticket",
      source_id: target.sourceId,
    },
  });

  return {
    ok: true,
    identified: true,
    message: "",
    count: all.length,
    delivered: 1,
    remaining: Math.max(0, all.length - 1),
    offset: 0,
  };
};

export type MonitoredTechnicianQueue = TechnicianTicketDelivery & {
  technicianName: string | null;
  technicianId: string | null;
  candidates: Array<{ id: string; name: string }>;
  suggestions: Array<{ id: string; name: string; score: number }>;
  matchStatus: "resolved" | "ambiguous" | "not_found" | null;
  matchedBy: string | null;
  score: number | null;
  tickets: Array<{
    public_id: number | null;
    client_name: string | null;
    cause: string | null;
    address: string | null;
    status: string;
  }>;
};

const emptyMonitoredQueue = (
  input: Partial<MonitoredTechnicianQueue> & { message: string },
): MonitoredTechnicianQueue => ({
  ok: false,
  identified: true,
  count: 0,
  delivered: 0,
  remaining: 0,
  offset: 0,
  technicianName: null,
  technicianId: null,
  candidates: [],
  suggestions: [],
  matchStatus: null,
  matchedBy: null,
  score: null,
  tickets: [],
  ...input,
});

export const deliverMonitoredTechnicianTickets = async (input: {
  supabase: SupabaseClient;
  conversationId: number;
  to: string;
  supervisor: MatchedWisproEmployee;
  technicianId?: string | null;
  technicianName: string;
  deliver?: boolean;
  scope?: TechnicianTicketScope;
  temporal?: TemporalDateFilter;
  inboundText?: string | null;
}): Promise<MonitoredTechnicianQueue> => {
  const deliver = input.deliver !== false;
  const scope: TechnicianTicketScope =
    input.scope || parseTechnicianTicketScope(input.inboundText) || "pending";
  const temporal: TemporalDateFilter =
    input.temporal || parseTemporalDateFilter(input.inboundText);

  let resolved;
  try {
    resolved = await resolveTechnicianByName(input.supabase, input.technicianName);
  } catch (error) {
    return emptyMonitoredQueue({
      message:
        error instanceof Error
          ? error.message
          : "No se pudo buscar al técnico",
    });
  }

  if (resolved.status !== "resolved") {
    const names =
      resolved.status === "ambiguous"
        ? resolved.candidates.map((item) => item.employee.name)
        : [];
    return emptyMonitoredQueue({
      ok: true,
      matchStatus: resolved.status,
      candidates:
        resolved.status === "ambiguous"
          ? resolved.candidates.map((item) => ({
              id: item.employee.id,
              name: item.employee.name,
            }))
          : [],
      suggestions:
        resolved.status === "not_found"
          ? resolved.suggestions.map((item) => ({
              id: item.employee.id,
              name: item.employee.name,
              score: item.score,
            }))
          : [],
      message:
        formatTechnicianNameMatchMessage(input.technicianName, resolved) ||
        (names.length
          ? `Hay varios: ${names.join(", ")}. ¿Cuál?`
          : `No encontré «${input.technicianName.trim()}».`),
    });
  }

  const target = resolved.employee;
  const queueKind = parseTechnicianQueueKind(input.inboundText);
  const loaded = await loadTechnicianWorkQueue(input.supabase, target.id, {
    scope,
    limit: scope === "done" ? 50 : 25,
    queueKind,
  });
  if (!loaded.reports) {
    return emptyMonitoredQueue({
      message: loaded.message || "No se pudieron leer los trabajos del técnico",
      technicianName: target.name,
      technicianId: target.id,
    });
  }

  let dateTitle: string | undefined;
  let filteredCasos = loaded.reports;

  if (temporal === "today") {
    const todayKey = getCaracasDateKey(0);
    dateTitle = `de Hoy (${todayKey})`;
    filteredCasos = filterReportsByTemporal(loaded.reports, "today", scope);
  } else if (temporal === "tomorrow") {
    const tomorrowKey = getCaracasDateKey(1);
    dateTitle = `de Mañana (${tomorrowKey})`;
    filteredCasos = filterReportsByTemporal(loaded.reports, "tomorrow", scope);
  }

  const tickets = filteredCasos.map((caso) => ({
    public_id: caso.wisproPublicId,
    client_name: caso.clientName,
    cause: caso.cause || caso.title,
    address: caso.addressText,
    status: caso.status || "open",
  }));
  const firstName = target.name.trim() || "el técnico";

  if (!filteredCasos.length) {
    let emptyMsg: string;
    if (scope === "done") {
      if (temporal === "today") {
        const todayKey = getCaracasDateKey(0);
        emptyMsg = `${firstName} no tiene trabajos resueltos el día de hoy (${todayKey}). Puedes consultar sus pendientes.`;
      } else if (temporal === "tomorrow") {
        const tomorrowKey = getCaracasDateKey(1);
        emptyMsg = `${firstName} no tiene trabajos resueltos para mañana (${tomorrowKey}).`;
      } else {
        emptyMsg = `${firstName} no tiene trabajos resueltos en los últimos 7 días. Puedes consultar sus pendientes.`;
      }
    } else if (scope === "all") {
      emptyMsg = `${firstName} no tiene trabajos registrados.`;
    } else {
      if (temporal === "today") {
        const todayKey = getCaracasDateKey(0);
        emptyMsg = loaded.reports.length > 0
          ? `${firstName} no tiene trabajos agendados para hoy (${todayKey}). Tiene ${loaded.reports.length} pendientes en otras fechas o por definir.`
          : `${firstName} no tiene trabajos agendados para hoy (${todayKey}).`;
      } else if (temporal === "tomorrow") {
        const tomorrowKey = getCaracasDateKey(1);
        emptyMsg = `${firstName} no tiene trabajos agendados para mañana (${tomorrowKey}).`;
      } else {
        emptyMsg = `${firstName} no tiene tickets ni instalaciones pendientes asignadas.`;
      }
    }
    return {
      ok: true,
      identified: true,
      message: emptyMsg,
      count: 0,
      delivered: 0,
      remaining: 0,
      offset: 0,
      technicianName: target.name,
      technicianId: target.id,
      candidates: [],
      suggestions: [],
      matchStatus: "resolved",
      matchedBy: resolved.matchedBy,
      score: resolved.score,
      tickets,
    };
  }

  const reports = filteredCasos.map((c) => ({
    ...c,
    employeeName: c.employeeName || target.name,
  }));
  const body = formatSupervisorTeamTicketsReport(reports, {
    dateTitle,
    totalUnfilteredCount: loaded.reports.length,
    temporalFilter: temporal,
    scope,
    technicianName: target.name,
  });

  if (deliver) {
    try {
      await sendWhatsAppText({
        to: input.to,
        body,
        supabase: input.supabase,
        conversationId: input.conversationId,
        metadata: {
          engine: "ai",
          action: "supervisor_technician_queue",
          technician: target.id,
          scope,
          temporal,
        },
      });
    } catch (error) {
      return emptyMonitoredQueue({
        message:
          error instanceof Error
            ? error.message
            : "No se pudo enviar el listado al supervisor",
        technicianName: target.name,
        technicianId: target.id,
        tickets,
        count: filteredCasos.length,
      });
    }
  }

  await recordTechnicianEvent(input.supabase, {
    technicianId: input.technicianId ?? null,
    conversationId: input.conversationId,
    event: "supervisor_inspected_technician",
    method: deliver ? "list" : "summary",
    metadata: {
      target_employee_id: target.id,
      target_name: target.name,
      count: filteredCasos.length,
      supervisor_employee_id: input.supervisor.id,
      scope,
      temporal,
    },
  });

  return {
    ok: true,
    identified: true,
    message: deliver ? "" : body,
    count: filteredCasos.length,
    delivered: deliver ? filteredCasos.length : 0,
    remaining: 0,
    offset: 0,
    technicianName: target.name,
    technicianId: target.id,
    candidates: [],
    suggestions: [],
    matchStatus: "resolved",
    matchedBy: resolved.matchedBy,
    score: resolved.score,
    tickets,
  };
};

export const deliverSupervisorTeamTickets = async (input: {
  supabase: SupabaseClient;
  conversationId: number;
  to: string;
  supervisor: MatchedWisproEmployee;
  inboundText?: string | null;
  scope?: TechnicianTicketScope;
  temporal?: TemporalDateFilter;
}): Promise<TechnicianTicketDelivery> => {
  const scope: TechnicianTicketScope =
    input.scope || parseTechnicianTicketScope(input.inboundText) || "pending";
  const temporal: TemporalDateFilter =
    input.temporal || parseTemporalDateFilter(input.inboundText);

  const queueKind = parseTechnicianQueueKind(input.inboundText);
  let allReports: TechnicianReportCaso[];
  try {
    const [teamTickets, teamInstallations] = await Promise.all([
      queueKind === "installations"
        ? Promise.resolve([] as CrmWisproCaso[])
        : listAllOpenTeamCasos(input.supabase, {
            scope,
            limit: scope === "done" ? 150 : 100,
          }),
      queueKind === "tickets"
        ? Promise.resolve([] as CrmInstallationOrder[])
        : listAllOpenTeamInstallations(input.supabase, {
            scope,
            limit: scope === "done" ? 150 : 100,
          }),
    ]);
    allReports = sortReportsBySchedule([
      ...teamTickets.map(toTechnicianReport),
      ...teamInstallations.map(toInstallationReport),
    ]);
  } catch (error) {
    return emptyDelivery({
      message:
        error instanceof Error
          ? error.message
          : "No se pudieron consultar los trabajos del equipo",
    });
  }

  let dateTitle: string | undefined;
  let filteredCasos = allReports;

  if (temporal === "today") {
    const todayKey = getCaracasDateKey(0);
    dateTitle = `de Hoy (${todayKey})`;
    filteredCasos = filterReportsByTemporal(allReports, "today", scope);
  } else if (temporal === "tomorrow") {
    const tomorrowKey = getCaracasDateKey(1);
    dateTitle = `de Mañana (${tomorrowKey})`;
    filteredCasos = filterReportsByTemporal(allReports, "tomorrow", scope);
  }

  const reports = filteredCasos;
  const messageBody = formatSupervisorTeamTicketsReport(reports, {
    dateTitle,
    totalUnfilteredCount: allReports.length,
    temporalFilter: temporal,
    scope,
  });

  try {
    await sendWhatsAppText({
      to: input.to,
      body: messageBody,
      supabase: input.supabase,
      conversationId: input.conversationId,
      metadata: {
        engine: "ai",
        action: "supervisor_team_tickets",
        scope,
        temporal,
      },
    });
  } catch (error) {
    return emptyDelivery({
      message:
        error instanceof Error
          ? error.message
          : "No se pudo enviar el reporte de tickets al supervisor",
      count: filteredCasos.length,
    });
  }

  await recordTechnicianEvent(input.supabase, {
    technicianId: null,
    conversationId: input.conversationId,
    event: "supervisor_team_tickets_delivered",
    method: "team_list",
    metadata: {
      delivered: filteredCasos.length,
      totalUnfiltered: allReports.length,
      temporal,
      scope,
    },
  });

  return {
    ok: true,
    identified: true,
    message: "",
    count: filteredCasos.length,
    delivered: filteredCasos.length,
    remaining: 0,
    offset: 0,
  };
};
