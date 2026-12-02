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
});
