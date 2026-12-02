import { officialReceptorBank, type OfficialReceptorBank } from "./payments";

export const STATEMENT_BANKS = ["Bancamiga", "Banplus"] as const;

export type StatementBank = (typeof STATEMENT_BANKS)[number];

export type StatementHeader = {
  institution: string;
  accountNumber: string;
  periodFrom: string;
  periodTo: string;
  openingBalance: number;
  creditTotal: number;
  creditCount: number;
  debitTotal: number;
  debitCount: number;
  closingBalance: number;
};

export type StatementMovement = {
  date: string | null;
  reference: string;
  description: string;
  debit: number;
  credit: number;
};

export type ParsedBankStatement = {
  bank: StatementBank;
  header: StatementHeader;
  movements: StatementMovement[];
  credits: StatementMovement[];
  creditCountMatches: boolean;
  creditTotalMatches: boolean;
  balanceMatches: boolean;
  /** True when the file only has the movements table (Banplus export). */
  tableOnly: boolean;
};

export type StatementCandidate = {
  id: string;
  clientName: string | null;
  transactionCode: string | null;
  amountBs: number | null;
  bank: string | null;
  status: string;
  registered: boolean;
  conciliado: boolean;
};

export type StatementReadyMatch = {
  movement: StatementMovement;
  payment: StatementCandidate;
};

export type StatementHeldMatch = {
  reason: "ambiguous" | "sin_registrar" | "conciliado";
  movement: StatementMovement;
  payments: StatementCandidate[];
};

export type StatementMatchResult = {
  ready: StatementReadyMatch[];
  held: StatementHeldMatch[];
  missing: StatementMovement[];
};

export type StatementPreview = {
  ok: true;
  canReconcile: boolean;
  blockReason: string | null;
  header: StatementHeader;
  account: {
    id_cuba: string;
    banco: string;
    numero_cuenta: string;
  } | null;
  ready: Array<{
    paymentId: string;
    clientName: string;
    reference: string;
    amount: number;
    idCuba: string;
    bank: string;
  }>;
  held: Array<{
    reason: StatementHeldMatch["reason"];
    reference: string;
    amount: number;
    clients: string[];
  }>;
  missing: Array<{
    reference: string;
    amount: number;
    description: string;
  }>;
  warnings: string[];
  paymentFrom: string;
  paymentTo: string;
};

const MONEY_TOLERANCE = 0.01;

const fold = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

const roundMoney = (value: number) =>
  Math.round((value + Number.EPSILON) * 100) / 100;

export const parseStatementMoney = (value: string): number | null => {
  let raw = value.trim();
  if (!raw) return null;
  raw = raw.replace(/[^\d,.-]/g, "");
  if (!raw || raw === "-" || raw === "." || raw === ",") return null;

  if (raw.includes(",") && raw.includes(".")) {
    raw = raw.replace(/\./g, "").replace(",", ".");
  } else if ((raw.match(/,/g) || []).length > 1) {
    raw = raw.replace(/,/g, "");
  } else if (raw.includes(",")) {
    raw = raw.replace(",", ".");
  } else if ((raw.match(/\./g) || []).length > 1) {
    raw = raw.replace(/\./g, "");
  }

  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed)) return null;
  return roundMoney(parsed);
};

const toIsoDate = (value: string): string | null => {
  const trimmed = value.trim();
  const latin = trimmed.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  const iso = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const year = Number(latin?.[3] || iso?.[1]);
  const month = Number(latin?.[2] || iso?.[2]);
  const day = Number(latin?.[1] || iso?.[3]);
  if (!year || !month || !day) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
};

const readLabeledValue = (lines: string[], labels: string[]) => {
  const wanted = labels.map(fold);
  for (const line of lines) {
    const parts = line.split(/\t+|:/);
    if (parts.length < 2) continue;
    const label = fold(parts[0] || "");
    if (!label || !wanted.some((item) => label.includes(item))) continue;
    return parts.slice(1).join(" ").trim();
  }
  return null;
};

