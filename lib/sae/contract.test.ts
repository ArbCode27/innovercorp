import { describe, expect, it } from "vitest";
import {
  buildSaePaymentBody,
  buildSaePlanLabel,
  directoryAccountStatus,
  extractSaeBankAccounts,
  formatSaeCambio,
  isFalseAlreadyRegisteredConciliado,
  isSaeImportFranchise,
  keepAbonadoForFranchise,
  matchSaeCuentas,
  parseSaeMoney,
  parseSaeSecret,
  paymentAmountForSae,
  pickSaeContract,
  pickSaePerson,
  readAbonado,
  readSaeCambioFromMetadata,
  readSaePaymentSnapshot,
  resolveSaeCollectionAccount,
  saePaymentContractId,
  saeContractStatus,
  shouldSkipSaeRegister,
  validateSaeSearchInput,
  type SaeAbonadoListItem,
} from "./contract";

const abonado = (patch: Partial<SaeAbonadoListItem>): SaeAbonadoListItem => ({
  abonadoId: "a-1",
  nroContrato: "100",
  nroCuentaPago: null,
  cedula: "12345678",
  estado: "Activo",
  estadoContrato: "Activo",
  nombreAbonado: "Ana Pérez",
  franquiciaNombre: null,
  direccionServicio: null,
  telefono: null,
  telefonoMovil: null,
  ...patch,
});

describe("readAbonado", () => {
  it("mapea estadoContrato y nroCuentaPago del API SAE", () => {
    expect(
      readAbonado({
        abonadoId: "9",
        nroContrato: "CU1",
        nroCuentaPago: "7788",
        cedula: "V-12.345.678",
        estadoContrato: "Activo",
        nombreAbonado: "Ana",
        franquiciaNombre: "CUA",
      }),
    ).toMatchObject({
      abonadoId: "9",
      nroContrato: "CU1",
      nroCuentaPago: "7788",
      cedula: "12345678",
      estado: "Activo",
      estadoContrato: "Activo",
      nombreAbonado: "Ana",
      franquiciaNombre: "CUA",
    });
  });

  it("lee el nombre de franquicia aunque llegue con otro campo", () => {
    expect(readAbonado({ nombreFranquicia: "CUA" }).franquiciaNombre).toBe("CUA");
    expect(readAbonado({ franquicia: "CUA" }).franquiciaNombre).toBe("CUA");
    expect(readAbonado({ franquicia: { nombre: "CUA" } }).franquiciaNombre).toBe("CUA");
  });
});

describe("pickSaeContract", () => {
  it("elige el abonado del contrato activo para el reporte", () => {
    expect(
      saePaymentContractId(
        abonado({ abonadoId: "2", nroContrato: "CU000737", estado: "Activo" }),
      ),
    ).toBe("2");
  });

  it("prefiere el contrato activo y usa el número de contrato", () => {
    const picked = pickSaeContract([
      abonado({ abonadoId: "1", nroContrato: "10", estado: "Inactivo" }),
      abonado({ abonadoId: "2", nroContrato: "20", estado: "Activo" }),
    ]);

    expect(picked.reason).toBe("ok");
    expect(picked.contractId).toBe("20");
  });

  it("no elige cuando hay más de un contrato activo", () => {
    const picked = pickSaeContract([
      abonado({ nroContrato: "10", estado: "Activo" }),
      abonado({ nroContrato: "11", estado: "Activado" }),
    ]);

    expect(picked).toMatchObject({ contract: null, reason: "multiple" });
  });

  it("usa el único contrato aunque no esté activo", () => {
    const picked = pickSaeContract([
      abonado({ nroContrato: null, abonadoId: "solo", estado: "Inactivo" }),
    ]);

    expect(picked.contractId).toBe("solo");
  });

  it("se queda con la cédula pedida", () => {
    const picked = pickSaeContract(
      [
        abonado({ nroContrato: "1", cedula: "1111", estado: "Activo" }),
        abonado({ nroContrato: "2", cedula: "2222", estado: "Activo" }),
      ],
      "V-22.22",
    );

    expect(picked.contractId).toBe("2");
  });

  it("devuelve none si la cédula no aparece", () => {
    const picked = pickSaeContract([abonado({ cedula: "1111" })], "9999");
    expect(picked.reason).toBe("none");
  });
});

