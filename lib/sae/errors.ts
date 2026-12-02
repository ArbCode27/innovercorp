export type SaePaymentMode = "reportes" | "conciliados";

export type SaePaymentErrorCode =
  | "already_registered"
  | "account"
  | "contract"
  | "reference"
  | "amount"
  | "date"
  | "credentials"
  | "network"
  | "rejected"
  | "unknown";

export type SaePaymentErrorExplanation = {
  code: SaePaymentErrorCode;
  message: string;
  raw: string;
};

const fold = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

export const isAlreadyRegisteredSaeError = (raw: string) => {
  const text = fold(raw);
  return (
    text.includes("registrada en sistema") ||
    text.includes("registrado en sistema") ||
    text.includes("ya esta registrada") ||
    text.includes("ya esta registrado") ||
    text.includes("transaccion esta registrada") ||
    text.includes("transaccion ya existe")
  );
};

export const explainSaePaymentError = (
  rawInput: string | null | undefined,
  modo: SaePaymentMode,
): SaePaymentErrorExplanation => {
  const raw = String(rawInput || "").trim();
  const text = fold(raw);

  if (!raw) {
    return {
      code: "unknown",
      message:
        modo === "conciliados"
          ? "No se pudo conciliar en SAE. La facturación no indicó el motivo."
          : "No se pudo registrar en SAE. La facturación no indicó el motivo.",
      raw: "",
    };
  }

  if (isAlreadyRegisteredSaeError(raw)) {
    return {
      code: "already_registered",
      message:
        modo === "conciliados"
          ? "SAE indica que la transacción ya está registrada. Revisa monto, fecha, cuenta o tasa de cambio (cambio) e intenta conciliar de nuevo."
          : "Esta transacción ya está registrada en SAE.",
      raw,
    };
  }

  if (
    text.includes("id_cuba") ||
    text.includes("cuenta") ||
    text.includes("cuba")
  ) {
    return {
      code: "account",
      message: `La cuenta SAE no coincide con el reporte. SAE: «${raw}».`,
      raw,
    };
  }

  if (
    text.includes("contrato") ||
    text.includes("abonado") ||
    text.includes("id_contrato")
  ) {
    return {
      code: "contract",
      message: `No hay un contrato SAE válido para este pago. SAE: «${raw}».`,
      raw,
    };
  }

  if (text.includes("referencia") || text.includes("ref ")) {
    return {
      code: "reference",
      message: `SAE no reconoció la referencia. SAE: «${raw}».`,
      raw,
    };
  }

  if (text.includes("monto") || text.includes("importe")) {
    return {
      code: "amount",
      message: `El monto no coincide con SAE. SAE: «${raw}».`,
      raw,
    };
  }

  if (text.includes("fecha")) {
    return {
      code: "date",
      message: `La fecha no coincide con SAE. SAE: «${raw}».`,
      raw,
    };
  }

  if (
    text.includes("credencial") ||
    text.includes("token") ||
    text.includes("api-connect") ||
    text.includes("no autorizado") ||
    text.includes("unauthorized")
  ) {
    return {
      code: "credentials",
      message: `SAE rechazó las credenciales. SAE: «${raw}».`,
      raw,
    };
  }

  if (
    text.includes("network") ||
    text.includes("fetch") ||
    text.includes("timeout") ||
    text.includes("econn") ||
    text.includes("error de red")
  ) {
    return {
      code: "network",
      message: `No hubo respuesta de SAE. Detalle: «${raw}».`,
      raw,
    };
  }

  return {
    code: "rejected",
    message:
      modo === "conciliados"
        ? `No se pudo conciliar en SAE: «${raw}».`
        : `No se pudo registrar en SAE: «${raw}».`,
    raw,
  };
};
