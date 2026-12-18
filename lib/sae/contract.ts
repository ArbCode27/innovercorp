import { officialReceptorBank } from "@/app/crm/_lib/payments";

export const SAE_DEFAULT_BASE_URL = "https://apiservice.saeplus.com";

export type SaeCredentials = {
  apiToken: string;
  apiConnect: string;
  baseUrl: string;
  testContractId?: string | null;
};

/** Alias del patrón Innover-Flow. */
export type SaeConfig = SaeCredentials;

export const SAE_STAGES = [
  "pendiente_contrato",
  "pendiente_cuenta",
  "pendiente_conciliar",
  "registrada",
  "conciliada",
  "error",
] as const;

export type SaeStage = (typeof SAE_STAGES)[number];

export const SAE_STAGE_LABELS: Record<SaeStage, string> = {
  pendiente_contrato: "Pendiente contrato",
  pendiente_cuenta: "Pendiente cuenta",
  pendiente_conciliar: "Pendiente conciliar",
  registrada: "Registrado (legado)",
  conciliada: "Conciliado",
  error: "Error",
};

export const SAE_NO_CONTRACT_MESSAGE =
  "No se encontró un contrato para esta cédula.";

export const SAE_MULTIPLE_CONTRACTS_MESSAGE =
  "Hay más de un contrato para esta cédula. Elige el contrato antes de conciliar.";

export const SAE_MULTIPLE_ACCOUNTS_MESSAGE =
  "Hay varias cuentas de ese banco. Elige la cuenta al conciliar.";

export const SAE_NO_ACCOUNT_MESSAGE =
  "Ninguna cuenta coincide con el banco del comprobante. Elige la cuenta al conciliar.";

export const SAE_ASSIGNABLE_CHANNELS = [
  "Binance",
  "Tarjeta de Débito",
  "Zelle",
  "PayPal",
] as const;

export type SaeAssignableChannel = (typeof SAE_ASSIGNABLE_CHANNELS)[number];

export const SAE_ACCOUNT_NOT_IN_CATALOG_MESSAGE =
  "La cuenta elegida no está en el catálogo";

export const SAE_BLOCKED_PAYMENT_MESSAGE =
  "Un pago RECHAZADO o DUPLICADO no se registra ni se concilia.";

export const SAE_LEGACY_REPORTES_MESSAGE =
  "Este pago ya fue enviado a SAE con el registro antiguo (/reportes). No se puede conciliar por API; gestiona la conciliación en SAE.";

export type SaeAbonadoListItem = {
  abonadoId: string | null;
  nroContrato: string | null;
  nroCuentaPago: string | null;
  cedula: string | null;
  /** Estado de contrato SAE (`estadoContrato` en API). */
  estado: string | null;
  estadoContrato: string | null;
  nombreAbonado: string | null;
  franquiciaNombre: string | null;
  direccionServicio: string | null;
  telefono: string | null;
  telefonoMovil: string | null;
};

export type SaeBankAccount = {
  id_cuba: string;
  numero_cuenta: string;
  banco: string;
};

export type SaeContractPick = {
  contract: SaeAbonadoListItem | null;
  contractId: string | null;
  reason: "ok" | "none" | "multiple";
};

export type SaePaymentSnapshot = {
  stage: SaeStage | null;
  label: string | null;
  error: string | null;
  id_contrato: string | null;
  abonado_id: string | null;
  id_cuba: string | null;
  registro_at: string | null;
  conciliado_at: string | null;
};

export type SaeChatProfile = {
  source: "sae";
  cedula: string;
  phone: string | null;
  location: string | null;
  status: "Activo" | "Suspendido" | "Inactivo" | null;
  debt: number | null;
  hasDebt: boolean;
  /** False cuando el saldo no alcanza para afirmar que no hay factura pendiente. */
  balanceClear?: boolean;
  plan: string | null;
};

