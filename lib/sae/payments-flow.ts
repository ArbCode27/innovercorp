import type { SupabaseClient } from "@supabase/supabase-js";
import type { CrmPayment } from "@/app/api/crm/_lib/crm-payments";
import { getBcvRate } from "@/app/api/crm/_lib/dolarvzla-rate";
import {
  asRecord,
  buildSaePaymentBody,
  digitsOnly,
  formatSaeCambio,
  isFalseAlreadyRegisteredConciliado,
  keepAbonadoForFranchise,
  paymentAmountForSae,
  paymentDateForSae,
  pickSaeContract,
  saePaymentContractId,
  readAbonado,
  readAccountLastDigits,
  readSaeCambioFromMetadata,
  readSaePaymentSnapshot,
  resolveSaeCollectionAccount,
  SAE_IMPORT_FRANCHISE,
  SAE_ACCOUNT_NOT_IN_CATALOG_MESSAGE,
  SAE_BLOCKED_PAYMENT_MESSAGE,
  SAE_MULTIPLE_ACCOUNTS_MESSAGE,
  SAE_MULTIPLE_CONTRACTS_MESSAGE,
  SAE_NO_ACCOUNT_MESSAGE,
  SAE_NO_CONTRACT_MESSAGE,
  shouldSkipSaeRegister,
  type SaeBankAccount,
  type SaeStage,
} from "./contract";
import { explainSaePaymentError } from "./errors";
import { postSaePayment, searchSaeAbonados, type SaeCredentials } from "./http";
import { listActiveSaeAccounts, loadSaeChannelAccounts, readStoredResult } from "./store";

export type SaePaymentErrorDetail = {
  sae_raw: string | null;
  reason_code: string | null;
  request: {
    id_contrato: string | null;
    id_cuba: string | null;
    monto: number | null;
    referencia: string | null;
    fecha: string | null;
    cambio: string | null;
  } | null;
};

type SaePaymentResult = {
  ok: boolean;
  payment: CrmPayment;
  error: string | null;
  alreadyInSae?: boolean;
  detail?: SaePaymentErrorDetail | null;
};

const blockedStatus = (status: string | null | undefined) =>
  status === "RECHAZADO" || status === "DUPLICADO";

const withSnapshot = (payment: CrmPayment) => ({
  ...payment,
  sae: readSaePaymentSnapshot(payment.receipt_metadata),
});

const saveMetadata = async (
  supabase: SupabaseClient,
  payment: CrmPayment,
  patch: Record<string, unknown>,
) => {
  const { data: latest, error: readError } = await supabase
    .from("crm_payments")
    .select("receipt_metadata")
    .eq("id", payment.id)
    .maybeSingle<{ receipt_metadata: unknown }>();

  if (readError) throw new Error(readError.message);

  const current = asRecord(latest?.receipt_metadata) || asRecord(payment.receipt_metadata) || {};
  const { data, error } = await supabase
    .from("crm_payments")
    .update({ receipt_metadata: { ...current, ...patch } })
    .eq("id", payment.id)
    .select("*")
    .maybeSingle<CrmPayment>();

  if (error) throw new Error(error.message);
  if (!data) throw new Error("No se pudo actualizar el pago");
  return data;
};

const failure = async (
  supabase: SupabaseClient,
  payment: CrmPayment,
  stage: SaeStage,
  errorKey: "sae_registro_error" | "sae_conciliado_error",
  message: string,
  extra: Record<string, unknown> = {},
  detail: SaePaymentErrorDetail | null = null,
): Promise<SaePaymentResult> => {
  const now = new Date().toISOString();
  const updated = await saveMetadata(supabase, payment, {
    sae_stage: stage,
    [errorKey]: message,
    ...(errorKey === "sae_registro_error" ? { sae_registro_attempt_at: now } : {}),
    ...(detail?.sae_raw
      ? {
          [`${errorKey}_sae_raw`]: detail.sae_raw,
          [`${errorKey}_reason_code`]: detail.reason_code,
        }
      : {}),
    ...extra,
  });
  return { ok: false, payment: updated, error: message, detail };
};

const phoneFrom = (payment: CrmPayment) => {
  const phone = String(payment.phone_id || "").trim();
  return phone ? phone.slice(0, 30) : null;
};

type ResolvedCambio =
  | { ok: true; cambio: string; source: "payment" | "bcv" }
  | { ok: false; error: string };

