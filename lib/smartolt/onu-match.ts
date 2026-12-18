export const ONU_CATALOG_PAGE_SIZE = 100;
export const ONU_LINK_BATCH = 500;

export type CatalogOnu = {
  uniqueExternalId: string;
  name: string | null;
  nameKey: string;
  sn: string | null;
  oltName: string | null;
  administrativeStatus: string | null;
};

export type OnuLinkDecision =
  | { status: "pendiente" }
  | { status: "no_encontrado"; message?: string }
  | { status: "conflicto"; message: string }
  | { status: "vinculado"; onus: CatalogOnu[] };

const asRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
};

const textOrNull = (value: unknown) => {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text || null;
};

/** Minúsculas, sin acentos ni puntuación, con espacios simples. */
export const normalizeOnuName = (value: string | null | undefined) =>
  String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Un nombre vacío o de una sola letra no se busca en la OLT. */
export const isSearchableOnuName = (nameKey: string) => nameKey.length > 1;

/** Clave de ONU para un número de abonado: CU001625 y cu-001625 quedan iguales. */
export const subscriberOnuKey = (value: string | null | undefined) =>
  normalizeOnuName(String(value || "").replace(/[\s-]/g, ""));

export const looksLikeSubscriberCode = (value: string | null | undefined) =>
  /^[a-z]{1,6}\d{3,12}$/.test(subscriberOnuKey(value));

export const clientSubscriberCode = (client: {
  nroContrato?: string | null;
  saeAbonadoId?: string | null;
}) => {
  const contract = String(client.nroContrato || "").trim();
  if (looksLikeSubscriberCode(contract)) return contract;
  const saeId = String(client.saeAbonadoId || "").trim();
  if (looksLikeSubscriberCode(saeId)) return saeId;
  return null;
};

/** La ONU puede llamarse CU001625 o "CU001625 Nombre". */
export const onuMatchesSubscriber = (onuNameKey: string, subscriberKey: string) => {
  if (!subscriberKey || !onuNameKey) return false;
  if (onuNameKey === subscriberKey) return true;
  return onuNameKey.split(" ").includes(subscriberKey);
};

export const decideOnuLink = (input: {
  subscriberNumber: string | null;
  siblingClientCount: number;
  onus: CatalogOnu[];
  ownerByOnu: ReadonlyMap<string, number | null>;
  clientId: number;
}): OnuLinkDecision => {
  const subscriberKey = subscriberOnuKey(input.subscriberNumber);
  const label = String(input.subscriberNumber || "").trim();
  if (!looksLikeSubscriberCode(subscriberKey)) {
    return { status: "no_encontrado", message: "Sin número de abonado" };
  }
  if (input.siblingClientCount > 0) {
    return {
      status: "conflicto",
      message: `Hay más de un cliente con el número ${label}`,
    };
  }

  const matches = input.onus.filter((onu) => onuMatchesSubscriber(onu.nameKey, subscriberKey));
  if (!matches.length) {
    return { status: "no_encontrado", message: `No hay una ONU con el número ${label}` };
  }

  const taken = matches.find((onu) => {
    const owner = input.ownerByOnu.get(onu.uniqueExternalId);
    return Boolean(owner && owner !== input.clientId);
  });
  if (taken) {
    return { status: "conflicto", message: "La ONU ya está vinculada a otro cliente" };
  }

  return { status: "vinculado", onus: matches };
};

export const readOnuCatalogPage = (payload: unknown, fallbackPage: number) => {
  const record = asRecord(payload);
  const rows = Array.isArray(record?.onus) ? record.onus : [];
  const onus: CatalogOnu[] = [];
  for (const entry of rows) {
    const row = asRecord(entry);
    if (!row) continue;
    const uniqueExternalId = textOrNull(row.unique_external_id);
    if (!uniqueExternalId) continue;
    const name = textOrNull(row.name);
    onus.push({
      uniqueExternalId,
      name,
      nameKey: normalizeOnuName(name),
      sn: textOrNull(row.sn),
      oltName: textOrNull(row.olt_name),
      administrativeStatus: textOrNull(row.administrative_status),
    });
  }

  const totalPages = Number(record?.total_pages);
  const reportedPage = Number(record?.page);
  return {
    page: Number.isInteger(reportedPage) && reportedPage > 0 ? reportedPage : fallbackPage,
    totalPages: Number.isInteger(totalPages) && totalPages > 0 ? totalPages : null,
    paginated: Number.isInteger(reportedPage) || Number.isInteger(totalPages),
    onus,
  };
};
