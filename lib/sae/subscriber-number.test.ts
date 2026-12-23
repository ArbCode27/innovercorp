import { describe, expect, it } from "vitest";
import {
  formatSubscriberLog,
  looksLikeCedulaQuery,
  looksLikeClientNameQuery,
  looksLikeSubscriberQuery,
  subscriberNumbersMatch,
  subscriberQueryAttempts,
} from "./subscriber-number";

describe("número de abonado", () => {
  it("busca CU001625 por el código y por sus dígitos", () => {
    expect(subscriberQueryAttempts("CU001625")).toEqual(["CU001625", "001625", "1625"]);
    expect(subscriberQueryAttempts("cu-001625")).toEqual(["CU001625", "001625", "1625"]);
  });

  it("reconoce una cédula y la distingue del número de abonado", () => {
    expect(looksLikeCedulaQuery("30789092")).toBe(true);
    expect(looksLikeCedulaQuery("V-30789092")).toBe(true);
    expect(looksLikeCedulaQuery("CU001565")).toBe(false);
    expect(looksLikeCedulaQuery("1625")).toBe(false);
  });

  it("clasifica abonado y nombre para la búsqueda SAE", () => {
    expect(looksLikeSubscriberQuery("CU001625")).toBe(true);
    expect(looksLikeSubscriberQuery("1625")).toBe(true);
    expect(looksLikeClientNameQuery("Ana Pérez")).toBe(true);
    expect(looksLikeClientNameQuery("CU001625")).toBe(false);
  });

  it("considera igual el código visible y el número sin ceros", () => {
    expect(subscriberNumbersMatch("CU001625", "cu001625")).toBe(true);
    expect(subscriberNumbersMatch("001625", "CU001625")).toBe(true);
    expect(subscriberNumbersMatch("CU001626", "CU001625")).toBe(false);
  });

  it("arma el log de registro o de error", () => {
    expect(
      formatSubscriberLog({
        subscriber: "CU001625",
        name: "Ana Pérez",
        status: "registered",
      }),
    ).toBe("CU001625 · Ana Pérez · registrado");
    expect(
      formatSubscriberLog({
        subscriber: "CU001625",
        name: "Ana Pérez",
        status: "error",
        detail: "La cédula ya pertenece a otro cliente",
      }),
    ).toBe("CU001625 · Ana Pérez · error · La cédula ya pertenece a otro cliente");
  });
});