const firstMoney = (value: string) => {
  const match = value.match(/-?[\d.]+,\d{2}|-?\d+(?:\.\d+)?/);
  return match ? parseStatementMoney(match[0]) : null;
};

const amountAndCount = (value: string) => {
  const match = value.match(/(-?[\d.,]+)\s*\(\s*(\d+)\s+operaciones?\s*\)/i);
  if (!match) return null;
  const amount = parseStatementMoney(match[1] || "");
  const count = Number(match[2]);
  if (amount == null || !Number.isInteger(count) || count < 0) return null;
  return { amount, count };
};

const COLUMN_ALIASES = {
  date: ["fecha", "date"],
  reference: ["referencia", "nroreferencia", "numerodereferencia", "ref"],
  description: ["descripcion", "concepto", "detalle"],
  debit: ["debito", "debitos", "egreso", "egresos", "cargo", "cargos"],
  credit: ["credito", "creditos", "ingreso", "ingresos", "abono", "abonos"],
  balance: ["saldo", "balance"],
} as const;

const SUMMARY_LABELS = new Set(["saldoinicial", "saldototal", "saldofinal"]);

type StatementColumn = keyof typeof COLUMN_ALIASES;

const normalizeReference = (value: string) =>
  value
    .trim()
    .replace(/^=\s*/, "")
    .replace(/^"(.*)"$/, "$1")
    .replace(/^['\u2018\u2019\u02BC]+/, "")
    .trim();

const isSummaryText = (value: string) => SUMMARY_LABELS.has(fold(value));

const splitCsv = (line: string, separator: string) => {
  const cells: string[] = [];
  let current = "";
  let quoted = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') {
      if (quoted && line[index + 1] === '"') {
        current += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
      continue;
    }
    if (!quoted && char === separator) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }

  cells.push(current.trim());
  return cells;
};

type RowDelimiter = "tab" | "semicolon" | "comma" | "spaces";

const detectDelimiter = (line: string): RowDelimiter => {
  if (line.includes("\t")) return "tab";
  const semicolons = (line.match(/;/g) || []).length;
  const commas = (line.match(/,/g) || []).length;
  if (semicolons >= 3 && semicolons >= commas) return "semicolon";
  if (commas >= 3) return "comma";
  return "spaces";
};

const splitDecimalCommas = (line: string) => {
  const protectedLine = line.replace(/(\d),(\d)/g, "$1\u0000$2");
  return splitCsv(protectedLine, ",").map((cell) => cell.replaceAll("\u0000", ","));
};

const splitRow = (line: string, delimiter: RowDelimiter) => {
  if (delimiter === "tab") return line.split("\t").map((cell) => cell.trim());
  if (delimiter === "semicolon") return splitCsv(line, ";");
  if (delimiter === "comma") return splitDecimalCommas(line);
  const wide = line.split(/\s{2,}/).map((cell) => cell.trim());
  if (wide.length >= 4) return wide;
  return line.split(/\s+/).map((cell) => cell.trim());
};

const alignMovementCells = (
  cells: string[],
  columns: Map<StatementColumn, number>,
  width: number,
) => {
  const descriptionIndex = columns.get("description");
  if (descriptionIndex == null || cells.length <= width) return cells;

  const tailCount = width - descriptionIndex - 1;
  if (tailCount < 1 || cells.length < descriptionIndex + tailCount) return cells;

  return [
    ...cells.slice(0, descriptionIndex),
    cells.slice(descriptionIndex, cells.length - tailCount).join(" ").trim(),
    ...cells.slice(cells.length - tailCount),
  ];
};

const columnIndexes = (cells: string[]) => {
  const indexes = new Map<StatementColumn, number>();
  cells.forEach((cell, index) => {
    const key = fold(cell);
    if (!key) return;
    for (const [column, aliases] of Object.entries(COLUMN_ALIASES) as Array<
      [StatementColumn, readonly string[]]
    >) {
      if (indexes.has(column)) continue;
      if (aliases.includes(key)) indexes.set(column, index);
    }
  });
  return indexes;
};

const institutionMatchesBank = (institution: string, bank: StatementBank) => {
  const compact = fold(institution);
  if (bank === "Bancamiga") return compact.includes("bancamiga");
  return compact.includes("banplus");
};

const cellAmount = (cells: string[], index: number | undefined) => {
  if (index == null) return 0;
  const parsed = parseStatementMoney(cells[index] || "");
  return parsed == null ? 0 : parsed;
};

const findMovementsTable = (lines: string[]) => {
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] || "";
    const delimiter = detectDelimiter(line);
    const cells = splitRow(line, delimiter);
    const columns = columnIndexes(cells);
    if (columns.has("reference") && columns.has("credit")) {
      return {
        tableStart: index,
        delimiter,
        columns,
        tableWidth: Math.max(...columns.values()) + 1,
      };
    }
  }
  return null;
};

