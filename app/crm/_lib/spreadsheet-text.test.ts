import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { workbookBufferToText } from "./spreadsheet-text";

const storedEntry = (name: string, content: Buffer, method = 0) => {
  const payload = method === 8 ? deflateRawSync(content) : content;
  const fileName = Buffer.from(name);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(method === 8 ? 8 : 0, 8);
  header.writeUInt32LE(payload.length, 18);
  header.writeUInt32LE(content.length, 22);
  header.writeUInt16LE(fileName.length, 26);
  return Buffer.concat([header, fileName, payload]);
};

const workbook = (shared: string, sheet: string, method = 0) =>
  Buffer.concat([
    storedEntry("xl/sharedStrings.xml", Buffer.from(shared), method),
    storedEntry("xl/worksheets/sheet1.xml", Buffer.from(sheet), method),
  ]);

const biffRecord = (type: number, data: Buffer) => {
  const header = Buffer.alloc(4);
  header.writeUInt16LE(type, 0);
  header.writeUInt16LE(data.length, 2);
  return Buffer.concat([header, data]);
};

const biffBof = (kind: number) => {
  const data = Buffer.alloc(16);
  data.writeUInt16LE(0x0600, 0);
  data.writeUInt16LE(kind, 2);
  return biffRecord(0x0809, data);
};

const biffLabel = (row: number, col: number, text: string) => {
  const chars = Buffer.from(text, "latin1");
  const data = Buffer.alloc(8 + 1 + chars.length);
  data.writeUInt16LE(row, 0);
  data.writeUInt16LE(col, 2);
  data.writeUInt16LE(0, 4);
  data.writeUInt16LE(chars.length, 6);
  data.writeUInt8(0, 8);
  chars.copy(data, 9);
  return biffRecord(0x0204, data);
};

const biffNumber = (row: number, col: number, value: number) => {
  const data = Buffer.alloc(14);
  data.writeUInt16LE(row, 0);
  data.writeUInt16LE(col, 2);
  data.writeUInt16LE(0, 4);
  data.writeDoubleLE(value, 6);
  return biffRecord(0x0203, data);
};

describe("workbookBufferToText", () => {
  const shared = `<sst><si><t>Institución</t></si><si><t>Bancamiga Banco Universal</t></si></sst>`;
  const sheet = `<worksheet><sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="B1" t="s"><v>1</v></c>
    </row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>Referencia</t></is></c>
      <c r="C2"><v>150.5</v></c>
    </row>
  </sheetData></worksheet>`;

  it("lee textos compartidos, celdas vacías y montos", () => {
    const text = workbookBufferToText(workbook(shared, sheet));
    expect(text).toBe("Institución\tBancamiga Banco Universal\nReferencia\t\t150.50");
  });

  it("lee una hoja comprimida", () => {
    const text = workbookBufferToText(workbook(shared, sheet, 8));
    expect(text).toContain("Bancamiga Banco Universal");
    expect(text).toContain("150.50");
  });

  it("lee un .xls exportado como HTML con tabla", () => {
    const html = Buffer.from(
      `<html><body><table>
<tr><td>Fecha</td><td>Referencia</td><td>Descripción</td><td>Débito</td><td>Crédito</td><td>Saldo</td></tr>
<tr><td></td><td></td><td>Saldo Total</td><td></td><td></td><td>691.573,16</td></tr>
<tr><td>02/12/2026</td><td>'008238772657</td><td>Pago Plus Recibido Otros Banco</td><td></td><td>27.963,00</td><td>691.573,16</td></tr>
<tr><td></td><td></td><td>Saldo Inicial</td><td></td><td></td><td>643.610,16</td></tr>
</table></body></html>`,
    );

    const text = workbookBufferToText(html);
    expect(text).toContain("Fecha\tReferencia\tDescripción\tDébito\tCrédito\tSaldo");
    expect(text).toContain("'008238772657");
    expect(text).toContain("27.963,00");
  });

  it("lee un libro BIFF .xls con textos y montos", () => {
    const raw = Buffer.concat([
      biffBof(0x0005),
      biffRecord(0x000a, Buffer.alloc(0)),
      biffBof(0x0010),
      biffLabel(0, 0, "Institución: Banplus"),
      biffLabel(1, 0, "Fecha"),
      biffLabel(1, 1, "Referencia"),
      biffLabel(1, 2, "Descripción"),
      biffLabel(1, 3, "Débito"),
      biffLabel(1, 4, "Crédito"),
      biffLabel(1, 5, "Saldo"),
      biffLabel(2, 0, "30/11/2026"),
      biffLabel(2, 1, "'000123456789"),
      biffLabel(2, 2, "Pago móvil"),
      biffNumber(2, 4, 1500.5),
      biffNumber(2, 5, 1600.5),
      biffRecord(0x000a, Buffer.alloc(0)),
    ]);

    const text = workbookBufferToText(raw);
    expect(text).toContain("Institución: Banplus");
    expect(text).toContain("Fecha\tReferencia\tDescripción\tDébito\tCrédito\tSaldo");
    expect(text).toContain("30/11/2026\t'000123456789\tPago móvil\t\t1500.50\t1600.50");
  });
});
