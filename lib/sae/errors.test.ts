import { describe, expect, it } from "vitest";
import {
  explainSaePaymentError,
  isAlreadyRegisteredSaeError,
} from "./errors";

describe("explainSaePaymentError", () => {
  it("detecta una transacción ya registrada en sistema", () => {
    expect(isAlreadyRegisteredSaeError("Esta transacción esta registrada en sistema.")).toBe(
      true,
    );

    const explained = explainSaePaymentError(
      "Esta transacción esta registrada en sistema.",
      "conciliados",
    );
    expect(explained.code).toBe("already_registered");
    expect(explained.message).toMatch(/ya está registrada/i);
    expect(explained.message).toMatch(/cambio/i);
  });

  it("explica cuenta, contrato y referencia", () => {
    expect(explainSaePaymentError("id_cuba inválido", "conciliados").code).toBe("account");
    expect(explainSaePaymentError("No existe el contrato", "conciliados").code).toBe(
      "contract",
    );
    expect(explainSaePaymentError("Referencia duplicada", "reportes").code).toBe(
      "reference",
    );
  });

  it("conserva el mensaje original cuando no hay regla", () => {
    const explained = explainSaePaymentError("Rechazo genérico XYZ", "conciliados");
    expect(explained.code).toBe("rejected");
    expect(explained.message).toContain("Rechazo genérico XYZ");
  });
});
