import { describe, expect, it } from "vitest";
import { phonesMatch } from "../phone-match";
import type { SaeAbonadoListItem } from "./contract";
import {
  buildDirectoryClientPatch,
  decideSaeDirectoryLink,
  phonePassCursor,
  prepareDirectoryAbonado,
  readPhonePassCursor,
  usableSaePhone,
  type DirectoryLinkClient,
} from "./directory-link";

const abonado = (patch: Partial<SaeAbonadoListItem> = {}): SaeAbonadoListItem => ({
  abonadoId: "a-1",
  nroContrato: "100",
  nroCuentaPago: null,
  cedula: "12345678",
  estado: "Activo",
  estadoContrato: "Activo",
  nombreAbonado: "Ana Pérez",
  franquiciaNombre: "CUA",
  direccionServicio: "Calle 1",
  telefono: null,
  telefonoMovil: null,
  ...patch,
});

const client = (patch: Partial<DirectoryLinkClient> = {}): DirectoryLinkClient => ({
  id: 1,
  name: "Ana",
  phone: null,
  whatsapp_id: null,
  zone: null,
  plan: null,
  account: null,
  cedula: null,
  sae_abonado_id: null,
  franquicia: null,
  organization_id: "org-1",
  ...patch,
});

describe("usableSaePhone", () => {
  it("prefiere el móvil y conserva los dígitos completos", () => {
    expect(
      usableSaePhone(
        abonado({
          telefono: "0212-555-0101",
          telefonoMovil: "+58 414-123-4567",
        }),
      ),
    ).toBe("584141234567");
  });

  it("ignora un móvil corto y usa el fijo", () => {
    expect(usableSaePhone(abonado({ telefono: "02125550101", telefonoMovil: "123" }))).toBe(
      "02125550101",
    );
  });
});