const readMovements = (
  lines: string[],
  table: {
    tableStart: number;
    delimiter: RowDelimiter;
    columns: Map<StatementColumn, number>;
    tableWidth: number;
  },
  options?: { forceDate?: string | null; skipAmbiguousDates?: boolean },
) => {
  const movements: StatementMovement[] = [];
  let openingBalance: number | null = null;
  let closingBalance: number | null = null;

  for (const line of lines.slice(table.tableStart + 1)) {
    const cells = alignMovementCells(
      splitRow(line, table.delimiter),
      table.columns,
      table.tableWidth,
    );
    const description = String(cells[table.columns.get("description") ?? -1] || "").trim();
    const balanceValue =
      cellAmount(cells, table.columns.get("balance")) ||
      [...cells]
        .reverse()
        .map((cell) => parseStatementMoney(cell))
        .find((value): value is number => value != null) ||
      0;
    const summaryCell = cells.find((cell) => isSummaryText(cell)) || "";
    const summaryKey = fold(summaryCell || description);

    if (summaryKey === "saldoinicial") {
      if (balanceValue > 0) openingBalance = balanceValue;
      continue;
    }
    if (summaryKey === "saldototal" || summaryKey === "saldofinal") {
      if (balanceValue > 0) closingBalance = balanceValue;
      continue;
    }
    if (summaryKey && SUMMARY_LABELS.has(summaryKey)) continue;

    const reference = normalizeReference(
      String(cells[table.columns.get("reference") ?? -1] || ""),
    );
    if (
      !reference ||
      fold(reference) === "referencia" ||
      isSummaryText(reference) ||
      isSummaryText(description)
    ) {
      continue;
    }

    const rawDate = cells[table.columns.get("date") ?? -1] || "";
    const parsedDate = options?.skipAmbiguousDates ? null : toIsoDate(rawDate);
    movements.push({
      date: options?.forceDate || parsedDate,
      reference,
      description,
      debit: cellAmount(cells, table.columns.get("debit")),
      credit: cellAmount(cells, table.columns.get("credit")),
    });
  }

  return { movements, openingBalance, closingBalance };
};

const isIsoDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