describe("pickSaePerson", () => {
  it("trata varios contratos de la misma cédula CUA como una persona", () => {
    const person = pickSaePerson(
      [
        abonado({
          nroContrato: "10",
          cedula: "14743166",
          estado: "Suspendido",
          franquiciaNombre: "CUA",
          nombreAbonado: "Ana",
        }),
        abonado({
          nroContrato: "11",
          cedula: "14743166",
          estado: "Activo",
          franquiciaNombre: "CUA",
          nombreAbonado: "Ana",
        }),
      ],
      "14.743.166",
    );

    expect(person?.nroContrato).toBe("11");
  });

  it("ignora contratos que no son de CUA", () => {
    expect(
      pickSaePerson(
        [abonado({ cedula: "14743166", franquiciaNombre: "Norte", estado: "Activo" })],
        "14743166",
      ),
    ).toBeNull();
  });
});

describe("matchSaeCuentas", () => {
  const accounts = [
    { id: "1", banco: "Banco de Venezuela" },
    { id: "2", banco: "BDV" },
    { id: "3", banco: "Banesco" },
    { id: "4", banco: "Banco Nacional de Crédito" },
    { id: "5", banco: "Mi Banco Local" },
  ];

  it("agrupa Venezuela y BDV", () => {
    expect(matchSaeCuentas("BDV", accounts).map((row) => row.id)).toEqual(["1", "2"]);
  });

  it("reconoce BNC y no mezcla Banesco", () => {
    expect(matchSaeCuentas("BNC", accounts).map((row) => row.id)).toEqual(["4"]);
    expect(matchSaeCuentas("Bánesco", accounts).map((row) => row.id)).toEqual(["3"]);
  });

  it("solo iguala la clave completa cuando el banco no está en la lista", () => {
    expect(matchSaeCuentas("Mi Banco Local", accounts).map((row) => row.id)).toEqual(["5"]);
    expect(matchSaeCuentas("Mi Banco", accounts)).toEqual([]);
  });
});

describe("extractSaeBankAccounts", () => {
  it("lee data.info y descarta vacíos y duplicados", () => {
    const accounts = extractSaeBankAccounts({
      success: true,
      data: {
        info: [
          { id_cuba: "1", numero_cuenta: "0102", banco: "Venezuela" },
          { id_cuba: "1", numero_cuenta: "otro", banco: "Venezuela" },
          { id_cuba: "", numero_cuenta: "000", banco: "X" },
        ],
        cuentas: [{ id_cuba: "9", numero_cuenta: "no", banco: "no" }],
      },
    });

    expect(accounts).toEqual([
      { id_cuba: "1", numero_cuenta: "0102", banco: "Venezuela" },
    ]);
  });

  it("falla si success es false", () => {
    expect(() => extractSaeBankAccounts({ success: false, data: [] })).toThrow(
      "No se devolvieron las cuentas bancarias",
    );
  });
});

