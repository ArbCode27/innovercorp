import { describe, expect, it } from "vitest";
import {
  buildClientIdentityOrFilter,
  clientIdentityMatchesQuery,
  clientRecordMatchesQuery,
  looksLikeClientNameQuery,
  looksLikeSubscriberQuery,
  shouldAutoSelectClientHit,
} from "./crm-client-search";

const client = {
  name: "Ángel David Prin",
  cedula: "27015967",
  nro_contrato: "CU001625",
  sae_abonado_id: "A-88",
  phone: "584141112233",
};

describe("looksLikeSubscriberQuery", () => {
  it("reconoce el código visible y el número corto", () => {
    expect(looksLikeSubscriberQuery("CU001625")).toBe(true);
    expect(looksLikeSubscriberQuery("cu-001625")).toBe(true);
    expect(looksLikeSubscriberQuery("1625")).toBe(true);
  });

  it("distingue cédula y nombre", () => {
    expect(looksLikeSubscriberQuery("27015967")).toBe(false);
    expect(looksLikeSubscriberQuery("V-27.015.967")).toBe(false);
    expect(looksLikeSubscriberQuery("Angel Prin")).toBe(false);
  });
});

describe("looksLikeClientNameQuery", () => {
  it("acepta nombres y rechaza documentos o abonados", () => {
    expect(looksLikeClientNameQuery("Angel Prin")).toBe(true);
    expect(looksLikeClientNameQuery("CU001625")).toBe(false);
    expect(looksLikeClientNameQuery("27015967")).toBe(false);
  });
});

describe("clientIdentityMatchesQuery", () => {
  it("encuentra por nombre sin acentos", () => {
    expect(clientIdentityMatchesQuery(client, "angel prin")).toBe(true);
    expect(clientIdentityMatchesQuery(client, "Kleiver")).toBe(false);
  });

  it("encuentra por cédula con o sin formato", () => {
    expect(clientIdentityMatchesQuery(client, "27015967")).toBe(true);
    expect(clientIdentityMatchesQuery(client, "V-27.015.967")).toBe(true);
    expect(clientIdentityMatchesQuery(client, "11111111")).toBe(false);
  });

  it("encuentra por número de abonado con prefijo, ceros o dígitos", () => {
    expect(clientIdentityMatchesQuery(client, "CU001625")).toBe(true);
    expect(clientIdentityMatchesQuery(client, "cu-001625")).toBe(true);
    expect(clientIdentityMatchesQuery(client, "1625")).toBe(true);
    expect(clientIdentityMatchesQuery(client, "CU001626")).toBe(false);
  });
});

describe("clientRecordMatchesQuery", () => {
  it("sigue encontrando por teléfono", () => {
    expect(clientRecordMatchesQuery(client, "4141112233")).toBe(true);
  });

  it("deja pasar todo cuando la búsqueda está vacía", () => {
    expect(clientRecordMatchesQuery(client, "  ")).toBe(true);
  });
});

describe("buildClientIdentityOrFilter", () => {
  it("busca nombre, cédula y abonado en la misma consulta", () => {
    const filter = buildClientIdentityOrFilter("CU001625");
    expect(filter).toContain("name.ilike.%CU001625%");
    expect(filter).toContain("nro_contrato.ilike.%CU001625%");
    expect(filter).toContain("cedula.ilike.%001625%");
  });

  it("omite nro_contrato cuando la columna no existe", () => {
    const filter = buildClientIdentityOrFilter("1625", { includeNroContrato: false });
    expect(filter).toContain("sae_abonado_id.ilike.%1625%");
    expect(filter).not.toContain("nro_contrato");
  });
});

describe("shouldAutoSelectClientHit", () => {
  it("autoselecciona cédula o abonado, no un nombre", () => {
    expect(shouldAutoSelectClientHit("27015967")).toBe(true);
    expect(shouldAutoSelectClientHit("CU001625")).toBe(true);
    expect(shouldAutoSelectClientHit("Angel Prin")).toBe(false);
  });
});