export const parseBankStatement = (
  documentText: string,
  bank: StatementBank,
  options?: { paymentFrom?: string; paymentTo?: string; paymentDate?: string },
): ParsedBankStatement => {
  const lines = documentText
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+$/g, ""))
    .filter((line) => line.trim());

  const table = findMovementsTable(lines);
  if (!table) throw new Error("El documento no trae la tabla de movimientos");

  const institution = readLabeledValue(lines, ["institucion"]);
  const accountRaw = readLabeledValue(lines, [
    "numerodecuenta",
    "nrodecuenta",
    "cuenta",
  ]);
  const periodRaw = readLabeledValue(lines, ["periododelreporte", "periodo"]);
  const openingRaw = readLabeledValue(lines, ["saldoinicial"]);
  const creditsRaw = readLabeledValue(lines, ["totalcreditos", "totaldeingresos"]);
  const debitsRaw = readLabeledValue(lines, ["totaldebitos", "totaldeegresos"]);
  const closingRaw = readLabeledValue(lines, ["saldofinal"]);

  const hasLabeledHeader = Boolean(
    institution &&
      accountRaw &&
      periodRaw &&
      openingRaw &&
      creditsRaw &&
      debitsRaw &&
      closingRaw,
  );

  if (hasLabeledHeader) {
    if (!institutionMatchesBank(institution || "", bank)) {
      throw new Error(`El documento no corresponde a ${bank}`);
    }

    const accountNumber = String(accountRaw || "").replace(/\D/g, "");
    if (accountNumber.length < 10) {
      throw new Error("El documento no trae un número de cuenta válido");
    }

    const periodMatch = String(periodRaw || "").match(
      /(\d{2}\/\d{2}\/\d{4})\s+al\s+(\d{2}\/\d{2}\/\d{4})/i,
    );
    const periodFrom = toIsoDate(periodMatch?.[1] || "");
    const periodTo = toIsoDate(periodMatch?.[2] || "");
    if (!periodFrom || !periodTo || periodFrom > periodTo) {
      throw new Error("El período del reporte no es válido");
    }

    const openingBalance = firstMoney(openingRaw || "");
    const closingBalance = firstMoney(closingRaw || "");
    const credits = amountAndCount(creditsRaw || "");
    const debits = amountAndCount(debitsRaw || "");
    if (openingBalance == null || closingBalance == null || !credits || !debits) {
      throw new Error("El documento no trae los saldos o los totales de operaciones");
    }

    const { movements } = readMovements(lines, table);
    const creditMovements = movements.filter((movement) => movement.credit > 0);
    const creditSum = roundMoney(
      creditMovements.reduce((total, movement) => total + movement.credit, 0),
    );
    const net = roundMoney(openingBalance + credits.amount - debits.amount);

    return {
      bank,
      header: {
        institution: institution || bank,
        accountNumber,
        periodFrom,
        periodTo,
        openingBalance,
        creditTotal: credits.amount,
        creditCount: credits.count,
        debitTotal: debits.amount,
        debitCount: debits.count,
        closingBalance,
      },
      movements,
      credits: creditMovements,
      creditCountMatches: creditMovements.length === credits.count,
      creditTotalMatches: Math.abs(creditSum - credits.amount) <= MONEY_TOLERANCE,
      balanceMatches: Math.abs(net - closingBalance) <= MONEY_TOLERANCE,
      tableOnly: false,
    };
  }

  const paymentFrom = (options?.paymentFrom || options?.paymentDate || "").trim();
  const paymentTo = (options?.paymentTo || options?.paymentFrom || options?.paymentDate || "").trim();
  if (!isIsoDay(paymentFrom) || !isIsoDay(paymentTo) || paymentFrom > paymentTo) {
    throw new Error("Elige el rango de fechas de los pagos para este estado de cuenta");
  }

  const { movements, openingBalance, closingBalance } = readMovements(lines, table, {
    // Banplus table exports often use ambiguous Excel dates; the selected range drives the match.
    skipAmbiguousDates: true,
  });
  const creditMovements = movements.filter((movement) => movement.credit > 0);
  const debitMovements = movements.filter((movement) => movement.debit > 0);
  const creditTotal = roundMoney(
    creditMovements.reduce((total, movement) => total + movement.credit, 0),
  );
  const debitTotal = roundMoney(
    debitMovements.reduce((total, movement) => total + movement.debit, 0),
  );
  const open = openingBalance ?? 0;
  const close = closingBalance ?? roundMoney(open + creditTotal - debitTotal);
  const net = roundMoney(open + creditTotal - debitTotal);

  return {
    bank,
    header: {
      institution: bank,
      accountNumber: "",
      periodFrom: paymentFrom,
      periodTo: paymentTo,
      openingBalance: open,
      creditTotal,
      creditCount: creditMovements.length,
      debitTotal,
      debitCount: debitMovements.length,
      closingBalance: close,
    },
    movements,
    credits: creditMovements,
    creditCountMatches: true,
    creditTotalMatches: true,
    balanceMatches:
      openingBalance == null || closingBalance == null
        ? true
        : Math.abs(net - close) <= MONEY_TOLERANCE,
    tableOnly: true,
  };
};

