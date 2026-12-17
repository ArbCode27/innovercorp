import { describe, expect, it } from "vitest";
import {
  coverageFromPayment,
  evaluateMonthlyCoverage,
  promiseFailureNotice,
  shouldStartPaymentPromise,
} from "./coverage";
import { chunkExternalIds, normalizeOnuResults, taskStatusFromItems } from "./parse";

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
  it("solo arranca cuando la conciliación de este llamado es nueva", () => {
    expect(shouldStartPaymentPromise({ ok: true, newlyConciliado: true })).toBe(true);
    expect(shouldStartPaymentPromise({ ok: true, newlyConciliado: false })).toBe(false);
    expect(shouldStartPaymentPromise({ ok: true })).toBe(false);
    expect(shouldStartPaymentPromise({ ok: false, newlyConciliado: true })).toBe(false);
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

  it("un fallo de SmartOLT no se presenta como conciliación deshecha", () => {
    const notice = promiseFailureNotice("timeout de la OLT");
    expect(notice.outcome).toBe("failed");
    expect(notice.reason).toBe("timeout de la OLT");
    expect(notice.promiseId).toBeNull();
  });
});
