import { describe, expect, it } from "vitest";
import {
  creditsForStatementRange,
  matchStatementCredits,
  parseBankStatement,
  parseStatementMoney,
  statementDayBlockReason,
  type StatementCandidate,
} from "./bank-statement";

const BANCAMIGA_DOCUMENT = `Institución: Bancamiga Banco Universal
Número de Cuenta: 01720151431515186334
Período del Reporte: 30/11/2026 al 30/11/2026
Saldo Inicial: 116.527,98
Total Créditos (Ingresos): 160,00 (2 operaciones)
Total Débitos (Egresos y Comisiones): 10,00 (1 operaciones)
Saldo Final: 116.677,98

Fecha\tReferencia\tDescripción\tDébito\tCrédito
30/11/2026\t008332318470\tPago móvil\t\t150,00
30/11/2026\t123456\tTransferencia\t\t10,00
30/11/2026\t999999\tComisión\t10,00\t
`;

const payment = (
  patch: Partial<StatementCandidate> & Pick<StatementCandidate, "id" | "transactionCode">,
): StatementCandidate => ({
  clientName: "Ana",
  amountBs: 150,
  bank: "Bancamiga",
  status: "EN_PROCESO",
  registered: true,
  conciliado: false,
  ...patch,
});

describe("parseStatementMoney", () => {
  it("lee el formato venezolano y el decimal con punto", () => {
    expect(parseStatementMoney("623.297,13")).toBe(623297.13);
    expect(parseStatementMoney("116.527,98")).toBe(116527.98);
    expect(parseStatementMoney("150,00")).toBe(150);
    expect(parseStatementMoney("150.5")).toBe(150.5);
  });
});

