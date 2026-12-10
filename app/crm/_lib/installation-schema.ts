import { z } from "zod";
import {
  TICKET_PRIORITIES,
  ticketPriorityLabels,
  casoStatusLabels,
} from "./wispro-caso-schema";

export { TICKET_PRIORITIES, ticketPriorityLabels, casoStatusLabels };

export const DEFAULT_INSTALLATION_STATUS_FILTER = "scheduled";

export const installationStatusLabels = casoStatusLabels;

const emptyToNull = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((value) => {
    const next = String(value || "").trim();
    return next || null;
  });

const optionalStringId = emptyToNull;

const optionalPositiveInt = z.preprocess(
  (value) => {
    if (value === "" || value === null || value === undefined) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : value;
  },
  z.number().int().positive().nullable().optional(),
);

export const installationMediaSchema = z.object({
  mediaUrl: z.string().trim().url("URL de foto inválida"),
  mediaKind: z.enum(["facade", "other"]).default("facade"),
  sortOrder: z.number().int().min(0).optional(),
});

export const createInstallationSchema = z.object({
  contactName: z
    .string()
    .trim()
    .min(2, "El nombre del contacto es obligatorio")
    .max(120),
  contactPhone: emptyToNull,
  contactDocument: emptyToNull,
  contactEmail: emptyToNull,
  crmClientId: optionalPositiveInt,
  conversationId: optionalPositiveInt,
  addressText: z
    .string()
    .trim()
    .min(3, "La ubicación / dirección es obligatoria")
    .max(500),
  mapsUrl: emptyToNull,
  latitude: z.coerce.number().nullable().optional(),
  longitude: z.coerce.number().nullable().optional(),
  city: emptyToNull,
  neighborhood: emptyToNull,
  title: emptyToNull,
  description: z
    .string()
    .trim()
    .min(1, "La descripción es obligatoria")
    .max(4000),
  notes: emptyToNull,
  priority: z.enum(TICKET_PRIORITIES).default("medium"),
  employeeId: optionalStringId,
  startAt: emptyToNull.optional(),
  endAt: emptyToNull.optional(),
  media: z.array(installationMediaSchema).optional().default([]),
});

export type CreateInstallationInput = z.infer<typeof createInstallationSchema>;

export const editInstallationSchema = z.object({
  id: z.string().uuid("Orden inválida"),
  contactName: z
    .string()
    .trim()
    .min(2, "El nombre del contacto es obligatorio")
    .max(120),
  contactPhone: emptyToNull,
  contactDocument: emptyToNull,
  contactEmail: emptyToNull,
  addressText: z
    .string()
    .trim()
    .min(3, "La ubicación / dirección es obligatoria")
    .max(500),
  mapsUrl: emptyToNull,
  city: emptyToNull,
  neighborhood: emptyToNull,
  title: z.string().trim().min(1, "El título es obligatorio").max(100),
  description: emptyToNull,
  notes: emptyToNull,
  priority: z.enum(TICKET_PRIORITIES),
  employeeId: optionalStringId,
  windowStart: emptyToNull.optional(),
  windowEnd: emptyToNull.optional(),
  status: z.enum(["open", "scheduled", "done", "cancelled"]).optional(),
  media: z.array(installationMediaSchema).optional(),
});

export type EditInstallationInput = z.infer<typeof editInstallationSchema>;

export const finalizeInstallationFormSchema = z.object({
  id: z.string().uuid("Orden inválida"),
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
});

export type FinalizeInstallationFormInput = z.infer<
  typeof finalizeInstallationFormSchema
>;

export const manageInstallationSchema = z.discriminatedUnion("action", [
  finalizeInstallationFormSchema.extend({
    action: z.literal("finalize"),
  }),
  z.object({
    action: z.literal("reassign"),
    id: z.string().uuid("Orden inválida"),
    employeeId: z.string().trim().min(1, "Técnico inválido"),
  }),
  editInstallationSchema.extend({
    action: z.literal("edit"),
  }),
  z.object({
    action: z.literal("delete"),
    id: z.string().uuid("Orden inválida"),
  }),
]);

export type ManageInstallationInput = z.infer<typeof manageInstallationSchema>;