describe("pagos SAE", () => {
  it("acepta coma decimal y prioriza amount_bs", () => {
    expect(parseSaeMoney("1.234,50")).toBe(1234.5);
    expect(
      paymentAmountForSae({
        amount: 3,
        amount_raw: "4,00",
        receipt_metadata: { amount_bs: "10,25" },
      }),
    ).toBe(10.25);
  });

  it("el body de conciliados no incluye teléfono", () => {
    const body = buildSaePaymentBody({
      id_contrato: "1",
      id_cuba: "2",
      monto: 10,
      referencia: "99",
      fecha: "2026-11-30",
      observacion: null,
      cambio: "40",
    });

    expect(body).not.toHaveProperty("telefono");
    expect(body.cambio).toBe("40");
    expect(body.id_contrato).toBe("1");
    expect(body.id_cuba).toBe("2");
  });

  it("formatea la tasa de cambio para SAE", () => {
    expect(formatSaeCambio(897.6566)).toBe("897.6566");
    expect(formatSaeCambio("897,6566")).toBe("897.6566");
    expect(formatSaeCambio("40")).toBe("40");
    expect(formatSaeCambio(null)).toBeNull();
    expect(readSaeCambioFromMetadata({ bcv_rate: 871.37 })).toBe("871.37");
    expect(readSaeCambioFromMetadata({ cambio: "900.12" })).toBe("900.12");
  });

  it("detecta conciliados falsos por already_registered", () => {
    expect(
      isFalseAlreadyRegisteredConciliado({
        sae_conciliado_at: "2026-11-30T01:00:00Z",
        sae_conciliado_result: { note: "already_registered" },
      }),
    ).toBe(true);
    expect(
      isFalseAlreadyRegisteredConciliado({
        sae_conciliado_at: "2026-11-30T01:00:00Z",
        sae_conciliado_result: { resultado: "ok" },
      }),
    ).toBe(false);
  });

  it("la etapa conciliada gana y no muestra error", () => {
    const snapshot = readSaePaymentSnapshot({
      sae_stage: "error",
      sae_registro_at: "2026-11-30T00:00:00Z",
      sae_conciliado_at: "2026-11-30T01:00:00Z",
      sae_registro_error: "falló",
      sae_conciliado_error: "tampoco",
    });

    expect(snapshot.stage).toBe("conciliada");
    expect(snapshot.label).toBe("Conciliado");
    expect(snapshot.error).toBeNull();
  });

  it("un registrado sin conciliar muestra el error de conciliación si existe", () => {
    const snapshot = readSaePaymentSnapshot({
      sae_registro_at: "2026-11-30T00:00:00Z",
      sae_conciliado_error: "rechazado",
      sae_registro_error: "antes",
    });

    expect(snapshot.stage).toBe("registrada");
    expect(snapshot.error).toBe("rechazado");
  });

  it("omite re-preparar si ya está listo, en error o legado; force reaplica excepto legado", () => {
    expect(shouldSkipSaeRegister({ sae_stage: "pendiente_contrato" }, false)).toBe(false);
    expect(shouldSkipSaeRegister({ sae_stage: "pendiente_cuenta" }, false)).toBe(false);
    expect(
      shouldSkipSaeRegister(
        {
          sae_stage: "pendiente_conciliar",
          sae_id_cuba: "1",
          sae_id_contrato: "c1",
        },
        false,
      ),
    ).toBe(true);
    expect(shouldSkipSaeRegister({ sae_stage: "error" }, false)).toBe(true);
    expect(shouldSkipSaeRegister({ sae_stage: "error" }, true)).toBe(false);
    expect(shouldSkipSaeRegister({ sae_registro_at: "2026-11-30T00:00:00Z" }, true)).toBe(true);
  });

  it("elige la cuenta por los últimos dígitos, el banco único o el canal asignado", () => {
    const accounts = [
      { id_cuba: "1", banco: "Bancamiga", numero_cuenta: "0172012345671234" },
      { id_cuba: "2", banco: "Bancamiga", numero_cuenta: "0172012345675678" },
      { id_cuba: "3", banco: "Banplus", numero_cuenta: "0174011111119999" },
    ];

    expect(
      resolveSaeCollectionAccount({
        receiptBank: "Bancamiga",
        lastDigits: "5678",
        accounts,
        channelAccounts: {},
      }).account?.id_cuba,
    ).toBe("2");

    expect(
      resolveSaeCollectionAccount({
        receiptBank: "Banplus",
        lastDigits: "",
        accounts,
        channelAccounts: {},
      }).account?.id_cuba,
    ).toBe("3");

    expect(
      resolveSaeCollectionAccount({
        receiptBank: "Bancamiga",
        lastDigits: "",
        accounts,
        channelAccounts: {},
      }).reason,
    ).toBe("multiple");

    expect(
      resolveSaeCollectionAccount({
        receiptBank: "Zelle",
        lastDigits: "",
        accounts,
        channelAccounts: { Zelle: "1" },
      }).account?.id_cuba,
    ).toBe("1");

    expect(
      resolveSaeCollectionAccount({
        receiptBank: "Zelle",
        lastDigits: "",
        accounts,
        channelAccounts: {},
      }).reason,
    ).toBe("none");

    expect(
      resolveSaeCollectionAccount({
        receiptBank: "Bancamiga",
        lastDigits: "",
        accounts: [
          {
            id_cuba: "9",
            banco: "Banca Amiga",
            numero_cuenta: "0172000000001111",
            receptor_bank: "Bancamiga",
          },
        ],
        channelAccounts: {},
      }).account?.id_cuba,
    ).toBe("9");
  });
});