describe("decideSaeDirectoryLink", () => {
  it("vincula por los últimos 10 dígitos y no pisa el teléfono de WhatsApp", () => {
    const whatsapp = client({
      id: 7,
      phone: "04141234567",
      whatsapp_id: "584141234567",
      name: "Ana WA",
    });
    const decision = decideSaeDirectoryLink({
      item: abonado({ telefonoMovil: "00584141234567" }),
      bySae: [],
      byCedula: [],
      byPhone: [whatsapp],
      finalizePhone: true,
    });

    expect(phonesMatch("04141234567", usableSaePhone(abonado({ telefonoMovil: "00584141234567" })))).toBe(
      true,
    );
    expect(decision).toMatchObject({
      action: "update",
      clientId: 7,
      linkedByPhone: true,
      cedulaOnly: false,
      releaseShellId: null,
    });

    if (decision.action !== "update") return;
    const patch = buildDirectoryClientPatch(
      whatsapp,
      abonado({ telefonoMovil: "00584141234567" }),
      "org-1",
      "00584141234567",
    );
    expect(patch.cedula).toBe("12345678");
    expect(patch.sae_abonado_id).toBe("a-1");
    expect(patch.phone).toBeUndefined();
    expect(patch.name).toBeUndefined();
  });

  it("no mezcla la cédula con otro teléfono y deja el contrato en la ficha de la cédula", () => {
    const decision = decideSaeDirectoryLink({
      item: abonado({ telefonoMovil: "04141234567" }),
      bySae: [],
      byCedula: [client({ id: 1, cedula: "12345678", phone: "04149999999" })],
      byPhone: [client({ id: 2, phone: "04141234567", cedula: "99999999" })],
      finalizePhone: true,
    });

    expect(decision).toMatchObject({
      action: "update",
      clientId: 1,
      releaseShellId: null,
      linkedByPhone: false,
    });
  });

  it("crea otra ficha cuando la cédula ya pertenece a otro abonado SAE", () => {
    const decision = decideSaeDirectoryLink({
      item: abonado({ abonadoId: "a-2" }),
      bySae: [],
      byCedula: [client({ id: 1, cedula: "12345678", sae_abonado_id: "a-1" })],
      byPhone: [],
      finalizePhone: false,
    });

    expect(decision).toEqual({
      action: "create",
      phone: null,
      linkedByPhone: false,
      cedulaOnly: false,
    });
  });

  it("crea la ficha cuando el teléfono coincide con varios clientes", () => {
    const decision = decideSaeDirectoryLink({
      item: abonado({ telefonoMovil: "04141234567" }),
      bySae: [],
      byCedula: [],
      byPhone: [
        client({ id: 1, phone: "04141234567" }),
        client({ id: 2, phone: "584141234567" }),
      ],
      finalizePhone: false,
    });

    expect(decision).toEqual({
      action: "create",
      phone: "04141234567",
      linkedByPhone: false,
      cedulaOnly: false,
    });
  });

  it("no reemplaza una cédula que ya tiene otro valor", () => {
    const decision = decideSaeDirectoryLink({
      item: abonado({ cedula: "12345678" }),
      bySae: [client({ id: 4, sae_abonado_id: "a-1", cedula: "87654321" })],
      byCedula: [],
      byPhone: [],
      finalizePhone: true,
    });

    expect(decision).toEqual({
      action: "conflict",
      message: "El cliente ya tiene otra cédula",
    });
  });

  it("crea la ficha solo con cédula cuando SAE no trae teléfono", () => {
    const pending = decideSaeDirectoryLink({
      item: abonado(),
      bySae: [],
      byCedula: [],
      byPhone: [],
      finalizePhone: false,
    });
    const final = decideSaeDirectoryLink({
      item: abonado(),
      bySae: [],
      byCedula: [],
      byPhone: [],
      finalizePhone: true,
    });

    expect(pending).toEqual({
      action: "create",
      phone: null,
      linkedByPhone: false,
      cedulaOnly: false,
    });
    expect(final).toEqual({
      action: "create",
      phone: null,
      linkedByPhone: false,
      cedulaOnly: true,
    });
  });

  it("mueve la ficha vacía al cliente de WhatsApp cuando el detalle trae el teléfono", () => {
    const decision = decideSaeDirectoryLink({
      item: abonado({ telefonoMovil: "04141234567" }),
      bySae: [client({ id: 3, sae_abonado_id: "a-1", cedula: "12345678" })],
      byCedula: [client({ id: 3, sae_abonado_id: "a-1", cedula: "12345678" })],
      byPhone: [client({ id: 9, phone: "584141234567", whatsapp_id: "584141234567" })],
      finalizePhone: true,
    });

    expect(decision).toMatchObject({
      action: "update",
      clientId: 9,
      releaseShellId: 3,
      linkedByPhone: true,
    });
  });
});

describe("prepareDirectoryAbonado", () => {
  it("no importa un abonado sin franquicia", () => {
    expect(prepareDirectoryAbonado(abonado({ franquiciaNombre: null }), "CUA")).toBeNull();
    expect(prepareDirectoryAbonado(abonado({ franquiciaNombre: "  " }), "CUA")).toBeNull();
  });

  it("deja fuera una franquicia distinta de CUA", () => {
    expect(prepareDirectoryAbonado(abonado({ franquiciaNombre: "OTRA" }), "CUA")).toBeNull();
  });

  it("conserva el nombre cuando ya es CUA", () => {
    expect(prepareDirectoryAbonado(abonado({ franquiciaNombre: "cua" }), "CUA")?.franquiciaNombre).toBe(
      "cua",
    );
  });
});

describe("phone pass cursor", () => {
  it("distingue la pasada de teléfonos del cursor del listado", () => {
    expect(readPhonePassCursor("page-2")).toBeNull();
    expect(readPhonePassCursor(phonePassCursor(0))).toBe(0);
    expect(readPhonePassCursor(phonePassCursor(42))).toBe(42);
  });
});