export const resolveSaeCambio = async (
  payment: CrmPayment,
  forcedCambio?: string | null,
): Promise<ResolvedCambio> => {
  const fromForced = formatSaeCambio(forcedCambio);
  if (fromForced) return { ok: true, cambio: fromForced, source: "payment" };

  const fromMeta = readSaeCambioFromMetadata(payment.receipt_metadata);
  if (fromMeta) return { ok: true, cambio: fromMeta, source: "payment" };

  try {
    const rate = await getBcvRate();
    const cambio = formatSaeCambio(rate.rate);
    if (!cambio) {
      return {
        ok: false,
        error: "No se pudo obtener la tasa de cambio (BCV) para enviar a SAE.",
      };
    }
    return { ok: true, cambio, source: "bcv" };
  } catch (error) {
    const detail = error instanceof Error ? error.message : "error de tasa BCV";
    return {
      ok: false,
      error: `No se pudo obtener la tasa de cambio (BCV) para SAE: ${detail}`,
    };
  }
};

export const registerPaymentInSae = async (input: {
  supabase: SupabaseClient;
  organizationId: string;
  payment: CrmPayment;
  credentials: SaeCredentials;
  force?: boolean;
  forcedAccount?: SaeBankAccount | null;
}): Promise<SaePaymentResult> => {
  const payment = input.payment;
  if (blockedStatus(payment.status)) {
    return { ok: false, payment, error: SAE_BLOCKED_PAYMENT_MESSAGE };
  }
  if (shouldSkipSaeRegister(payment.receipt_metadata, Boolean(input.force))) {
    return { ok: true, payment, error: null };
  }

  const snapshot = readSaePaymentSnapshot(payment.receipt_metadata);
  let abonadoId = snapshot.abonado_id;
  let contractId = abonadoId || snapshot.id_contrato;
  const cedula = digitsOnly(payment.cedula);

  if (!contractId) {
    const search = await searchSaeAbonados(input.credentials, {
      cedula,
      franquiciaNombre: SAE_IMPORT_FRANCHISE,
      limit: 20,
    });
    const picked = pickSaeContract(
      search.data
        .map(readAbonado)
        .filter((item) => keepAbonadoForFranchise(item.franquiciaNombre, SAE_IMPORT_FRANCHISE)),
      cedula,
    );
    const paymentContractId = picked.contract ? saePaymentContractId(picked.contract) : null;
    if (!picked.contract || !paymentContractId) {
      const message =
        picked.reason === "multiple"
          ? SAE_MULTIPLE_CONTRACTS_MESSAGE
          : SAE_NO_CONTRACT_MESSAGE;
      return failure(input.supabase, payment, "pendiente_contrato", "sae_registro_error", message);
    }
    contractId = paymentContractId;
    abonadoId = picked.contract.abonadoId || paymentContractId;
  }

  let account = input.forcedAccount || null;

  if (!account) {
    const [local, channelAccounts] = await Promise.all([
      listActiveSaeAccounts(input.supabase, input.organizationId),
      loadSaeChannelAccounts(input.supabase, input.organizationId),
    ]);
    const catalog = local.map((row) => ({
      id_cuba: row.id_cuba,
      banco: String(row.banco || ""),
      numero_cuenta: String(row.numero_cuenta || ""),
      receptor_bank: row.receptor_bank,
    }));
    const chosen = snapshot.id_cuba
      ? catalog.find((row) => row.id_cuba === snapshot.id_cuba) || null
      : null;
    if (chosen) {
      account = chosen;
    } else {
      const resolved = resolveSaeCollectionAccount({
        receiptBank: String(payment.bank || ""),
        lastDigits: readAccountLastDigits(payment.receipt_metadata),
        accounts: catalog,
        channelAccounts,
      });
      if (resolved.account) {
        account = resolved.account;
      } else {
        const message =
          resolved.reason === "multiple" ? SAE_MULTIPLE_ACCOUNTS_MESSAGE : SAE_NO_ACCOUNT_MESSAGE;
        return failure(
          input.supabase,
          payment,
          "pendiente_cuenta",
          "sae_registro_error",
          message,
          {
            sae_id_contrato: contractId,
            sae_abonado_id: abonadoId,
          },
        );
      }
    }
  }

  const monto = paymentAmountForSae(payment);
  const fecha = paymentDateForSae(payment.payment_date);
  const referencia = String(payment.transaction_code || "").trim();
  if (!monto) {
    return failure(input.supabase, payment, "error", "sae_registro_error", "El monto del pago no es válido.", {
      sae_id_contrato: contractId,
      sae_abonado_id: abonadoId,
    });
  }
  if (!referencia) {
    return failure(input.supabase, payment, "error", "sae_registro_error", "El pago no tiene referencia.", {
      sae_id_contrato: contractId,
      sae_abonado_id: abonadoId,
    });
  }
  if (!fecha) {
    return failure(
      input.supabase,
      payment,
      "error",
      "sae_registro_error",
      "La fecha del pago no tiene formato yyyy-mm-dd.",
      { sae_id_contrato: contractId, sae_abonado_id: abonadoId },
    );
  }

  const cambioResolved = await resolveSaeCambio(payment);
  if (!cambioResolved.ok) {
    return failure(
      input.supabase,
      payment,
      "error",
      "sae_registro_error",
      cambioResolved.error,
      {
        sae_id_contrato: contractId,
        sae_abonado_id: abonadoId,
      },
    );
  }

  const now = new Date().toISOString();
  const body = buildSaePaymentBody({
    modo: "reportes",
    id_contrato: contractId,
    id_cuba: account.id_cuba,
    monto,
    referencia,
    fecha,
    observacion: `Registrado CRM #${payment.id.slice(0, 8)}`,
    cambio: cambioResolved.cambio,
    telefono: phoneFrom(payment),
  });

  console.info("[SAE] registrar_request", {
    payment_id: payment.id,
    id_contrato: contractId,
    id_cuba: account.id_cuba,
    monto,
    referencia,
    fecha,
    cambio: body.cambio,
    cambio_source: cambioResolved.source,
  });

  try {
    const payload = await postSaePayment(input.credentials, "reportes", body);
    const updated = await saveMetadata(input.supabase, payment, {
      sae_stage: "registrada",
      sae_id_contrato: contractId,
      sae_abonado_id: abonadoId,
      sae_id_cuba: account.id_cuba,
      sae_registro_id_cuba: account.id_cuba,
      sae_banco: account.banco || null,
      sae_numero_cuenta: account.numero_cuenta || null,
      sae_registro_at: now,
      sae_registro_attempt_at: now,
      sae_registro_result: readStoredResult(payload),
      sae_registro_error: null,
      ...(cambioResolved.source === "bcv"
        ? { bcv_rate: Number(cambioResolved.cambio), cambio: cambioResolved.cambio }
        : {}),
    });
    return { ok: true, payment: updated, error: null };
  } catch (error) {
    const raw = error instanceof Error ? error.message : "La facturación rechazó el pago";
    const explained = explainSaePaymentError(raw, "reportes");
    console.warn("[SAE] registrar_failed", {
      payment_id: payment.id,
      referencia,
      id_cuba: account.id_cuba,
      monto,
      fecha,
      cambio: body.cambio,
      sae_raw: explained.raw || raw,
      reason_code: explained.code,
      message: explained.message,
    });

    if (explained.code === "already_registered") {
      const updated = await saveMetadata(input.supabase, payment, {
        sae_stage: "registrada",
        sae_id_contrato: contractId,
        sae_abonado_id: abonadoId,
        sae_id_cuba: account.id_cuba,
        sae_registro_id_cuba: account.id_cuba,
        sae_banco: account.banco || null,
        sae_numero_cuenta: account.numero_cuenta || null,
        sae_registro_at: now,
        sae_registro_attempt_at: now,
        sae_registro_result: {
          note: "already_registered",
          sae_raw: explained.raw || raw,
        },
        sae_registro_error: null,
        ...(cambioResolved.source === "bcv"
          ? { bcv_rate: Number(cambioResolved.cambio), cambio: cambioResolved.cambio }
          : {}),
      });
      console.info("[SAE] registrar_already_in_sae", {
        payment_id: payment.id,
        referencia,
        id_cuba: account.id_cuba,
      });
      return {
        ok: true,
        payment: updated,
        error: null,
        alreadyInSae: true,
      };
    }

    return failure(input.supabase, payment, "error", "sae_registro_error", explained.message, {
      sae_id_contrato: contractId,
      sae_abonado_id: abonadoId,
      sae_id_cuba: account.id_cuba,
      sae_registro_attempt_at: now,
    });
  }
};