describe("padrón y perfil", () => {
  it("clasifica el estado del contrato sin tratar inactivo como activo", () => {
    expect(saeContractStatus("Inactivo")).toBe("Inactivo");
    expect(saeContractStatus("Cortado")).toBe("Suspendido");
    expect(saeContractStatus("Activo")).toBe("Activo");
    expect(directoryAccountStatus("Activo")).toBe("Al día");
    expect(directoryAccountStatus("Suspendido")).toBe("Suspendido");
    expect(directoryAccountStatus("Otro")).toBe("Prospecto");
  });

  it("en este CRM solo entra la franquicia CUA", () => {
    expect(isSaeImportFranchise("CUA")).toBe(true);
    expect(isSaeImportFranchise(" cua ")).toBe(true);
    expect(isSaeImportFranchise("")).toBe(false);
    expect(isSaeImportFranchise("Norte")).toBe(false);
  });

  it("conserva un contrato sin franquicia cuando se filtra", () => {
    expect(keepAbonadoForFranchise("", "Norte")).toBe(true);
    expect(keepAbonadoForFranchise("Nórté", "Norte")).toBe(true);
    expect(keepAbonadoForFranchise("Sur", "Norte")).toBe(false);
  });

  it("arma el plan con hasta dos servicios activos", () => {
    expect(
      buildSaePlanLabel([
        { nombre: "Internet", estadoServicio: "Activo" },
        { nombre: "TV", estadoServicio: "Activo" },
        { nombre: "Extra", estadoServicio: "Activo" },
        { nombre: "Viejo", estadoServicio: "Inactivo" },
      ]),
    ).toBe("Internet · TV");
  });

  it("exige un criterio mínimo de búsqueda", () => {
    expect(validateSaeSearchInput({ cedula: "12" }).ok).toBe(false);
    expect(validateSaeSearchInput({ nombre: "an" }).ok).toBe(false);
    expect(validateSaeSearchInput({ nroContrato: "9" }).ok).toBe(true);
    expect(validateSaeSearchInput({ cedula: "V-1234" }).cedula).toBe("1234");
  });

  it("trata un secreto legado como apiToken", () => {
    expect(parseSaeSecret("token-suelto")).toEqual({
      apiToken: "token-suelto",
      apiConnect: "",
    });
    expect(parseSaeSecret('{"apiToken":"abc","apiConnect":"9"}')).toEqual({
      apiToken: "abc",
      apiConnect: "9",
    });
  });

  it("lee el abonado con los nombres del contrato", () => {
    expect(readAbonado({ nombreAbonado: "Ana", nroContrato: 15 }).nroContrato).toBe("15");
    expect(readAbonado({ nroAbonado: "CU001625" }).nroContrato).toBe("CU001625");
  });
});
