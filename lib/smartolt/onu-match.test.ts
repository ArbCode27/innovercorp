import { describe, expect, it } from "vitest";
import {
  decideOnuLink,
  normalizeOnuName,
  type CatalogOnu,
} from "./onu-match";

const onu = (patch: Partial<CatalogOnu> = {}): CatalogOnu => ({
  uniqueExternalId: "HWTC1",
  name: "Ana Pérez",
  nameKey: normalizeOnuName("Ana Pérez"),
  sn: "HWTC1",
  oltName: "OLT-A",
  administrativeStatus: "Enabled",
  ...patch,
});

describe("normalizeOnuName", () => {
  it("iguala mayúsculas, acentos y espacios", () => {
    expect(normalizeOnuName("  Ána   Pérez ")).toBe("ana perez");
  });
});

describe("decideOnuLink", () => {
  it("vincula la ONU cuando el nombre coincide", () => {
    const match = onu();
    const decision = decideOnuLink({
      clientName: "ANA PEREZ",
      siblingClientCount: 0,
      onus: [match],
      ownerByOnu: new Map(),
      clientId: 4,
    });
    expect(decision).toEqual({ status: "vinculado", onus: [match] });
  });

  it("vincula todas las ONU que comparten el nombre", () => {
    const first = onu({ uniqueExternalId: "A" });
    const second = onu({ uniqueExternalId: "B", sn: "B" });
    const decision = decideOnuLink({
      clientName: "Ana Pérez",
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

  it("marca no encontrado cuando la OLT no tiene ese nombre", () => {
    expect(
      decideOnuLink({
        clientName: "Ana Pérez",
        siblingClientCount: 0,
        onus: [],
        ownerByOnu: new Map(),
        clientId: 4,
      }),
    ).toEqual({ status: "no_encontrado" });
  });

  it("no vincula si otro cliente tiene el mismo nombre", () => {
    expect(
      decideOnuLink({
        clientName: "Ana Pérez",
        siblingClientCount: 1,
        onus: [onu()],
        ownerByOnu: new Map(),
        clientId: 4,
      }),
    ).toEqual({
      status: "conflicto",
      message: "Hay más de un cliente con este nombre",
    });
  });

  it("no vincula una ONU que ya pertenece a otro cliente", () => {
    expect(
      decideOnuLink({
        clientName: "Ana Pérez",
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

  it("deja pendiente un nombre de una sola letra", () => {
    expect(
      decideOnuLink({
        clientName: "A",
        siblingClientCount: 0,
        onus: [],
        ownerByOnu: new Map(),
        clientId: 4,
      }),
    ).toEqual({ status: "pendiente" });
  });
});