export const reconcilePaymentInSae = async (input: {
  supabase: SupabaseClient;
  organizationId: string;
  payment: CrmPayment;
  credentials: SaeCredentials;
  idCuba: string;
}): Promise<SaePaymentResult> => {
  if (blockedStatus(input.payment.status)) {
    return { ok: false, payment: input.payment, error: SAE_BLOCKED_PAYMENT_MESSAGE };
  }

  let payment = input.payment;
  const currentSnapshot = readSaePaymentSnapshot(payment.receipt_metadata);
  if (currentSnapshot.conciliado_at) {
    if (!isFalseAlreadyRegisteredConciliado(payment.receipt_metadata)) {
      return { ok: true, payment, error: null };
    }
    console.info("[SAE] conciliar_retry_false_already_registered", {
      payment_id: payment.id,
    });
    payment = await saveMetadata(input.supabase, payment, {
      sae_stage: "registrada",
      sae_conciliado_at: null,
      sae_conciliado_result: null,
      sae_conciliado_error: null,
    });
  }

  const catalog = await listActiveSaeAccounts(input.supabase, input.organizationId);
  const selected = catalog.find((row) => row.id_cuba === input.idCuba);
  const account = selected
    ? {
        id_cuba: selected.id_cuba,
        banco: String(selected.banco || ""),
        numero_cuenta: String(selected.numero_cuenta || ""),
      }
    : null;
  if (!account) {
    return {
      ok: false,
      payment,
      error: SAE_ACCOUNT_NOT_IN_CATALOG_MESSAGE,
    };
  }

  if (!readSaePaymentSnapshot(payment.receipt_metadata).registro_at) {
    const registered = await registerPaymentInSae({
      supabase: input.supabase,
      organizationId: input.organizationId,
      payment,
      credentials: input.credentials,
      force: true,
      forcedAccount: account,
    });
    payment = registered.payment;
    if (!readSaePaymentSnapshot(payment.receipt_metadata).registro_at) {
      return {
        ok: false,
        payment,
        error:
          registered.error ||
          readSaePaymentSnapshot(payment.receipt_metadata).error ||
          SAE_NO_CONTRACT_MESSAGE,
      };
    }
  }

  const snapshot = readSaePaymentSnapshot(payment.receipt_metadata);
  const contractId = snapshot.abonado_id || snapshot.id_contrato;
  if (!contractId) {
    return failure(
      input.supabase,
      payment,
      "error",
      "sae_conciliado_error",
      SAE_NO_CONTRACT_MESSAGE,
    );
  }

  const monto = paymentAmountForSae(payment);
  const fecha = paymentDateForSae(payment.payment_date);
  const referencia = String(payment.transaction_code || "").trim();
  if (!monto || !referencia || !fecha) {
    const message = !monto
      ? "El monto del pago no es válido."
      : !referencia
        ? "El pago no tiene referencia."
        : "La fecha del pago no tiene formato yyyy-mm-dd.";
    return failure(input.supabase, payment, "error", "sae_conciliado_error", message);
  }

  const cambioResolved = await resolveSaeCambio(payment);
  if (!cambioResolved.ok) {
    return failure(
      input.supabase,
      payment,
      "error",
      "sae_conciliado_error",
      cambioResolved.error,
    );
  }

  const body = buildSaePaymentBody({
    modo: "conciliados",
    id_contrato: contractId,
    id_cuba: account.id_cuba,
    monto,
    referencia,
    fecha,
    observacion: `Conciliado CRM #${payment.id.slice(0, 8)}`,
    cambio: cambioResolved.cambio,
    telefono: null,
  });

  console.info("[SAE] conciliar_start", {
    payment_id: payment.id,
    organization_id: input.organizationId,
    cambio_source: cambioResolved.source,
    payload: body,
  });

  try {
    const payload = await postSaePayment(input.credentials, "conciliados", body);
    console.info("[SAE] conciliar_ok", {
      payment_id: payment.id,
      payload: body,
      response: payload,
      stored_result: readStoredResult(payload),
    });
    const updated = await saveMetadata(input.supabase, payment, {
      sae_stage: "conciliada",
      sae_id_cuba: account.id_cuba,
      sae_banco: account.banco || null,
      sae_numero_cuenta: account.numero_cuenta || null,
      sae_conciliado_at: new Date().toISOString(),
      sae_conciliado_result: readStoredResult(payload),
      sae_conciliado_error: null,
      ...(cambioResolved.source === "bcv"
        ? { bcv_rate: Number(cambioResolved.cambio), cambio: cambioResolved.cambio }
        : {}),
    });
    return { ok: true, payment: updated, error: null };
  } catch (error) {
    const raw =
      error instanceof Error ? error.message : "La facturación rechazó la conciliación";
    const explained = explainSaePaymentError(raw, "conciliados");
    const saeError =
      error && typeof error === "object" && "status" in error
        ? (error as { status?: number; payload?: unknown; rawBody?: string | null })
        : null;
    const detail: SaePaymentErrorDetail = {
      sae_raw: explained.raw || raw,
      reason_code: explained.code,
      request: {
        id_contrato: contractId,
        id_cuba: account.id_cuba,
        monto,
        referencia,
        fecha,
        cambio: String(body.cambio || ""),
      },
    };
    console.warn("[SAE] conciliar_failed", {
      payment_id: payment.id,
      payload: body,
      sae_raw: detail.sae_raw,
      reason_code: detail.reason_code,
      message: explained.message,
      http_status: saeError?.status ?? null,
      response: saeError?.payload ?? null,
      response_raw: saeError?.rawBody ? String(saeError.rawBody).slice(0, 2000) : null,
    });

    return failure(
      input.supabase,
      payment,
      "error",
      "sae_conciliado_error",
      explained.message,
      {},
      detail,
    );
  }
};

export const presentSaePayment = (payment: CrmPayment) => withSnapshot(payment);