const SAE_BANK_GROUPS: Array<{ key: string; tokens: string[] }> = [
  { key: "VENEZUELA", tokens: ["BANCODEVENEZUELA", "VENEZUELA", "BDV"] },
  {
    key: "NACIONALDECREDITO",
    tokens: ["BANCONACIONALDECREDITO", "NACIONALDECREDITO", "BNC"],
  },
  { key: "MERCANTIL", tokens: ["MERCANTIL"] },
  { key: "BANCAMIGA", tokens: ["BANCAMIGA"] },
  { key: "BANPLUS", tokens: ["BANPLUS"] },
  { key: "BANESCO", tokens: ["BANESCO"] },
  { key: "PROVINCIAL", tokens: ["PROVINCIAL"] },
  { key: "BICENTENARIO", tokens: ["BICENTENARIO"] },
  { key: "EXTERIOR", tokens: ["EXTERIOR"] },
  { key: "TESORO", tokens: ["TESORO"] },
  { key: "BANCARIBE", tokens: ["BANCARIBE"] },
  { key: "FONDOCOMUN", tokens: ["FONDOCOMUN", "BFC"] },
  { key: "SOFITASA", tokens: ["SOFITASA"] },
  { key: "BANCOACTIVO", tokens: ["BANCOACTIVO"] },
  { key: "BANCOPLAZA", tokens: ["BANCOPLAZA"] },
];

export const asRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
};

export const digitsOnly = (value: unknown) => String(value ?? "").replace(/\D/g, "");

const textOrNull = (value: unknown) => {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text || null;
};

export const normalizeSaeBaseUrl = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 300) {
    throw new Error("La URL base no es válida");
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("La URL base no es válida");
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("La URL base no es válida");
  }

  return trimmed.replace(/\/+$/, "");
};

export const readSaePublicConfig = (config: unknown) => {
  const row = asRecord(config) || {};
  let baseUrl = SAE_DEFAULT_BASE_URL;
  if (typeof row.base_url === "string" && row.base_url.trim()) {
    try {
      baseUrl = normalizeSaeBaseUrl(row.base_url);
    } catch {
      baseUrl = row.base_url.trim().replace(/\/+$/, "") || SAE_DEFAULT_BASE_URL;
    }
  }

  return {
    base_url: baseUrl,
    test_contract_id: textOrNull(row.test_contract_id),
    channel_accounts: readChannelAccounts(row),
  };
};

export const parseSaeSecret = (plaintext: string) => {
  const trimmed = plaintext.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const row = asRecord(parsed);
      if (row) {
        return {
          apiToken: String(row.apiToken ?? ""),
          apiConnect: String(row.apiConnect ?? ""),
        };
      }
    } catch {
      // El valor guardado no es JSON: se usa completo como Api-Token.
    }
  }

  return { apiToken: trimmed, apiConnect: "" };
};

export const readAbonado = (raw: unknown): SaeAbonadoListItem => {
  const row = asRecord(raw) || {};
  const contacto = asRecord(row.datosContacto);
  const estado =
    textOrNull(row.estadoContrato) ||
    textOrNull(row.estado) ||
    null;
  return {
    abonadoId: textOrNull(row.abonadoId),
    nroContrato:
      textOrNull(row.nroContrato) ||
      textOrNull(row.nroAbonado) ||
      textOrNull(row.numeroAbonado) ||
      textOrNull(row.codigoAbonado),
    nroCuentaPago: textOrNull(row.nroCuentaPago),
    cedula: digitsOnly(row.cedula) || textOrNull(row.cedula),
    estado,
    estadoContrato: estado,
    nombreAbonado: textOrNull(row.nombreAbonado),
    franquiciaNombre:
      textOrNull(row.franquiciaNombre) ||
      textOrNull(row.nombreFranquicia) ||
      textOrNull(asRecord(row.franquicia)?.nombre) ||
      (typeof row.franquicia === "string" ? textOrNull(row.franquicia) : null),
    direccionServicio: textOrNull(row.direccionServicio),
    telefono:
      textOrNull(row.telefono) || textOrNull(contacto?.telefono),
    telefonoMovil:
      textOrNull(row.telefonoMovil) || textOrNull(contacto?.telefonoMovil),
  };
};

export const saeContractId = (item: SaeAbonadoListItem) =>
  item.nroContrato || item.abonadoId || null;

/** Id que acepta el reporte de pagos. El número visible (CU000737) no sirve como id_contrato. */
export const saePaymentContractId = (item: SaeAbonadoListItem) =>
  item.abonadoId || item.nroContrato || null;

const isActiveEstado = (estado: string | null) => {
  const value = String(estado || "").toLowerCase();
  return value.includes("activ") && !value.includes("inactiv");
};