describe("parseBankStatement", () => {
  it("lee el reporte de Bancamiga y deja fuera los débitos", () => {
    const statement = parseBankStatement(BANCAMIGA_DOCUMENT, "Bancamiga");

    expect(statement.header).toMatchObject({
      institution: "Bancamiga Banco Universal",
      accountNumber: "01720151431515186334",
      periodFrom: "2026-11-30",
      periodTo: "2026-11-30",
      openingBalance: 116527.98,
      creditTotal: 160,
      creditCount: 2,
      debitTotal: 10,
      debitCount: 1,
      closingBalance: 116677.98,
    });
    expect(statement.credits.map((movement) => movement.reference)).toEqual([
      "008332318470",
      "123456",
    ]);
    expect(statement.creditCountMatches).toBe(true);
    expect(statement.creditTotalMatches).toBe(true);
    expect(statement.balanceMatches).toBe(true);
  });

  it("lee Banplus cuando el archivo solo trae la tabla de movimientos", () => {
    const document = `Fecha\tReferencia\tDescripción\tDébito\tCrédito\tSaldo
\t\tSaldo Total\t\t\t691.573,16
12/02/2026\t'008238772657\tPago Plus Recibido Otros Banco\t\t27.963,00\t691.573,16
12/02/2026\t'008235131963\tPago Plus Recibido Otros Banco\t\t20.000,00\t663.610,16
\t\tSaldo Inicial\t\t\t643.610,16
`;
    const statement = parseBankStatement(document, "Banplus", {
      paymentFrom: "2026-12-01",
      paymentTo: "2026-12-02",
    });

    expect(statement.tableOnly).toBe(true);
    expect(statement.header).toMatchObject({
      institution: "Banplus",
      accountNumber: "",
      periodFrom: "2026-12-01",
      periodTo: "2026-12-02",
      creditCount: 2,
      creditTotal: 47963,
      openingBalance: 643610.16,
      closingBalance: 691573.16,
    });
    expect(statement.credits.map((movement) => movement.reference)).toEqual([
      "008238772657",
      "008235131963",
    ]);
  });

  it("lee Banplus con saldo, apóstrofo en la referencia y filas resumen", () => {
    const document = `Institución: Banplus Banco Comercial
Número de Cuenta: 0174011111119999
Período del Reporte: 30/11/2026 al 30/11/2026
Saldo Inicial: 100,00
Total Créditos (Ingresos): 1.500,50 (1 operaciones)
Total Débitos (Egresos y Comisiones): 10,00 (1 operaciones)
Saldo Final: 1.590,50

Fecha\tReferencia\tDescripción\tDébito\tCrédito\tSaldo
\t\tSaldo Inicial\t\t\t100,00
30/11/2026\t'000123456789\tPago móvil\t\t1.500,50\t1.600,50
30/11/2026\t'000999999\tComisión\t10,00\t\t1.590,50
\t\tSaldo Total\t\t\t1.590,50
`;
    const statement = parseBankStatement(document, "Banplus");

    expect(statement.credits).toEqual([
      {
        date: "2026-11-30",
        reference: "000123456789",
        description: "Pago móvil",
        debit: 0,
        credit: 1500.5,
      },
    ]);
    expect(statement.movements).toHaveLength(2);
    expect(statement.creditCountMatches).toBe(true);
    expect(statement.creditTotalMatches).toBe(true);
    expect(statement.balanceMatches).toBe(true);
  });

  it("no parte el monto cuando el archivo separa columnas con coma", () => {
    const document = `Institución: Banplus
Número de Cuenta: 0174011111119999
Período del Reporte: 30/11/2026 al 30/11/2026
Saldo Inicial: 100,00
Total Créditos (Ingresos): 1.500,50 (1 operaciones)
Total Débitos (Egresos y Comisiones): 10,00 (1 operaciones)
Saldo Final: 1.590,50
Fecha,Referencia,Descripción,Débito,Crédito,Saldo
30/11/2026,'000123456789,Pago móvil,,1.500,50,1.600,50
30/11/2026,'000999999,Comisión,10,00,,1.590,50
`;
    const statement = parseBankStatement(document, "Banplus");

    expect(statement.credits[0]).toMatchObject({
      reference: "000123456789",
      credit: 1500.5,
    });
    expect(statement.creditTotalMatches).toBe(true);
  });

  it("acepta el mismo formato cuando la institución es Banplus", () => {
    const statement = parseBankStatement(
      BANCAMIGA_DOCUMENT.replaceAll("Bancamiga", "Banplus"),
      "Banplus",
    );

    expect(statement.bank).toBe("Banplus");
    expect(statement.header.institution).toContain("Banplus");
    expect(statement.credits).toHaveLength(2);
  });

  it("rechaza el archivo si la institución no es el banco elegido", () => {
    expect(() => parseBankStatement(BANCAMIGA_DOCUMENT, "Banplus")).toThrow(
      /Banplus/,
    );
  });

  it("toma el saldo final aunque el encabezado traiga la variación", () => {
    const statement = parseBankStatement(
      BANCAMIGA_DOCUMENT.replace(
        "Saldo Final: 116.677,98",
        "Saldo Final: 116.677,98 (Variación neta positiva de +149,00)",
      ),
      "Bancamiga",
    );

    expect(statement.header.closingBalance).toBe(116677.98);
    expect(statement.balanceMatches).toBe(true);
  });

  it("marca el descuadre cuando faltan créditos", () => {
    const statement = parseBankStatement(
      BANCAMIGA_DOCUMENT.replace("(2 operaciones)", "(3 operaciones)"),
      "Bancamiga",
    );

    expect(statement.creditCountMatches).toBe(false);
  });
});

