import { z } from "zod";

export const ORDER_KINDS = [
  "technical",
  "installation",
  "resignation",
  "feasibility",
] as const;

export const TICKET_PRIORITIES = [
  "low",
  "medium",
  "high",
  "urgent",
] as const;

export const ticketPriorityLabels: Record<(typeof TICKET_PRIORITIES)[number], string> = {
  low: "Baja",
  medium: "Media",
  high: "Alta",
  urgent: "Urgente",
};

export const casoStatusLabels: Record<
  "open" | "scheduled" | "done" | "cancelled",
  string
> = {
  open: "Abierto",
  scheduled: "Agendado",
  done: "Cerrado",
  cancelled: "Cancelado",
};

export const orderKindLabels: Record<(typeof ORDER_KINDS)[number], string> = {
  technical: "Visita técnica por falla",
  installation: "Instalación nueva",
  resignation: "Baja de servicio",
  feasibility: "Estudio de factibilidad",
};

/** Filtro de estado por defecto en la tabla de tickets del CRM ("agendadas"). */
export const DEFAULT_TICKET_STATUS_FILTER = "scheduled";

const emptyToNull = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((value) => {
    const next = String(value || "").trim();
    return next || null;
  });

const optionalUuid = emptyToNull.refine(
  (value) => value === null || z.string().uuid().safeParse(value).success,
  "UUID inválido",
);

const optionalStringId = emptyToNull;

export const gpsSchema = z
  .object({
    street: z.string().trim().optional().nullable(),
    number: z.string().trim().optional().nullable(),
    city: z.string().trim().optional().nullable(),
    state: z.string().trim().optional().nullable(),
    countryCode: z.string().trim().optional().nullable(),
    latitude: z.coerce.number(),
    longitude: z.coerce.number(),
  })
  .nullable()
  .optional();

const optionalPositiveInt = z.preprocess(
  (value) => {
    if (value === "" || value === null || value === undefined) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : value;
  },
  z.number().int().positive().nullable().optional(),
);

const crmFichaFields = {
  conversationId: optionalPositiveInt,
  crmClientId: optionalPositiveInt,
  clientName: emptyToNull,
  clientPhone: emptyToNull,
  cause: emptyToNull,
  mapsUrl: emptyToNull,
  addressText: emptyToNull,
  facadeMediaUrl: emptyToNull,
  facadeMessageId: optionalPositiveInt,
};

export const createCasoSchema = z.object({
  title: z.string().trim().min(1, "El título es obligatorio").max(80),
  description: z.string().trim().min(1, "La descripción es obligatoria"),
  priority: z.enum(TICKET_PRIORITIES).default("medium"),
  categoryId: z.string().trim().min(1, "Categoría requerida"),
  clientId: optionalStringId,
  contractId: optionalStringId,
  assignableId: optionalStringId,
  generateOrder: z.boolean().default(true),
  kind: z.enum(ORDER_KINDS).default("technical"),
  orderDescription: z.string().trim().optional().nullable(),
  startAt: z.string().trim().optional().nullable(),
  endAt: z.string().trim().optional().nullable(),
  employeeId: optionalStringId,
  gps: gpsSchema,
  ...crmFichaFields,
});

export const editCasoSchema = z.object({
  issueId: z.string().trim().min(1, "Ticket inválido"),
  title: z.string().trim().min(1, "El título es obligatorio").max(100),
  cause: z.string().trim().optional().nullable(),
  description: z.string().trim().optional().nullable(),
  priority: z.enum(TICKET_PRIORITIES),
  employeeId: optionalStringId,
  addressText: z.string().trim().optional().nullable(),
  mapsUrl: z.string().trim().optional().nullable(),
  windowStart: emptyToNull.optional(),
  windowEnd: emptyToNull.optional(),
  status: z.enum(["open", "scheduled", "done", "cancelled"]).optional(),
  facadeMediaUrl: emptyToNull.optional(),
  facadeMessageId: optionalPositiveInt,
});

export type EditCasoInput = z.infer<typeof editCasoSchema>;
export type EditCasoFormInput = z.input<typeof editCasoSchema>;

export const retryCasoSchema = z.object({
  ticketId: z.string().trim().min(1, "Ticket inválido"),
  publicId: z.number().int().optional().nullable(),
  generateOrder: z.boolean().default(true),
  existingOrderId: optionalStringId,
  kind: z.enum(ORDER_KINDS).default("technical"),
  orderDescription: z.string().trim().optional().nullable(),
  startAt: z.string().trim().optional().nullable(),
  endAt: z.string().trim().optional().nullable(),
  contractId: optionalStringId,
  employeeId: optionalStringId,
  gps: gpsSchema,
  ...crmFichaFields,
});

export type CreateCasoInput = z.infer<typeof createCasoSchema>;
export type RetryCasoInput = z.infer<typeof retryCasoSchema>;

export const CLIENT_STATUS_OPTIONS = [
  { value: "Operativo y conforme", label: "🟢 Operativo y conforme" },
  { value: "Operativo con observación", label: "🟡 Operativo con observación" },
  { value: "No resuelto / Requiere nueva visita", label: "🔴 No resuelto / Requiere nueva visita" },
  { value: "Cliente ausente", label: "⚪ Cliente ausente" },
] as const;

export const finalizeCasoFormSchema = z.object({
  issueId: z.string().trim().min(1, "Ticket inválido"),
  resolutionObservation: z
    .string()
    .trim()
    .min(3, "La observación o reporte de cierre es requerido"),
  resolutionSolution: z
    .string()
    .trim()
    .optional()
    .nullable()
    .or(z.literal("")),
  clientStatus: z
    .string()
    .trim()
    .optional()
    .nullable()
    .or(z.literal("")),
});

export type FinalizeCasoFormInput = z.infer<typeof finalizeCasoFormSchema>;

export const manageCasoSchema = z.discriminatedUnion("action", [
  finalizeCasoFormSchema.extend({
    action: z.literal("finalize"),
  }),
  z.object({
    action: z.literal("reassign"),
    issueId: z.string().trim().min(1, "Ticket inválido"),
    employeeId: z.string().trim().min(1, "Técnico inválido"),
  }),
  editCasoSchema.extend({
    action: z.literal("edit"),
  }),
  z.object({
    action: z.literal("delete"),
    issueId: z.string().trim().min(1, "Ticket inválido"),
  }),
]);

export type ManageCasoInput = z.infer<typeof manageCasoSchema>;