export const pickSaeContract = (
  items: SaeAbonadoListItem[],
  cedula?: string | null,
): SaeContractPick => {
  const withId = items
    .map((item) => ({ item, contractId: saeContractId(item) }))
    .filter((row): row is { item: SaeAbonadoListItem; contractId: string } =>
      Boolean(row.contractId),
    );

  const cedulaDigits = digitsOnly(cedula);
  const scoped = cedulaDigits
    ? withId.filter((row) => digitsOnly(row.item.cedula) === cedulaDigits)
    : withId;

  if (!scoped.length) {
    return { contract: null, contractId: null, reason: "none" };
  }

  const active = scoped.filter((row) => isActiveEstado(row.item.estado));
  if (active.length === 1) {
    return { contract: active[0].item, contractId: active[0].contractId, reason: "ok" };
  }
  if (active.length > 1) {
    return { contract: null, contractId: null, reason: "multiple" };
  }
  if (scoped.length === 1) {
    return { contract: scoped[0].item, contractId: scoped[0].contractId, reason: "ok" };
  }

  return { contract: null, contractId: null, reason: "multiple" };
};

/** Una cédula es una persona, aunque tenga varios contratos. */
export const pickSaePerson = (
  items: SaeAbonadoListItem[],
  cedula: string,
): SaeAbonadoListItem | null => {
  const digits = digitsOnly(cedula);
  if (!digits) return null;

  const matches = items.filter(
    (item) =>
      digitsOnly(item.cedula) === digits &&
      isSaeImportFranchise(item.franquiciaNombre) &&
      Boolean(String(item.nombreAbonado || "").trim() || item.abonadoId || item.nroContrato),
  );
  if (!matches.length) return null;

  const active = matches.filter((item) => saeContractStatus(item.estado) === "Activo");
  return active[0] || matches[0];
};

export const compactBankToken = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase();

export const saeBankGroupKey = (value: string) => {
  const compact = compactBankToken(value);
  if (!compact) return "";

  for (const group of SAE_BANK_GROUPS) {
    if (group.tokens.some((token) => compact.includes(token))) {
      return group.key;
    }
  }

  return compact;
};

export const matchSaeCuentas = <T extends { banco: string }>(
  receiptBank: string,
  accounts: T[],
) => {
  const key = saeBankGroupKey(receiptBank);
  if (!key) return [];
  return accounts.filter((account) => saeBankGroupKey(account.banco) === key);
};

export const extractSaeBankAccounts = (payload: unknown): SaeBankAccount[] => {
  const root = asRecord(payload);
  if (root && root.success === false) {
    throw new Error("No se devolvieron las cuentas bancarias");
  }

  const data = asRecord(root?.data);
  const candidates = [data?.info, data?.cuentas, root?.info, root?.data];
  let rows: unknown[] = [];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      rows = candidate;
      break;
    }
  }

  const seen = new Set<string>();
  const accounts: SaeBankAccount[] = [];
  for (const raw of rows) {
    const row = asRecord(raw);
    if (!row) continue;
    const idCuba = textOrNull(row.id_cuba);
    if (!idCuba || seen.has(idCuba)) continue;
    seen.add(idCuba);
    accounts.push({
      id_cuba: idCuba,
      numero_cuenta: textOrNull(row.numero_cuenta) || "",
      banco: textOrNull(row.banco) || "",
    });
  }

  return accounts;
};

export const parseSaeMoney = (value: unknown): number | null => {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  if (typeof value !== "string") return null;
  let raw = value.trim();
  if (!raw) return null;

  if (raw.includes(",") && raw.includes(".")) {
    raw = raw.replace(/\./g, "").replace(",", ".");
  } else if (raw.includes(",")) {
    raw = raw.replace(",", ".");
  }

  raw = raw.replace(/[^\d.]/g, "");
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.round((parsed + Number.EPSILON) * 100) / 100;
};

export const paymentAmountForSae = (payment: {
  amount?: number | string | null;
  amount_raw?: string | null;
  receipt_metadata?: unknown;
}) => {
  const meta = asRecord(payment.receipt_metadata) || {};
  return (
    parseSaeMoney(meta.amount_bs) ??
    parseSaeMoney(payment.amount_raw) ??
    parseSaeMoney(payment.amount)
  );
};

/** Tasa Bs/USD para el campo SAE `cambio` (conserva hasta 6 decimales). */
export const formatSaeCambio = (value: unknown): string | null => {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
    return trimSaeCambio(value);
  }
  if (typeof value !== "string") return null;
  let raw = value.trim();
  if (!raw) return null;
  if (raw.includes(",") && raw.includes(".")) {
    raw = raw.replace(/\./g, "").replace(",", ".");
  } else if (raw.includes(",")) {
    raw = raw.replace(",", ".");
  }
  raw = raw.replace(/[^\d.]/g, "");
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return trimSaeCambio(parsed);
};

