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
  | { status: "no_encontrado" }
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

export const decideOnuLink = (input: {
  clientName: string | null;
  siblingClientCount: number;
  onus: CatalogOnu[];
  ownerByOnu: ReadonlyMap<string, number | null>;
  clientId: number;
}): OnuLinkDecision => {
  const nameKey = normalizeOnuName(input.clientName);
  if (!isSearchableOnuName(nameKey)) return { status: "pendiente" };
  if (input.siblingClientCount > 0) {
    return { status: "conflicto", message: "Hay más de un cliente con este nombre" };
  }

  const matches = input.onus.filter((onu) => onu.nameKey === nameKey);
  if (!matches.length) return { status: "no_encontrado" };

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
