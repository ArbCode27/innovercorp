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
import { SaeApiError, saeRequest, searchSaeAbonados } from "./http";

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
  const [detailResult, saldoResult, servicesResult] = await Promise.all([
    settled(saeRequest(credentials, `/v1/abonados/${encodeURIComponent(abonadoId)}`)),
    settled(saeRequest(credentials, `/v1/abonados/${encodeURIComponent(abonadoId)}/saldo`)),
    settled(saeRequest(credentials, `/v1/abonados/${encodeURIComponent(abonadoId)}/servicios`)),
  ]);

  const detail = detailResult.ok ? readAbonado(detailResult.value && typeof detailResult.value === "object" && "data" in (detailResult.value as object)
    ? (detailResult.value as { data: unknown }).data
    : detailResult.value) : picked.contract;
  const source = detail.abonadoId ? detail : picked.contract;
  const debt = saldoResult.ok ? readSaldoActual(saldoResult.value) : null;
  const services = servicesResult.ok ? readSaeServices(servicesResult.value) : [];

  return {
    profile: {
      source: "sae",
      cedula: digits,
      phone: source.telefonoMovil || source.telefono || picked.contract.telefonoMovil || picked.contract.telefono,
      location: source.direccionServicio || picked.contract.direccionServicio,
      status: saeContractStatus(source.estado || picked.contract.estado),
      debt,
      hasDebt: (debt || 0) > 0,
      plan: buildSaePlanLabel(services),
    },
    message: null,
  };
};

export const loadSaeAbonadoBundle = async (
  credentials: SaeCredentials,
  abonadoId: string,
  includeEstadoCuenta: boolean,
) => {
  const encoded = encodeURIComponent(abonadoId);
  const requests = [
    settled(saeRequest(credentials, `/v1/abonados/${encoded}`)),
    settled(saeRequest(credentials, `/v1/abonados/${encoded}/saldo`)),
    settled(saeRequest(credentials, `/v1/abonados/${encoded}/servicios`)),
    includeEstadoCuenta
      ? settled(
          saeRequest(
            credentials,
            `/v1/abonados/${encoded}/estado-cuenta?limit=10`,
          ),
        )
      : Promise.resolve({ ok: true as const, value: null }),
  ] as const;

  const [detail, saldo, servicios, estadoCuenta] = await Promise.all(requests);
  if (!detail.ok && !saldo.ok) {
    throw new SaeApiError("No se encontró el abonado", 404);
  }

  const detailData =
    detail.ok && detail.value && typeof detail.value === "object" && "data" in (detail.value as object)
      ? (detail.value as { data: unknown }).data
      : detail.ok
        ? detail.value
        : null;
  const saldoData =
    saldo.ok && saldo.value && typeof saldo.value === "object" && "data" in (saldo.value as object)
      ? (saldo.value as { data: unknown }).data
      : saldo.ok
        ? saldo.value
        : null;
  const serviciosData = servicios.ok ? readSaeServices(servicios.value) : [];
  const estadoData = includeEstadoCuenta
    ? estadoCuenta.ok
      ? estadoCuenta.value && typeof estadoCuenta.value === "object" && "data" in (estadoCuenta.value as object)
        ? (estadoCuenta.value as { data: unknown }).data
        : estadoCuenta.value
      : null
    : null;

  return {
    abonado: detailData,
    saldo: saldoData,
    servicios: serviciosData,
    estado_cuenta: includeEstadoCuenta ? estadoData : null,
  };
};
