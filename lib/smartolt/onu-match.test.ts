import { describe, expect, it } from "vitest";
import {
  clientSubscriberCode,
  decideOnuLink,
  normalizeOnuName,
  onuMatchesSubscriber,
  type CatalogOnu,
} from "./onu-match";

const onu = (patch: Partial<CatalogOnu> = {}): CatalogOnu => ({
  uniqueExternalId: "HWTC1",
  name: "CU001625",
  nameKey: normalizeOnuName("CU001625"),
  sn: "HWTC1",
  oltName: "OLT-A",
  administrativeStatus: "Enabled",
  ...patch,
});

describe("número de abonado en la ONU", () => {
  it("toma el código visible y no el nombre de la persona", () => {
    expect(clientSubscriberCode({ nroContrato: "CU001625", saeAbonadoId: "interno" })).toBe(
      "CU001625",
    );
    expect(clientSubscriberCode({ nroContrato: null, saeAbonadoId: "CU001625" })).toBe("CU001625");
    expect(clientSubscriberCode({ nroContrato: null, saeAbonadoId: "99" })).toBeNull();
  });

  it("encuentra la ONU aunque el nombre traiga el cliente al lado", () => {
    expect(onuMatchesSubscriber(normalizeOnuName("CU001625 Ana Pérez"), "cu001625")).toBe(true);
    expect(onuMatchesSubscriber(normalizeOnuName("Ana Pérez"), "cu001625")).toBe(false);
  });
});

describe("decideOnuLink", () => {
  it("vincula la ONU cuando el número de abonado coincide", () => {
    const match = onu();
    const decision = decideOnuLink({
      subscriberNumber: "cu-001625",
      siblingClientCount: 0,
      onus: [match],
      ownerByOnu: new Map(),
      clientId: 4,
    });
    expect(decision).toEqual({ status: "vinculado", onus: [match] });
  });

  it("vincula todas las ONU que comparten el número", () => {
    const first = onu({ uniqueExternalId: "A" });
    const second = onu({ uniqueExternalId: "B", sn: "B" });
    const decision = decideOnuLink({
      subscriberNumber: "CU001625",
      siblingClientCount: 0,
      onus: [first, second],
      ownerByOnu: new Map(),
      clientId: 4,
    });
    expect(decision).toMatchObject({
      status: "vinculado",
      onus: [first, second],
    });
  });

  it("marca no encontrado cuando la OLT no tiene ese número", () => {
    expect(
      decideOnuLink({
        subscriberNumber: "CU001625",
        siblingClientCount: 0,
        onus: [onu({ name: "Ana Pérez", nameKey: normalizeOnuName("Ana Pérez") })],
        ownerByOnu: new Map(),
        clientId: 4,
      }),
    ).toEqual({
      status: "no_encontrado",
      message: "No hay una ONU con el número CU001625",
    });
  });

  it("no vincula si otro cliente tiene el mismo número", () => {
    expect(
      decideOnuLink({
        subscriberNumber: "CU001625",
        siblingClientCount: 1,
        onus: [onu()],
        ownerByOnu: new Map(),
        clientId: 4,
      }),
    ).toEqual({
      status: "conflicto",
      message: "Hay más de un cliente con el número CU001625",
    });
  });

  it("no vincula una ONU que ya pertenece a otro cliente", () => {
    expect(
      decideOnuLink({
        subscriberNumber: "CU001625",
        siblingClientCount: 0,
        onus: [onu()],
        ownerByOnu: new Map([["HWTC1", 9]]),
        clientId: 4,
      }),
    ).toEqual({
      status: "conflicto",
      message: "La ONU ya está vinculada a otro cliente",
    });
  });

  it("explica cuando el cliente no tiene número de abonado", () => {
    expect(
      decideOnuLink({
        subscriberNumber: "Ana Pérez",
        siblingClientCount: 0,
        onus: [],
        ownerByOnu: new Map(),
        clientId: 4,
      }),
    ).toEqual({ status: "no_encontrado", message: "Sin número de abonado" });
  });
});
