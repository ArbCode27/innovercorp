import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  creditsForStatementRange,
  matchStatementCredits,
  parseBankStatement,
  statementDayBlockReason,
  STATEMENT_BANKS,
  type StatementBank,
  type StatementCandidate,
  type StatementPreview,
} from "@/app/crm/_lib/bank-statement";
import type { CrmPayment } from "@/app/api/crm/_lib/crm-payments";
import { officialReceptorBank } from "@/app/crm/_lib/payments";
import { workbookBufferToText } from "@/app/crm/_lib/spreadsheet-text";
import { paymentAmountForSae, readSaePaymentSnapshot } from "@/lib/sae/contract";
import { listActiveSaeAccounts } from "@/lib/sae/store";
import { requireCrmSession } from "../../_lib/crm-session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BYTES = 8_000_000;
const MAX_PAYMENTS = 2000;

const bankSchema = z.enum(STATEMENT_BANKS);
const isoDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

const readStatementText = async (file: File) => {
  const buffer = Buffer.from(await file.arrayBuffer());
  if (!buffer.length) throw new Error("El archivo está vacío");
  if (buffer.length > MAX_BYTES) throw new Error("El archivo supera 8 MB");

  const name = file.name.toLowerCase();
  const isZip = buffer.subarray(0, 2).toString("utf8") === "PK";
  const isOle =
    buffer.length >= 8 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0;
  if (name.endsWith(".xlsx") || name.endsWith(".xls") || isZip || isOle) {
    return workbookBufferToText(buffer);
  }
  return buffer.toString("utf8");
};

export const POST = async (request: NextRequest) => {
  const form = await request.formData().catch(() => null);
  const fileValue = form?.get("file");
  const bankValue = form?.get("bank");
  const agentValue = form?.get("agent_id");
  const fromValue = form?.get("payment_from") ?? form?.get("payment_date");
  const toValue = form?.get("payment_to") ?? fromValue;
  const paymentFrom = typeof fromValue === "string" ? fromValue.trim() : "";
  const paymentTo = typeof toValue === "string" ? toValue.trim() : "";
  const bankParsed = bankSchema.safeParse(typeof bankValue === "string" ? bankValue : "");

  if (
    !(fileValue instanceof File) ||
    !bankParsed.success ||
    !isoDay(paymentFrom) ||
    !isoDay(paymentTo) ||
    paymentFrom > paymentTo
  ) {
    return NextResponse.json(
      { error: "Elige el banco, el rango de fechas y adjunta el estado de cuenta" },
      { status: 400 },
    );
  }

  const session = await requireCrmSession(request, {
    body: { agent_id: typeof agentValue === "string" ? agentValue : "" },
  });
  if ("error" in session) return session.error;

  let statement;
  try {
    const text = await readStatementText(fileValue);
    statement = parseBankStatement(text, bankParsed.data, {
      paymentFrom,
      paymentTo,
    });
    const dayReason = statementDayBlockReason(
      statement.header,
      paymentFrom,
      paymentTo,
      { tableOnly: statement.tableOnly },
    );
    if (dayReason) throw new Error(dayReason);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "No se pudo leer el documento" },
      { status: 400 },
    );
  }

  let accounts;
  try {
    accounts = await listActiveSaeAccounts(session.supabase, session.organizationId);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "No se pudo leer el catálogo SAE" },
      { status: 502 },
    );
  }

  const bankAccounts = accounts.filter(
    (account) =>
      officialReceptorBank(account.receptor_bank || account.banco) === bankParsed.data,
  );
  const accountMatches = statement.header.accountNumber
    ? accounts.filter(
        (account) =>
          String(account.numero_cuenta || "").replace(/\D/g, "") ===
          statement.header.accountNumber,
      )
    : [];
  const bankAccountMatches = accountMatches.filter(
    (account) =>
      officialReceptorBank(account.receptor_bank || account.banco) === bankParsed.data,
  );
  const account = statement.tableOnly
    ? bankAccounts.length === 1
      ? bankAccounts[0]
      : null
    : bankAccountMatches.length === 1
      ? bankAccountMatches[0]
      : accountMatches.length === 1
        ? accountMatches[0]
        : null;

  const { data, error } = await session.supabase
    .from("crm_payments")
    .select(
      "id, client_name, transaction_code, amount, amount_raw, bank, payment_date, status, receipt_metadata",
    )
    .gte("payment_date", paymentFrom)
    .lte("payment_date", paymentTo)
    .limit(MAX_PAYMENTS);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const payments = (data || []) as CrmPayment[];
  const candidates: StatementCandidate[] = payments.map((payment) => {
    const snapshot = readSaePaymentSnapshot(payment.receipt_metadata);
    return {
      id: payment.id,
      clientName: payment.client_name,
      transactionCode: payment.transaction_code,
      amountBs: paymentAmountForSae(payment),
      bank: payment.bank,
      status: payment.status,
      // Conciliables vía /conciliados: en CRM y sin registro legado /reportes.
      registered: !Boolean(snapshot.registro_at),
      conciliado: Boolean(snapshot.conciliado_at),
    };
  });

  const matched = matchStatementCredits({
    bank: bankParsed.data as StatementBank,
    credits: creditsForStatementRange(statement.credits, paymentFrom, paymentTo),
    payments: candidates,
  });

  const warnings: string[] = [];
  if (payments.length >= MAX_PAYMENTS) {
    warnings.push("Se revisaron los primeros 2000 pagos del rango.");
  }
  if (!statement.balanceMatches) {
    warnings.push("El saldo final no cuadra con el saldo inicial, los créditos y los débitos.");
  }

  let blockReason: string | null = null;
  if (!statement.creditCountMatches || !statement.creditTotalMatches) {
    blockReason = "Los créditos leídos no cuadran con el total del encabezado.";
  } else if (!account) {
    blockReason = statement.tableOnly
      ? bankAccounts.length > 1
        ? `Hay ${bankAccounts.length} cuentas de ${bankParsed.data} activas en SAE. Deja una sola activa para conciliar.`
        : `No hay una cuenta de ${bankParsed.data} activa en el catálogo SAE.`
      : "La cuenta del documento no está en el catálogo SAE.";
  } else if (!matched.ready.length) {
      blockReason = "No hay pagos listos para conciliar con este documento.";
  }

  const idCuba = account?.id_cuba || "";
  const preview: StatementPreview = {
    ok: true,
    canReconcile: blockReason == null,
    blockReason,
    header: statement.header,
    account: account
      ? {
          id_cuba: account.id_cuba,
          banco: String(account.banco || bankParsed.data),
          numero_cuenta: String(account.numero_cuenta || statement.header.accountNumber),
        }
      : null,
    ready: matched.ready.map((item) => ({
      paymentId: item.payment.id,
      clientName: item.payment.clientName || "Sin cliente",
      reference: item.payment.transactionCode || item.movement.reference,
      amount: item.movement.credit,
      idCuba,
      bank: bankParsed.data,
    })),
    held: matched.held.map((item) => ({
      reason: item.reason,
      reference: item.movement.reference,
      amount: item.movement.credit,
      clients: item.payments.map((payment) => payment.clientName || "Sin cliente"),
    })),
    missing: matched.missing.map((movement) => ({
      reference: movement.reference,
      amount: movement.credit,
      description: movement.description,
    })),
    warnings,
    paymentFrom,
    paymentTo,
  };

  return NextResponse.json(preview);
};
