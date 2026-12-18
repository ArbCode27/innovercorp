import { describe, expect, it } from "vitest";
import {
  coverageFromPayment,
  evaluateMonthlyCoverage,
  promiseFailureNotice,
  shouldStartPaymentPromise,
} from "./coverage";
import {
  adminStatusMatchesAction,
  chunkExternalIds,
  normalizeOnuResults,
  readOnuAdministrativeStatus,
  statusFromSmartOltMessage,
  taskStatusFromItems,
} from "./parse";

describe("evaluateMonthlyCoverage", () => {
  it("cubre la mensualidad en dólares", () => {
    const result = evaluateMonthlyCoverage({
      paidAmount: 25,
      amountUsd: 25,
      amountBs: null,
      cambio: null,
      monthlyAmount: 25,
    });
    expect(result.covers).toBe(true);
    expect(result.reason).toBe("ok");
    expect(result.comparedAmount).toBe(25);
  });

  it("convierte bolívares con la tasa antes de comparar", () => {
    const result = evaluateMonthlyCoverage({
      paidAmount: 3600,
      amountUsd: null,
      amountBs: 3600,
      cambio: 144,
      monthlyAmount: 25,
    });
    expect(result.covers).toBe(true);
    expect(result.comparedAmount).toBe(25);
  });

  it("no compara bolívares crudos contra la mensualidad en dólares", () => {
    const result = coverageFromPayment(
      {
        amount: 3600,
        receipt_metadata: { amount_bs: 3600 },
      },
      25,
    );
    expect(result.covers).toBe(false);
    expect(result.reason).toBe("sin_tasa");
  });

  it("rechaza un pago menor a la mensualidad", () => {
    const result = evaluateMonthlyCoverage({
      paidAmount: 10,
      amountUsd: 10,
      amountBs: null,
      cambio: null,
      monthlyAmount: 25,
    });
    expect(result.covers).toBe(false);
    expect(result.reason).toBe("pago_menor_a_mensualidad");
  });

  it("no otorga la promesa si SAE no informó la mensualidad", () => {
    const result = evaluateMonthlyCoverage({
      paidAmount: 25,
      amountUsd: 25,
      amountBs: null,
      cambio: null,
      monthlyAmount: null,
    });
    expect(result.covers).toBe(false);
    expect(result.reason).toBe("sin_mensualidad");
  });
});

describe("shouldStartPaymentPromise", () => {
  it("arranca al registrar el pago en la tabla, no al conciliar", () => {
    expect(
      shouldStartPaymentPromise({ status: "EN_PROCESO", client_id: 12, amount: 30 }),
    ).toBe(true);
    expect(
      shouldStartPaymentPromise({ status: "APROBADO", client_id: 12, amount: 30 }),
    ).toBe(true);
    expect(
      shouldStartPaymentPromise({ status: "RECIBIDO", client_id: 12, amount: 30 }),
    ).toBe(false);
    expect(
      shouldStartPaymentPromise({ status: "EN_PROCESO", client_id: null, amount: 30 }),
    ).toBe(false);
    expect(
      shouldStartPaymentPromise({ status: "EN_PROCESO", client_id: 12, amount: null }),
    ).toBe(false);
    expect(
      shouldStartPaymentPromise({ status: "RECHAZADO", client_id: 12, amount: 30 }),
    ).toBe(false);
  });
});

describe("promesa y SmartOLT", () => {
  it("parte los lotes en grupos de 2000 sin duplicar", () => {
    const ids = Array.from({ length: 2001 }, (_, index) => `onu-${index}`);
    ids.push("onu-0");
    const chunks = chunkExternalIds(ids, 2000);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toHaveLength(2000);
    expect(chunks[1]).toEqual(["onu-2000"]);
  });

  it("lee el estado por ONU y no marca succeeded solo porque la petición fue aceptada", () => {
    const results = normalizeOnuResults(
      {
        status: true,
        response: {
          ONU1: { status: "queued", action: "enable" },
          ONU2: { status: "failed", error_message: "OLT unreachable" },
        },
      },
      ["ONU1", "ONU2"],
    );
    expect(results.map((row) => row.status)).toEqual(["queued", "failed"]);
    expect(taskStatusFromItems(results.map((row) => row.status))).toBe("running");
  });

  it("lee el texto por ONU que devuelve bulk_enable", () => {
    const results = normalizeOnuResults(
      {
        status: true,
        response_code: "success",
        response: {
          VSOL00F0D75F: "ONU VSOL00F0D75F enabled",
          ONU2: "The action was queued and is being processed.",
          NOSUCHONU: "ONU not found",
        },
      },
      ["VSOL00F0D75F", "ONU2", "NOSUCHONU"],
    );
    expect(results.map((row) => row.status)).toEqual(["succeeded", "queued", "failed"]);
  });

  it("no trata no_task como fallo mientras se confirma el estado de la ONU", () => {
    expect(taskStatusFromItems(["no_task"])).toBe("running");
    expect(statusFromSmartOltMessage("ONU VSOL00F0D75F enabled")).toBe("succeeded");
    expect(adminStatusMatchesAction("enable", "Enabled")).toBe(true);
    expect(
      readOnuAdministrativeStatus({
        status: true,
        onu_details: { administrative_status: "Enabled" },
      }),
    ).toBe("Enabled");
  });

  it("un fallo de SmartOLT no se presenta como conciliación deshecha", () => {
    const notice = promiseFailureNotice("timeout de la OLT");
    expect(notice.outcome).toBe("failed");
    expect(notice.reason).toBe("timeout de la OLT");
    expect(notice.promiseId).toBeNull();
  });
});