const trimSaeCambio = (value: number) => {
  const fixed = value.toFixed(6);
  return fixed.replace(/\.?0+$/, "") || String(value);
};

export const readSaeCambioFromMetadata = (metadata: unknown): string | null => {
  const meta = asRecord(metadata) || {};
  return formatSaeCambio(meta.cambio ?? meta.bcv_rate ?? null);
};

/** Conciliado falso: SAE dijo "registrada" y el CRM lo marcó conciliado por error. */
export const isFalseAlreadyRegisteredConciliado = (metadata: unknown) => {
  const meta = asRecord(metadata) || {};
  if (!metadataText(meta, "sae_conciliado_at")) return false;
  const result = asRecord(meta.sae_conciliado_result);
  return result?.note === "already_registered";
};

export const paymentDateForSae = (paymentDate: string | null | undefined) => {
  const value = String(paymentDate || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
};

const metadataText = (meta: Record<string, unknown>, key: string) => {
  const value = meta[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
};

const isSaeStage = (value: unknown): value is SaeStage =>
  typeof value === "string" && SAE_STAGES.includes(value as SaeStage);

export const readSaePaymentSnapshot = (metadata: unknown): SaePaymentSnapshot => {
  const meta = asRecord(metadata) || {};
  const conciliadoAt = metadataText(meta, "sae_conciliado_at");
  const registroAt = metadataText(meta, "sae_registro_at");
  let stage: SaeStage | null = null;

  if (conciliadoAt) stage = "conciliada";
  else if (registroAt) stage = "registrada";
  else if (isSaeStage(meta.sae_stage)) stage = meta.sae_stage;

  const error =
    stage === "conciliada"
      ? null
      : metadataText(meta, "sae_conciliado_error") ||
        metadataText(meta, "sae_prepare_error") ||
        metadataText(meta, "sae_registro_error");

  return {
    stage,
    label: stage ? SAE_STAGE_LABELS[stage] : null,
    error,
    id_contrato: metadataText(meta, "sae_id_contrato"),
    abonado_id: metadataText(meta, "sae_abonado_id"),
    id_cuba: metadataText(meta, "sae_id_cuba"),
    registro_at: registroAt,
    conciliado_at: conciliadoAt,
  };
};

/** True si el pago ya tiene datos locales suficientes y no hace falta re-preparar. */
export const shouldSkipSaePrepare = (metadata: unknown, force: boolean) => {
  const snapshot = readSaePaymentSnapshot(metadata);
  if (snapshot.conciliado_at) return true;
  if (snapshot.registro_at) return true;
  if (force) return false;
  if (snapshot.stage === "error") return true;
  return (
    snapshot.stage === "pendiente_conciliar" &&
    Boolean(snapshot.id_cuba) &&
    Boolean(snapshot.abonado_id || snapshot.id_contrato)
  );
};

/** @deprecated Use shouldSkipSaePrepare. Kept for older imports/tests. */
export const shouldSkipSaeRegister = shouldSkipSaePrepare;

export const accountSuffix = (value: unknown) => {
  const digits = digitsOnly(value);
  if (digits.length < 4) return "";
  return digits.slice(-4);
};

export const readAccountLastDigits = (metadata: unknown) => {
  const meta = asRecord(metadata) || {};
  return accountSuffix(meta.account_last_digits ?? meta.destination_account ?? "");
};

const isAssignableChannel = (bank: string): SaeAssignableChannel | null => {
  const trimmed = bank.trim();
  if (!trimmed) return null;
  return (
    SAE_ASSIGNABLE_CHANNELS.find(
      (channel) => channel.localeCompare(trimmed, "es", { sensitivity: "base" }) === 0,
    ) || null
  );
};

export const readChannelAccounts = (config: unknown) => {
  const row = asRecord(asRecord(config)?.channel_accounts) || {};
  const accounts: Partial<Record<SaeAssignableChannel, string>> = {};
  for (const channel of SAE_ASSIGNABLE_CHANNELS) {
    const id = textOrNull(row[channel]);
    if (id) accounts[channel] = id;
  }
  return accounts;
};

export type SaeAccountCandidate = {
  id_cuba: string;
  banco: string;
  numero_cuenta: string;
  receptor_bank?: string | null;
};

export const saeAccountMatchesReceiptBank = (
  receiptBank: string,
  account: { banco: string; receptor_bank?: string | null },
) => {
  const receiptLabel = officialReceptorBank(receiptBank);
  const accountLabel = officialReceptorBank(account.receptor_bank || account.banco);
  if (receiptLabel && accountLabel && receiptLabel === accountLabel) return true;
  const receiptKey = saeBankGroupKey(receiptBank);
  const accountKey = saeBankGroupKey(account.banco || account.receptor_bank || "");
  return Boolean(receiptKey && accountKey && receiptKey === accountKey);
};

export const matchSaeAccountsBySuffix = <T extends { numero_cuenta: string }>(
  suffix: string,
  accounts: T[],
) => {
  const needle = accountSuffix(suffix);
  if (!needle) return [];
  return accounts.filter((account) => digitsOnly(account.numero_cuenta).endsWith(needle));
};

export const resolveSaeCollectionAccount = (input: {
  receiptBank: string;
  lastDigits: string;
  accounts: SaeAccountCandidate[];
  channelAccounts: Partial<Record<SaeAssignableChannel, string>>;
}): { account: SaeAccountCandidate | null; reason: "ok" | "none" | "multiple" } => {
  const suffix = accountSuffix(input.lastDigits);
  if (suffix) {
    let matches = matchSaeAccountsBySuffix(suffix, input.accounts);
    if (matches.length > 1 && input.receiptBank.trim()) {
      const narrowed = matches.filter((account) =>
        saeAccountMatchesReceiptBank(input.receiptBank, account),
      );
      if (narrowed.length === 1) matches = narrowed;
    }
    if (matches.length === 1) return { account: matches[0], reason: "ok" };
    if (matches.length > 1) return { account: null, reason: "multiple" };
  }

  const channel = isAssignableChannel(input.receiptBank);
  if (channel) {
    const mappedId = input.channelAccounts[channel];
    const mapped = mappedId
      ? input.accounts.find((account) => account.id_cuba === mappedId) || null
      : null;
    return mapped
      ? { account: mapped, reason: "ok" }
      : { account: null, reason: "none" };
  }

  const byBank = input.accounts.filter((account) =>
    saeAccountMatchesReceiptBank(input.receiptBank, account),
  );
  if (byBank.length === 1) return { account: byBank[0], reason: "ok" };
  if (byBank.length > 1) return { account: null, reason: "multiple" };
  return { account: null, reason: "none" };
};

export const saeContractStatus = (
  estado: string | null | undefined,
): "Activo" | "Suspendido" | "Inactivo" | null => {
  const value = String(estado || "").toLowerCase();
  if (!value) return null;
  if (value.includes("cort") || value.includes("susp")) return "Suspendido";
  if (value.includes("inactiv")) return "Inactivo";
  if (value.includes("activ")) return "Activo";
  return null;
};

export const directoryAccountStatus = (estado: string | null | undefined) => {
  const value = String(estado || "").trim().toLowerCase();
  if (value === "activo") return "Al día";
  if (value === "suspendido" || value === "inactivo") return "Suspendido";
  return "Prospecto";
};

export const SAE_IMPORT_FRANCHISE = "CUA";

export const saeFranchiseNamesMatch = (left: string, right: string) =>
  left.trim().localeCompare(right.trim(), "es", { sensitivity: "base" }) === 0;

export const isSaeImportFranchise = (franquiciaNombre: string | null | undefined) => {
  const current = String(franquiciaNombre || "").trim();
  if (!current) return false;
  return saeFranchiseNamesMatch(current, SAE_IMPORT_FRANCHISE);
};

export const keepAbonadoForFranchise = (
  franquiciaNombre: string | null | undefined,
  filter: string | null | undefined,
) => {
  const expected = String(filter || "").trim();
  if (!expected) return true;
  const current = String(franquiciaNombre || "").trim();
  if (!current) return true;
  return saeFranchiseNamesMatch(current, expected);
};

export const buildSaePlanLabel = (
  servicios: Array<{
    nombre?: string | null;
    nombreServicio?: string | null;
    estadoServicio?: string | null;
  }>,
) => {
  const named = servicios
    .map((service) => ({
      nombre: String(service.nombreServicio || service.nombre || "").trim(),
      estado: String(service.estadoServicio || "").trim().toLowerCase(),
    }))
    .filter((service) => service.nombre);
  const active = named.filter(
    (service) => service.estado.includes("activ") && !service.estado.includes("inactiv"),
  );
  const pool = active.length ? active : named;
  const label = pool
    .slice(0, 2)
    .map((service) => service.nombre)
    .join(" · ");
  return label || null;
};

export const readSaeServices = (payload: unknown) => {
  const root = asRecord(payload);
  const data = root ? root.data : payload;
  const rows = Array.isArray(data)
    ? data
    : Array.isArray(payload)
      ? payload
      : [];

  return rows.map((raw) => {
    const row = asRecord(raw) || {};
    const nombreServicio =
      textOrNull(row.nombreServicio) || textOrNull(row.nombre) || "";
    return {
      contratoServicioId: textOrNull(row.contratoServicioId) || "",
      servicioId: textOrNull(row.servicioId) || "",
      nombreServicio,
      /** Compat con buildSaePlanLabel / perfiles previos. */
      nombre: nombreServicio || null,
      categoriaServicio: textOrNull(row.categoriaServicio) || undefined,
      estadoServicio: textOrNull(row.estadoServicio) || "",
      cantidad: Number(row.cantidad) || 0,
      costo: Number(row.costo) || 0,
      iva: Number(row.iva) || 0,
      fechaAlta: textOrNull(row.fechaAlta) || undefined,
    };
  });
};

export const readSaeSaldo = (payload: unknown) => {
  const root = asRecord(payload);
  const data = asRecord(root?.data) || root;
  if (!data) return null;
  const ultimo = asRecord(data.ultimoPago);
  return {
    abonadoId: textOrNull(data.abonadoId) || "",
    saldoActual:
      typeof data.saldoActual === "number"
        ? data.saldoActual
        : Number(data.saldoActual) || 0,
    suscripcion:
      typeof data.suscripcion === "number"
        ? data.suscripcion
        : Number(data.suscripcion) || 0,
    montoPendienteConciliar:
      typeof data.montoPendienteConciliar === "number"
        ? data.montoPendienteConciliar
        : Number(data.montoPendienteConciliar) || 0,
    fechaCorte: textOrNull(data.fechaCorte),
    ultimoPago: ultimo
      ? {
          fecha: textOrNull(ultimo.fecha),
          monto:
            typeof ultimo.monto === "number"
              ? ultimo.monto
              : ultimo.monto == null
                ? null
                : Number(ultimo.monto) || null,
          referencia: textOrNull(ultimo.referencia),
        }
      : null,
  };
};

export const readSaldoActual = (payload: unknown): number | null => {
  const root = asRecord(payload);
  const data = asRecord(root?.data);
  const source = data || root;
  if (!source) return null;
  const parsed = parseSaeMoney(source.saldoActual);
  if (parsed !== null) return parsed;
  if (typeof source.saldoActual === "number" && source.saldoActual <= 0) {
    return source.saldoActual;
  }
  if (typeof source.saldoActual === "string") {
    const normalized = source.saldoActual.trim().replace(/\./g, "").replace(",", ".");
    const value = Number.parseFloat(normalized.replace(/[^\d.-]/g, ""));
    if (Number.isFinite(value)) return Math.round((value + Number.EPSILON) * 100) / 100;
  }
  return null;
};

/** Payload para `POST /v1/pagos/conciliados` (único endpoint de pagos SAE desde el CRM). */
export const buildSaePaymentBody = (input: {
  id_contrato: string;
  id_cuba: string;
  monto: number;
  referencia: string;
  fecha: string;
  observacion: string | null;
  cambio: string | null;
}) => ({
  id_contrato: input.id_contrato,
  id_cuba: input.id_cuba,
  monto: input.monto,
  referencia: input.referencia,
  fecha: input.fecha,
  observacion: input.observacion,
  cambio: input.cambio,
});

export const validateSaeSearchInput = (input: {
  cedula?: string | null;
  nombre?: string | null;
  nroContrato?: string | null;
  nroCuentaPago?: string | null;
}) => {
  const cedula = digitsOnly(input.cedula);
  const nombre = String(input.nombre || "").trim();
  const letters = nombre.replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/g, "");
  const nroContrato = String(input.nroContrato || "").trim();
  const nroCuentaPago = String(input.nroCuentaPago || "").trim();
  const ok = Boolean(
    cedula.length >= 4 || letters.length >= 3 || nroContrato || nroCuentaPago,
  );

  return { ok, cedula, nombre, nroContrato, nroCuentaPago };
};

export const unwrapSaeData = <T>(payload: unknown): T | null => {
  const root = asRecord(payload);
  if (!root) return (payload as T) ?? null;
  if ("data" in root) return (root.data as T) ?? null;
  return root as T;
};
