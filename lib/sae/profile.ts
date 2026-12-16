import {
  buildSaePlanLabel,
  digitsOnly,
  pickSaeContract,
  readAbonado,
  readSaldoActual,
  readSaeServices,
  saeContractStatus,
  type SaeChatProfile,
  type SaeCredentials,
} from "./contract";
import { buildBillingSnapshot, readInvoiceList, readSaldoBilling } from "./billing-snapshot";
import {
  getSaeAbonado,
  getSaeAbonadoEstadoCuenta,
  getSaeAbonadoFacturas,
  getSaeAbonadoSaldo,
  getSaeAbonadoServicios,
  SaeApiError,
  searchSaeAbonados,
} from "./http";

const settled = async <T>(promise: Promise<T>) => {
  try {
    return { ok: true as const, value: await promise };
  } catch {
    return { ok: false as const, value: null };
  }
};

export const buildSaeChatProfile = async (
  credentials: SaeCredentials,
  cedula: string,
): Promise<{ profile: SaeChatProfile | null; message: string | null }> => {
  const digits = digitsOnly(cedula);
  const search = await searchSaeAbonados(credentials, { cedula: digits, limit: 20 });
  const items = search.data.map(readAbonado);
  const picked = pickSaeContract(items, digits);

  if (!picked.contract || !picked.contractId) {
    return {
      profile: null,
      message:
        picked.reason === "multiple"
          ? "Hay más de un contrato para esta cédula."
          : "No se encontró un contrato para esta cédula.",
    };
  }

  const abonadoId = picked.contract.abonadoId || picked.contractId;
  const [detailResult, saldoResult, servicesResult, facturasResult] = await Promise.all([
    settled(getSaeAbonado(credentials, abonadoId)),
    settled(getSaeAbonadoSaldo(credentials, abonadoId)),
    settled(getSaeAbonadoServicios(credentials, abonadoId)),
    settled(getSaeAbonadoFacturas(credentials, abonadoId, { limit: 20 })),
  ]);

  const detail = detailResult.ok
    ? readAbonado(detailResult.value.data)
    : picked.contract;
  const source = detail.abonadoId ? detail : picked.contract;
  const saldo = saldoResult.ok ? readSaldoBilling(saldoResult.value) : null;
  const invoices = facturasResult.ok ? readInvoiceList(facturasResult.value) : [];
  const billing = buildBillingSnapshot({
    saldoActual: saldo?.saldoActual ?? (saldoResult.ok ? readSaldoActual({ data: saldoResult.value.data }) : null),
    montoPendienteConciliar: saldo?.montoPendienteConciliar ?? null,
    categoryDebt: saldo?.categoryDebt ?? null,
    contractStatus: source.estado || picked.contract.estado,
    invoices,
    invoicesConfirmed: facturasResult.ok,
    abonadoId,
  });
  const services = servicesResult.ok
    ? readSaeServices({ data: servicesResult.value.data })
    : [];

  return {
    profile: {
      source: "sae",
      cedula: digits,
      phone:
        source.telefonoMovil ||
        source.telefono ||
        picked.contract.telefonoMovil ||
        picked.contract.telefono,
      location: source.direccionServicio || picked.contract.direccionServicio,
      status: saeContractStatus(source.estado || picked.contract.estado),
      debt: billing.hasDebt ? billing.debt : billing.clear ? 0 : null,
      hasDebt: billing.hasDebt,
      balanceClear: billing.clear,
      plan: buildSaePlanLabel(services),
    },
    message: null,
  };
};

/** Bundle de ficha abonado: detalle + saldo + servicios (+ estado-cuenta opcional). */
export const loadSaeAbonadoBundle = async (
  credentials: SaeCredentials,
  abonadoId: string,
  includeEstadoCuenta: boolean,
) => {
  const [detalleRes, saldoRes, serviciosRes, estadoCuentaRes] =
    await Promise.all([
      getSaeAbonado(credentials, abonadoId).catch((error) => {
        console.warn("[SAE_ABONADO] detalle_failed", error);
        return null;
      }),
      getSaeAbonadoSaldo(credentials, abonadoId).catch((error) => {
        console.warn("[SAE_ABONADO] saldo_failed", error);
        return null;
      }),
      getSaeAbonadoServicios(credentials, abonadoId).catch((error) => {
        console.warn("[SAE_ABONADO] servicios_failed", error);
        return null;
      }),
      includeEstadoCuenta
        ? getSaeAbonadoEstadoCuenta(credentials, abonadoId, { limit: 10 }).catch(
            (error) => {
              console.warn("[SAE_ABONADO] estado_cuenta_failed", error);
              return null;
            },
          )
        : Promise.resolve(null),
    ]);

  if (!detalleRes && !saldoRes) {
    throw new SaeApiError("No se encontró el abonado", 404);
  }

  return {
    abonado: detalleRes?.data || null,
    saldo: saldoRes?.data || null,
    servicios: serviciosRes?.data || [],
    estado_cuenta: includeEstadoCuenta ? estadoCuentaRes?.data || null : null,
  };
};