export const formatStatementDay = (iso: string) => {
  const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return iso;
  return `${match[3]}/${match[2]}/${match[1]}`;
};

export const formatStatementRange = (from: string, to: string) => {
  if (from === to) return formatStatementDay(from);
  return `${formatStatementDay(from)} al ${formatStatementDay(to)}`;
};

export const statementDayBlockReason = (
  header: Pick<StatementHeader, "periodFrom" | "periodTo">,
  from: string,
  to: string = from,
  options?: { tableOnly?: boolean },
) => {
  if (!isIsoDay(from) || !isIsoDay(to) || from > to) {
    return "Elige el rango de fechas de los pagos";
  }
  if (options?.tableOnly) {
    return header.periodFrom === from && header.periodTo === to
      ? null
      : "El rango elegido no coincide con el del análisis";
  }
  if (header.periodFrom !== from || header.periodTo !== to) {
    return `El archivo es del ${formatStatementRange(header.periodFrom, header.periodTo)} y el rango elegido es el ${formatStatementRange(from, to)}.`;
  }
  return null;
};

export const creditsForStatementRange = (
  credits: StatementMovement[],
  from: string,
  to: string = from,
) =>
  credits.filter(
    (movement) => !movement.date || (movement.date >= from && movement.date <= to),
  );

/** @deprecated Prefer creditsForStatementRange */
export const creditsForStatementDay = (credits: StatementMovement[], day: string) =>
  creditsForStatementRange(credits, day, day);

export const statementReferencesMatch = (left: string, right: string) => {
  const first = left.replace(/\D/g, "");
  const second = right.replace(/\D/g, "");
  if (first.length < 6 || second.length < 6) return false;
  return first === second || first.endsWith(second) || second.endsWith(first);
};

const sameMoney = (left: number, right: number) =>
  Math.abs(left - right) <= MONEY_TOLERANCE;

export const matchStatementCredits = (input: {
  bank: StatementBank;
  credits: StatementMovement[];
  payments: StatementCandidate[];
}): StatementMatchResult => {
  const pool = input.payments.filter((payment) => {
    if (payment.status === "RECHAZADO" || payment.status === "DUPLICADO") return false;
    return officialReceptorBank(payment.bank) === (input.bank as OfficialReceptorBank);
  });

  const claims = input.credits.map((movement) => {
    const hits = pool.filter((payment) =>
      statementReferencesMatch(payment.transactionCode || "", movement.reference),
    );
    if (hits.length <= 1) return { movement, hits };
    const byAmount = hits.filter(
      (payment) => payment.amountBs != null && sameMoney(payment.amountBs, movement.credit),
    );
    return { movement, hits: byAmount.length === 1 ? byAmount : hits };
  });

  const owners = new Map<string, number>();
  for (const claim of claims) {
    if (claim.hits.length !== 1) continue;
    const id = claim.hits[0]?.id;
    if (!id) continue;
    owners.set(id, (owners.get(id) || 0) + 1);
  }

  const ready: StatementReadyMatch[] = [];
  const held: StatementHeldMatch[] = [];
  const missing: StatementMovement[] = [];

  for (const claim of claims) {
    if (!claim.hits.length) {
      missing.push(claim.movement);
      continue;
    }

    const payment = claim.hits[0];
    const shared = Boolean(payment && (owners.get(payment.id) || 0) > 1);
    if (claim.hits.length > 1 || shared || !payment) {
      held.push({
        reason: "ambiguous",
        movement: claim.movement,
        payments: claim.hits,
      });
      continue;
    }

    if (payment.conciliado) {
      held.push({
        reason: "conciliado",
        movement: claim.movement,
        payments: [payment],
      });
      continue;
    }

    if (!payment.registered) {
      held.push({
        reason: "sin_registrar",
        movement: claim.movement,
        payments: [payment],
      });
      continue;
    }

    ready.push({ movement: claim.movement, payment });
  }

  return { ready, held, missing };
};
