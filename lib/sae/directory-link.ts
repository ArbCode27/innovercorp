import { phoneLast10 } from "@/lib/phone-match";
import {
  directoryAccountStatus,
  digitsOnly,
  saeFranchiseNamesMatch,
  type SaeAbonadoListItem,
} from "./contract";

export const SAE_PHONE_PASS_PREFIX = "phone-pass:";
export const SAE_PHONE_PASS_BATCH = 8;

export type DirectoryLinkClient = {
  id: number;
  name: string | null;
  phone: string | null;
  whatsapp_id: string | null;
  zone: string | null;
  plan: string | null;
  account: string | null;
  cedula: string | null;
  sae_abonado_id: string | null;
  franquicia: string | null;
  organization_id: string | null;
};

export type DirectoryLinkDecision =
  | { action: "skip" }
  | { action: "conflict"; message: string }
  | {
      action: "create";
      phone: string | null;
      linkedByPhone: false;
      cedulaOnly: boolean;
    }
  | {
      action: "update";
      clientId: number;
      releaseShellId: number | null;
      linkedByPhone: boolean;
      cedulaOnly: boolean;
    };

const isBlank = (value: unknown) => !String(value ?? "").trim();

const dedupeClients = (rows: DirectoryLinkClient[]) => {
  const byId = new Map<number, DirectoryLinkClient>();
  for (const row of rows) byId.set(row.id, row);
  return [...byId.values()];
};

/** Móvil primero. Devuelve los dígitos completos solo si alcanzan para comparar. */
export const usableSaePhone = (
  item: Pick<SaeAbonadoListItem, "telefono" | "telefonoMovil">,
) => {
  const candidates = [item.telefonoMovil, item.telefono];
  for (const candidate of candidates) {
    const digits = digitsOnly(candidate);
    if (digits.length >= 8 && phoneLast10(digits)) return digits;
  }
  return "";
};

export const phonePassCursor = (afterId: number) =>
  `${SAE_PHONE_PASS_PREFIX}${Math.max(0, afterId)}`;

/** Null cuando el cursor todavía pertenece al listado SAE. */
export const readPhonePassCursor = (cursor: string | null | undefined) => {
  const value = String(cursor || "");
  if (!value.startsWith(SAE_PHONE_PASS_PREFIX)) return null;
  const id = Number(value.slice(SAE_PHONE_PASS_PREFIX.length));
  return Number.isInteger(id) && id >= 0 ? id : 0;
};

export const buildDirectoryClientPatch = (
  existing: DirectoryLinkClient,
  item: SaeAbonadoListItem,
  organizationId: string,
  phone: string,
) => {
  const next: Record<string, string> = {};
  const name = String(item.nombreAbonado || "").trim();
  const cedula = digitsOnly(item.cedula);
  const saeId = String(item.abonadoId || "").trim();
  if (isBlank(existing.organization_id)) next.organization_id = organizationId;
  if (isBlank(existing.name) && name) next.name = name;
  if (isBlank(existing.cedula) && cedula) next.cedula = cedula;
  if (isBlank(existing.zone)) next.zone = item.direccionServicio || "Sin asignar";
  if (isBlank(existing.plan)) next.plan = "Sin asignar";
  if (isBlank(existing.account)) next.account = directoryAccountStatus(item.estado);
  if (isBlank(existing.sae_abonado_id) && saeId) next.sae_abonado_id = saeId;
  if (item.nroContrato) next.nro_contrato = item.nroContrato;
  if (item.franquiciaNombre) next.franquicia = item.franquiciaNombre;
  if (isBlank(existing.phone) && phone) next.phone = phone;
  return next;
};

/** Solo entra al padrón si SAE indica esa franquicia. Un valor vacío no se asume. */
export const prepareDirectoryAbonado = (
  item: SaeAbonadoListItem,
  franchise: string,
): SaeAbonadoListItem | null => {
  const expected = String(franchise || "").trim();
  if (!expected) return item;
  const current = String(item.franquiciaNombre || "").trim();
  if (!current || !saeFranchiseNamesMatch(current, expected)) return null;
  return item;
};

const createDirectoryClient = (
  phone: string,
  finalizePhone: boolean,
): DirectoryLinkDecision => ({
  action: "create",
  phone: phone || null,
  linkedByPhone: false,
  cedulaOnly: !phone && finalizePhone,
});

export const decideSaeDirectoryLink = (input: {
  item: SaeAbonadoListItem;
  bySae: DirectoryLinkClient[];
  byCedula: DirectoryLinkClient[];
  byPhone: DirectoryLinkClient[];
  finalizePhone: boolean;
}): DirectoryLinkDecision => {
  const name = String(input.item.nombreAbonado || "").trim();
  const cedula = digitsOnly(input.item.cedula);
  const saeId = String(input.item.abonadoId || "").trim();
  const phone = usableSaePhone(input.item);
  if (!name) return { action: "skip" };
  if (!cedula && !saeId) return { action: "skip" };

  if (input.bySae.length > 1) {
    return { action: "conflict", message: "Varios clientes comparten el id SAE" };
  }

  const saeClient = input.bySae[0] || null;
  const unboundCedula = input.byCedula.filter((client) => isBlank(client.sae_abonado_id));
  let identity: DirectoryLinkClient | null = saeClient;
  if (!identity && unboundCedula.length === 1) identity = unboundCedula[0];

  const phoneClients = phone ? dedupeClients(input.byPhone) : [];
  const phoneClient = phoneClients.length === 1 ? phoneClients[0] : null;
  let target = identity;
  let releaseShellId: number | null = null;
  let foundByPhone = false;

  if (identity && phoneClient && identity.id !== phoneClient.id) {
    const phoneBlocked =
      (!isBlank(phoneClient.cedula) && digitsOnly(phoneClient.cedula) !== cedula) ||
      (!isBlank(phoneClient.sae_abonado_id) && phoneClient.sae_abonado_id !== saeId);
    const identityHasOwnPhone =
      !isBlank(identity.whatsapp_id) || !isBlank(identity.phone);
    if (!phoneBlocked && !identityHasOwnPhone) {
      target = phoneClient;
      releaseShellId = identity.id;
    }
  } else if (
    !identity &&
    phoneClient &&
    (isBlank(phoneClient.sae_abonado_id) || phoneClient.sae_abonado_id === saeId)
  ) {
    target = phoneClient;
    foundByPhone = true;
  }

  const cedulaOnly = !phone && input.finalizePhone;

  if (!target) return createDirectoryClient(phone, input.finalizePhone);

  if (!isBlank(target.cedula) && cedula && digitsOnly(target.cedula) !== cedula) {
    if (saeClient && target.id === saeClient.id) {
      return { action: "conflict", message: "El cliente ya tiene otra cédula" };
    }
    return createDirectoryClient(phone, input.finalizePhone);
  }
  if (
    !isBlank(target.sae_abonado_id) &&
    saeId &&
    target.sae_abonado_id !== saeId
  ) {
    return createDirectoryClient(phone, input.finalizePhone);
  }

  const fillsIdentity =
    (isBlank(target.cedula) && Boolean(cedula)) ||
    (isBlank(target.sae_abonado_id) && Boolean(saeId));

  return {
    action: "update",
    clientId: target.id,
    releaseShellId,
    linkedByPhone: Boolean(releaseShellId) || (foundByPhone && fillsIdentity),
    cedulaOnly,
  };
};