describe("día del estado de cuenta", () => {
  const header = { periodFrom: "2026-11-30", periodTo: "2026-11-30" };

  it("acepta el archivo cuando el rango elegido es el del reporte", () => {
    expect(statementDayBlockReason(header, "2026-11-30", "2026-11-30")).toBeNull();
    expect(
      statementDayBlockReason(
        { periodFrom: "2026-12-01", periodTo: "2026-12-02" },
        "2026-12-01",
        "2026-12-02",
        { tableOnly: true },
      ),
    ).toBeNull();
  });

  it("rechaza un archivo de otro rango", () => {
    expect(statementDayBlockReason(header, "2026-12-01", "2026-12-01")).toMatch(
      /30\/11\/2026/,
    );
    expect(
      statementDayBlockReason(
        { periodFrom: "2026-11-30", periodTo: "2026-12-01" },
        "2026-11-30",
        "2026-11-30",
      ),
    ).toMatch(/30\/11\/2026 al 01\/12\/2026/);
  });

  it("deja fuera un crédito fuera del rango", () => {
    const credits = creditsForStatementRange(
      [
        {
          date: "2026-11-30",
          reference: "123456",
          description: "Hoy",
          debit: 0,
          credit: 10,
        },
        {
          date: "2026-12-01",
          reference: "654321",
          description: "Otro día",
          debit: 0,
          credit: 20,
        },
      ],
      "2026-11-30",
      "2026-11-30",
    );

    expect(credits.map((movement) => movement.reference)).toEqual(["123456"]);
  });
});

describe("matchStatementCredits", () => {
  const statement = parseBankStatement(BANCAMIGA_DOCUMENT, "Bancamiga");

  it("cruza por los últimos dígitos de la referencia", () => {
    const result = matchStatementCredits({
      bank: "Bancamiga",
      credits: statement.credits,
      payments: [
        payment({ id: "1", transactionCode: "8332318470", amountBs: 150 }),
        payment({ id: "2", transactionCode: "REF-123456", amountBs: 10 }),
      ],
    });

    expect(result.ready.map((item) => item.payment.id)).toEqual(["1", "2"]);
    expect(result.missing).toHaveLength(0);
  });

  it("desempata por monto cuando la referencia cae en varios pagos", () => {
    const result = matchStatementCredits({
      bank: "Bancamiga",
      credits: [statement.credits[0]!],
      payments: [
        payment({ id: "1", transactionCode: "8332318470", amountBs: 150 }),
        payment({ id: "2", transactionCode: "8332318470", amountBs: 40 }),
      ],
    });

    expect(result.ready.map((item) => item.payment.id)).toEqual(["1"]);
  });

  it("deja en ambiguos un empate que el monto no resuelve", () => {
    const result = matchStatementCredits({
      bank: "Bancamiga",
      credits: [statement.credits[0]!],
      payments: [
        payment({ id: "1", transactionCode: "8332318470", amountBs: 150 }),
        payment({ id: "2", transactionCode: "8332318470", amountBs: 150 }),
      ],
    });

    expect(result.ready).toHaveLength(0);
    expect(result.held[0]?.reason).toBe("ambiguous");
  });

  it("no concilia un pago sin registrar, ya conciliado o de otro banco", () => {
    const result = matchStatementCredits({
      bank: "Bancamiga",
      credits: statement.credits,
      payments: [
        payment({ id: "1", transactionCode: "8332318470", registered: false }),
        payment({ id: "2", transactionCode: "123456", conciliado: true, amountBs: 10 }),
        payment({ id: "3", transactionCode: "123456", bank: "Banplus", amountBs: 10 }),
      ],
    });

    expect(result.ready).toHaveLength(0);
    expect(result.held.map((item) => item.reason)).toEqual([
      "sin_registrar",
      "conciliado",
    ]);
  });

  it("lista la referencia del archivo que no está en el CRM", () => {
    const result = matchStatementCredits({
      bank: "Bancamiga",
      credits: statement.credits,
      payments: [],
    });

    expect(result.missing.map((movement) => movement.reference)).toEqual([
      "008332318470",
      "123456",
    ]);
  });

  it("no usa una referencia de menos de 6 dígitos", () => {
    const result = matchStatementCredits({
      bank: "Bancamiga",
      credits: [
        {
          date: "2026-11-30",
          reference: "12345",
          description: "Corto",
          debit: 0,
          credit: 10,
        },
      ],
      payments: [payment({ id: "1", transactionCode: "12345", amountBs: 10 })],
    });

    expect(result.missing).toHaveLength(1);
  });
});
