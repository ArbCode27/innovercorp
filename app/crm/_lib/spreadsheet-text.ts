import { inflateRawSync } from "node:zlib";

const LOCAL_FILE_HEADER = 0x04034b50;

const decodeXml = (value: string) =>
  value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&");

const readZipEntries = (buffer: Buffer) => {
  const entries = new Map<string, Buffer>();
  let offset = 0;

  while (offset + 30 <= buffer.length) {
    if (buffer.readUInt32LE(offset) !== LOCAL_FILE_HEADER) break;
    const flags = buffer.readUInt16LE(offset + 6);
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const fileNameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const fileName = buffer.toString("utf8", nameStart, nameStart + fileNameLength);
    const dataStart = nameStart + fileNameLength + extraLength;

    if (flags & 0x08 || compressedSize === 0) {
      throw new Error("Este Excel no se puede leer. Guárdalo de nuevo o súbelo como CSV.");
    }
    if (dataStart + compressedSize > buffer.length) {
      throw new Error("El Excel está incompleto");
    }

    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    const content = method === 0 ? Buffer.from(compressed) : method === 8 ? inflateRawSync(compressed) : null;
    if (!content) throw new Error("El Excel usa una compresión que no se puede leer");
    entries.set(fileName.replaceAll("\\", "/"), content);
    offset = dataStart + compressedSize;
  }

  if (!entries.size) throw new Error("El archivo no es un Excel válido");
  return entries;
};

const readSharedStrings = (xml: string) => {
  const items = xml.match(/<si\b[\s\S]*?<\/si>/g) || [];
  return items.map((item) =>
    [...item.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)]
      .map((match) => decodeXml(match[1] || ""))
      .join(""),
  );
};

const columnIndex = (ref: string) => {
  const letters = ref.match(/[A-Z]+/)?.[0] || "";
  if (!letters) return 0;
  let index = 0;
  for (const char of letters) {
    index = index * 26 + char.charCodeAt(0) - 64;
  }
  return index - 1;
};

const cellText = (attrs: string, body: string, strings: string[]) => {
  const type = attrs.match(/\bt="([^"]+)"/)?.[1] || "";
  if (type === "inlineStr") {
    return [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)]
      .map((match) => decodeXml(match[1] || ""))
      .join("")
      .trim();
  }

  const raw = decodeXml(body.match(/<v>([\s\S]*?)<\/v>/)?.[1] || "").trim();
  if (type === "s") return (strings[Number(raw)] || "").trim();
  if (/^-?\d+(\.\d+)?$/.test(raw)) {
    const amount = Number(raw);
    return Number.isFinite(amount) ? amount.toFixed(2) : raw;
  }
  return raw;
};

const sheetToLines = (xml: string, strings: string[]) => {
  const rows = xml.match(/<row\b[\s\S]*?<\/row>/g) || [];
  return rows
    .map((row) => {
      const values: string[] = [];
      for (const match of row.matchAll(/<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = match[1] || "";
        const body = match[2] || "";
        const ref = attrs.match(/\br="([A-Z]+)\d+"/)?.[1] || "";
        const index = ref ? columnIndex(ref) : values.length;
        while (values.length < index) values.push("");
        values[index] = cellText(attrs, body, strings);
      }
      return values.join("\t");
    })
    .filter((line) => line.replace(/\t/g, "").trim());
};

export const workbookBufferToText = (buffer: Buffer) => {
  const entries = readZipEntries(buffer);
  const shared = entries.get("xl/sharedStrings.xml");
  const strings = shared ? readSharedStrings(shared.toString("utf8")) : [];
  const sheets = [...entries.keys()]
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort((left, right) => left.localeCompare(right, "en", { numeric: true }));

  if (!sheets.length) throw new Error("El Excel no tiene hojas");

  return sheets
    .flatMap((name) => sheetToLines(entries.get(name)?.toString("utf8") || "", strings))
    .join("\n");
};
