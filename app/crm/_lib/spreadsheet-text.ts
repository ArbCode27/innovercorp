import { inflateRawSync } from "node:zlib";

const LOCAL_FILE_HEADER = 0x04034b50;
const OLE_SIGNATURE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;

const BIFF = {
  BOF: 0x0809,
  EOF: 0x000a,
  DIMENSION: 0x0200,
  NUMBER: 0x0203,
  LABEL: 0x0204,
  BOOLERR: 0x0205,
  FORMULA: 0x0006,
  STRING: 0x0207,
  RK: 0x027e,
  MULRK: 0x00bd,
  LABELSST: 0x00fd,
  SST: 0x00fc,
  CONTINUE: 0x003c,
  XF: 0x00e0,
  FORMAT: 0x041e,
  DATE1904: 0x0022,
} as const;

const decodeXml = (value: string) =>
  value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&");

const formatCellNumber = (value: number) => {
  if (!Number.isFinite(value)) return "";
  if (Number.isInteger(value)) return String(value);
  return (Math.round((value + Number.EPSILON) * 100) / 100).toFixed(2);
};

const excelSerialToDate = (serial: number, date1904: boolean) => {
  if (!Number.isFinite(serial) || serial < 1) return null;
  const epoch = date1904
    ? Date.UTC(1904, 0, 1)
    : Date.UTC(1899, 11, 30);
  const days = Math.floor(serial);
  const date = new Date(epoch + days * 86_400_000);
  if (!Number.isFinite(date.getTime())) return null;
  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const year = String(date.getUTCFullYear());
  return `${day}/${month}/${year}`;
};

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 22]);

const looksLikeExcelDate = (
  value: number,
  formatIndex: number | null,
  formatCode: string | null,
) => {
  if (!Number.isFinite(value) || value < 1 || value > 80_000) return false;
  if (formatIndex != null && BUILTIN_DATE_FORMATS.has(formatIndex)) return true;
  if (!formatCode) return false;
  const code = formatCode.toLowerCase();
  return /[dmy]/.test(code) && !/[hs]/.test(code);
};

const CENTRAL_DIR_HEADER = 0x02014b50;
const END_OF_CENTRAL_DIR = 0x06054b50;

const inflateZipPayload = (compressed: Buffer, method: number) => {
  if (method === 0) return Buffer.from(compressed);
  if (method === 8) return inflateRawSync(compressed);
  throw new Error("El Excel usa una compresión que no se puede leer");
};

const findEndOfCentralDirectory = (buffer: Buffer) => {
  const min = Math.max(0, buffer.length - 65_557);
  for (let offset = buffer.length - 22; offset >= min; offset -= 1) {
    if (buffer.readUInt32LE(offset) === END_OF_CENTRAL_DIR) return offset;
  }
  return -1;
};

const readZipEntries = (buffer: Buffer) => {
  const entries = new Map<string, Buffer>();
  const eocd = findEndOfCentralDirectory(buffer);

  if (eocd >= 0) {
    const totalEntries = buffer.readUInt16LE(eocd + 10);
    let offset = buffer.readUInt32LE(eocd + 16);

    for (let index = 0; index < totalEntries; index += 1) {
      if (offset + 46 > buffer.length) break;
      if (buffer.readUInt32LE(offset) !== CENTRAL_DIR_HEADER) break;

      const method = buffer.readUInt16LE(offset + 10);
      const compressedSize = buffer.readUInt32LE(offset + 20);
      const fileNameLength = buffer.readUInt16LE(offset + 28);
      const extraLength = buffer.readUInt16LE(offset + 30);
      const commentLength = buffer.readUInt16LE(offset + 32);
      const localOffset = buffer.readUInt32LE(offset + 42);
      const nameStart = offset + 46;
      const fileName = buffer
        .toString("utf8", nameStart, nameStart + fileNameLength)
        .replaceAll("\\", "/");

      if (localOffset + 30 > buffer.length) {
        throw new Error("El Excel está incompleto");
      }
      if (buffer.readUInt32LE(localOffset) !== LOCAL_FILE_HEADER) {
        throw new Error("El archivo no es un Excel válido");
      }

      const localNameLength = buffer.readUInt16LE(localOffset + 26);
      const localExtraLength = buffer.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      if (dataStart + compressedSize > buffer.length) {
        throw new Error("El Excel está incompleto");
      }

      const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
      entries.set(fileName, inflateZipPayload(compressed, method));
      offset = nameStart + fileNameLength + extraLength + commentLength;
    }

    if (entries.size) return entries;
  }

  // Fallback for simple ZIPs without a usable central directory.
  let offset = 0;
  while (offset + 30 <= buffer.length) {
    if (buffer.readUInt32LE(offset) !== LOCAL_FILE_HEADER) break;
    const flags = buffer.readUInt16LE(offset + 6);
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const fileNameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const fileName = buffer
      .toString("utf8", nameStart, nameStart + fileNameLength)
      .replaceAll("\\", "/");
    const dataStart = nameStart + fileNameLength + extraLength;

    if (flags & 0x08 || compressedSize === 0) {
      throw new Error("Este Excel no se puede leer. Guárdalo de nuevo o súbelo como CSV.");
    }
    if (dataStart + compressedSize > buffer.length) {
      throw new Error("El Excel está incompleto");
    }

    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    entries.set(fileName, inflateZipPayload(compressed, method));
    offset = dataStart + compressedSize;
  }

  if (!entries.size) throw new Error("El archivo no es un Excel válido");
  return entries;
};

const stripTags = (value: string) =>
  decodeXml(
    value
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim(),
  );

const htmlTablesToText = (html: string) => {
  const tables = html.match(/<table\b[\s\S]*?<\/table>/gi) || [];
  const lines: string[] = [];

  for (const table of tables) {
    const rows = table.match(/<tr\b[\s\S]*?<\/tr>/gi) || [];
    for (const row of rows) {
      const cells = [...row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((match) =>
        stripTags(match[1] || ""),
      );
      if (cells.some((cell) => cell.trim())) lines.push(cells.join("\t"));
    }
  }

  if (!lines.length) throw new Error("El HTML no trae una tabla de movimientos");
  return lines.join("\n");
};

const spreadsheetMlToText = (xml: string) => {
  const rows = xml.match(/<((?:ss:)?Row)\b[\s\S]*?<\/\1>/gi) || [];
  const lines: string[] = [];

  for (const row of rows) {
    const values: string[] = [];
    let nextIndex = 0;
    for (const match of row.matchAll(
      /<((?:ss:)?Cell)\b([^>]*)>([\s\S]*?)<\/\1>|<((?:ss:)?Cell)\b([^>]*)\/>/gi,
    )) {
      const attrs = `${match[2] || ""}${match[5] || ""}`;
      const body = match[3] || "";
      const indexMatch = attrs.match(/\b(?:ss:)?Index\s*=\s*"(\d+)"/i);
      const index = indexMatch ? Number(indexMatch[1]) - 1 : nextIndex;
      while (values.length < index) values.push("");
      const data = body.match(/<((?:ss:)?Data)\b[^>]*>([\s\S]*?)<\/\1>/i);
      values[index] = stripTags(data?.[2] || "");
      nextIndex = index + 1;
    }
    if (values.some((cell) => cell.trim())) lines.push(values.join("\t"));
  }

  if (!lines.length) throw new Error("El XML de Excel no trae movimientos");
  return lines.join("\n");
};

const bufferLooksLikeText = (buffer: Buffer) => {
  const sample = buffer.subarray(0, Math.min(buffer.length, 2048));
  let odd = 0;
  for (const byte of sample) {
    if (byte === 0) return false;
    if (byte < 7 || (byte > 14 && byte < 32)) odd += 1;
  }
  return odd / sample.length < 0.1;
};

const textWorkbookToText = (buffer: Buffer) => {
  const raw = buffer.toString("utf8").replace(/^\uFEFF/, "");
  const lower = raw.slice(0, 2000).toLowerCase();
  if (lower.includes("<table") || lower.includes("<html")) return htmlTablesToText(raw);
  if (
    lower.includes("<?xml") ||
    lower.includes("spreadsheetml") ||
    lower.includes("<workbook") ||
    lower.includes("<ss:workbook")
  ) {
    return spreadsheetMlToText(raw);
  }
  if (raw.includes("\t") || raw.includes(",") || raw.includes(";")) return raw;
  throw new Error("El archivo no es un Excel válido");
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
    return Number.isFinite(amount) ? formatCellNumber(amount) : raw;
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

const workbookXlsxToText = (buffer: Buffer) => {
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

const isOleCompound = (buffer: Buffer) =>
  buffer.length >= 8 && buffer.subarray(0, 8).equals(OLE_SIGNATURE);

const buildFat = (buffer: Buffer, sectorSize: number) => {
  const fatSectors = buffer.readUInt32LE(0x2c);
  const difatCount = buffer.readUInt32LE(0x48);
  const firstDifat = buffer.readUInt32LE(0x44);
  const fatIds: number[] = [];

  for (let index = 0; index < 109; index += 1) {
    const sector = buffer.readUInt32LE(0x4c + index * 4);
    if (sector === FREESECT) break;
    fatIds.push(sector);
  }

  let next = firstDifat;
  for (let round = 0; round < difatCount; round += 1) {
    if (next === ENDOFCHAIN || next === FREESECT) break;
    const offset = (next + 1) * sectorSize;
    const entriesPerSector = Math.floor(sectorSize / 4) - 1;
    for (let index = 0; index < entriesPerSector; index += 1) {
      const sector = buffer.readUInt32LE(offset + index * 4);
      if (sector === FREESECT) continue;
      fatIds.push(sector);
    }
    next = buffer.readUInt32LE(offset + entriesPerSector * 4);
  }

  if (fatIds.length < fatSectors) {
    throw new Error("El Excel .xls está incompleto");
  }

  const fat: number[] = [];
  for (const sector of fatIds) {
    const offset = (sector + 1) * sectorSize;
    for (let index = 0; index < sectorSize; index += 4) {
      fat.push(buffer.readUInt32LE(offset + index));
    }
  }
  return fat;
};

const readChain = (
  buffer: Buffer,
  fat: number[],
  start: number,
  sectorSize: number,
  size: number,
) => {
  const chunks: Buffer[] = [];
  let sector = start;
  let remaining = size;
  let guard = 0;

  while (sector !== ENDOFCHAIN && sector !== FREESECT && remaining > 0) {
    if (guard > fat.length + 8) throw new Error("El Excel .xls está dañado");
    const offset = (sector + 1) * sectorSize;
    const take = Math.min(sectorSize, remaining);
    chunks.push(buffer.subarray(offset, offset + take));
    remaining -= take;
    sector = fat[sector] ?? ENDOFCHAIN;
    guard += 1;
  }

  return Buffer.concat(chunks, size);
};

type OleDirectory = {
  name: string;
  type: number;
  start: number;
  size: number;
};

const readDirectories = (buffer: Buffer, fat: number[], firstDir: number, sectorSize: number) => {
  const directories: OleDirectory[] = [];
  let sector = firstDir;
  let guard = 0;

  while (sector !== ENDOFCHAIN && sector !== FREESECT) {
    if (guard > fat.length + 8) throw new Error("El Excel .xls está dañado");
    const offset = (sector + 1) * sectorSize;
    for (let entry = 0; entry < sectorSize; entry += 128) {
      const base = offset + entry;
      const nameLength = buffer.readUInt16LE(base + 64);
      if (!nameLength || nameLength > 64) continue;
      const name = buffer.toString("utf16le", base, base + nameLength - 2).replace(/\0/g, "");
      directories.push({
        name,
        type: buffer.readUInt8(base + 66),
        start: buffer.readUInt32LE(base + 116),
        size: buffer.readUInt32LE(base + 120),
      });
    }
    sector = fat[sector] ?? ENDOFCHAIN;
    guard += 1;
  }

  return directories;
};

const readOleStream = (buffer: Buffer, streamName: string) => {
  const sectorShift = buffer.readUInt16LE(0x1e);
  const sectorSize = 1 << sectorShift;
  const miniSectorShift = buffer.readUInt16LE(0x20);
  const miniSectorSize = 1 << miniSectorShift;
  const miniCutoff = buffer.readUInt32LE(0x38);
  const firstDir = buffer.readUInt32LE(0x30);
  const firstMiniFat = buffer.readUInt32LE(0x3c);
  const fat = buildFat(buffer, sectorSize);
  const directories = readDirectories(buffer, fat, firstDir, sectorSize);
  const root = directories.find((entry) => entry.type === 5);
  const stream = directories.find(
    (entry) => entry.type === 2 && entry.name.toLowerCase() === streamName.toLowerCase(),
  );
  if (!stream) throw new Error("El Excel .xls no trae el libro de trabajo");

  if (stream.size < miniCutoff) {
    if (!root) throw new Error("El Excel .xls no trae el almacenamiento raíz");
    const miniFat: number[] = [];
    let sector = firstMiniFat;
    let guard = 0;
    while (sector !== ENDOFCHAIN && sector !== FREESECT) {
      if (guard > fat.length + 8) throw new Error("El Excel .xls está dañado");
      const offset = (sector + 1) * sectorSize;
      for (let index = 0; index < sectorSize; index += 4) {
        miniFat.push(buffer.readUInt32LE(offset + index));
      }
      sector = fat[sector] ?? ENDOFCHAIN;
      guard += 1;
    }

    const miniStream = readChain(buffer, fat, root.start, sectorSize, root.size);
    const chunks: Buffer[] = [];
    let miniSector = stream.start;
    let remaining = stream.size;
    guard = 0;
    while (miniSector !== ENDOFCHAIN && miniSector !== FREESECT && remaining > 0) {
      if (guard > miniFat.length + 8) throw new Error("El Excel .xls está dañado");
      const offset = miniSector * miniSectorSize;
      const take = Math.min(miniSectorSize, remaining);
      chunks.push(miniStream.subarray(offset, offset + take));
      remaining -= take;
      miniSector = miniFat[miniSector] ?? ENDOFCHAIN;
      guard += 1;
    }
    return Buffer.concat(chunks, stream.size);
  }

  return readChain(buffer, fat, stream.start, sectorSize, stream.size);
};

const decodeRk = (value: number) => {
  const asFloat = (value & 0x02) === 0;
  let number: number;
  if (asFloat) {
    const buf = Buffer.alloc(8);
    buf.writeUInt32LE(0, 0);
    buf.writeUInt32LE(value & 0xfffffffc, 4);
    number = buf.readDoubleLE(0);
  } else {
    number = value >> 2;
  }
  return value & 0x01 ? number / 100 : number;
};

type BiffString = { text: string; next: number };

const readBiffString = (buffer: Buffer, offset: number, charCount: number): BiffString => {
  if (offset >= buffer.length) return { text: "", next: offset };
  const flags = buffer.readUInt8(offset);
  let cursor = offset + 1;
  let richRuns = 0;
  let asianSize = 0;

  if (flags & 0x08) {
    if (cursor + 2 > buffer.length) return { text: "", next: buffer.length };
    richRuns = buffer.readUInt16LE(cursor);
    cursor += 2;
  }
  if (flags & 0x04) {
    if (cursor + 4 > buffer.length) return { text: "", next: buffer.length };
    asianSize = buffer.readUInt32LE(cursor);
    cursor += 4;
  }

  if (flags & 0x01) {
    const bytes = Math.min(charCount * 2, buffer.length - cursor);
    const text = buffer.toString("utf16le", cursor, cursor + bytes);
    cursor += bytes;
    cursor += richRuns * 4 + asianSize;
    return { text, next: cursor };
  }

  const bytes = Math.min(charCount, buffer.length - cursor);
  const text = buffer.toString("latin1", cursor, cursor + bytes);
  cursor += bytes;
  cursor += richRuns * 4 + asianSize;
  return { text, next: cursor };
};

type SstCursor = {
  parts: Buffer[];
  part: number;
  offset: number;
};

const sstAvailable = (cursor: SstCursor) => {
  while (
    cursor.part < cursor.parts.length &&
    cursor.offset >= (cursor.parts[cursor.part]?.length || 0)
  ) {
    cursor.part += 1;
    cursor.offset = 0;
  }
  return cursor.part < cursor.parts.length;
};

const sstReadU8 = (cursor: SstCursor) => {
  if (!sstAvailable(cursor)) throw new Error("SST incompleto");
  const value = cursor.parts[cursor.part]!.readUInt8(cursor.offset);
  cursor.offset += 1;
  return value;
};

const sstReadU16 = (cursor: SstCursor) => {
  if (!sstAvailable(cursor)) throw new Error("SST incompleto");
  const part = cursor.parts[cursor.part]!;
  if (cursor.offset + 1 < part.length) {
    const value = part.readUInt16LE(cursor.offset);
    cursor.offset += 2;
    return value;
  }
  const low = sstReadU8(cursor);
  const high = sstReadU8(cursor);
  return low | (high << 8);
};

const sstReadU32 = (cursor: SstCursor) => {
  const a = sstReadU16(cursor);
  const b = sstReadU16(cursor);
  return (a | (b << 16)) >>> 0;
};

const sstReadChars = (cursor: SstCursor, charCount: number, wide: boolean) => {
  const chunks: string[] = [];
  let remaining = charCount;

  while (remaining > 0) {
    if (!sstAvailable(cursor)) break;
    const part = cursor.parts[cursor.part]!;
    const left = part.length - cursor.offset;

    if (left <= 0) {
      cursor.part += 1;
      cursor.offset = 0;
      continue;
    }

    if (wide) {
      const take = Math.min(remaining, Math.floor(left / 2));
      if (take <= 0) {
        // CONTINUE starts with a new flags byte for the rest of the string.
        if (cursor.offset === 0 && left > 0) {
          const flags = sstReadU8(cursor);
          return { text: chunks.join(""), wide: Boolean(flags & 0x01), remaining };
        }
        cursor.part += 1;
        cursor.offset = 0;
        continue;
      }
      chunks.push(
        part.toString("utf16le", cursor.offset, cursor.offset + take * 2),
      );
      cursor.offset += take * 2;
      remaining -= take;
    } else {
      const take = Math.min(remaining, left);
      chunks.push(part.toString("latin1", cursor.offset, cursor.offset + take));
      cursor.offset += take;
      remaining -= take;
    }

    if (remaining > 0 && cursor.offset >= part.length) {
      cursor.part += 1;
      cursor.offset = 0;
      if (!sstAvailable(cursor)) break;
      const flags = sstReadU8(cursor);
      wide = Boolean(flags & 0x01);
    }
  }

  return { text: chunks.join(""), wide, remaining: 0 };
};

const readSst = (parts: Buffer[]) => {
  if (!parts.length) return [] as string[];
  const cursor: SstCursor = { parts, part: 0, offset: 0 };
  const total = sstReadU32(cursor);
  const unique = sstReadU32(cursor);
  const strings: string[] = [];

  while (strings.length < unique && sstAvailable(cursor)) {
    const charCount = sstReadU16(cursor);
    const flags = sstReadU8(cursor);
    let richRuns = 0;
    let asianSize = 0;
    if (flags & 0x08) richRuns = sstReadU16(cursor);
    if (flags & 0x04) asianSize = sstReadU32(cursor);

    let wide = Boolean(flags & 0x01);
    let remaining = charCount;
    const textParts: string[] = [];
    while (remaining > 0) {
      const chunk = sstReadChars(cursor, remaining, wide);
      textParts.push(chunk.text);
      remaining = chunk.remaining;
      wide = chunk.wide;
      if (!chunk.text && remaining > 0 && !sstAvailable(cursor)) break;
      if (chunk.remaining === remaining && !chunk.text) break;
    }

    for (let index = 0; index < richRuns; index += 1) sstReadU32(cursor);
    for (let index = 0; index < asianSize; index += 1) sstReadU8(cursor);
    strings.push(textParts.join(""));
    if (strings.length >= total) break;
  }

  return strings;
};

type SheetCell = { row: number; col: number; value: string };

const collectBiffRecords = (workbook: Buffer) => {
  const records: Array<{ type: number; data: Buffer }> = [];
  let offset = 0;
  while (offset + 4 <= workbook.length) {
    const type = workbook.readUInt16LE(offset);
    const length = workbook.readUInt16LE(offset + 2);
    const start = offset + 4;
    const end = start + length;
    if (end > workbook.length) break;
    records.push({ type, data: workbook.subarray(start, end) });
    offset = end;
  }
  return records;
};

const parseBiffWorkbook = (workbook: Buffer) => {
  const records = collectBiffRecords(workbook);
  const formats = new Map<number, string>();
  const xfFormats = new Map<number, number>();
  let date1904 = false;
  let sharedStrings: string[] = [];

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!record) continue;

    if (record.type === BIFF.DATE1904 && record.data.length >= 2) {
      date1904 = record.data.readUInt16LE(0) === 1;
    }

    if (record.type === BIFF.FORMAT && record.data.length >= 3) {
      const code = record.data.readUInt16LE(0);
      const charCount = record.data.readUInt16LE(2);
      const parsed = readBiffString(record.data, 4, charCount);
      formats.set(code, parsed.text);
    }

    if (record.type === BIFF.XF && record.data.length >= 8) {
      const xfIndex = xfFormats.size;
      const formatIndex = record.data.readUInt16LE(2);
      xfFormats.set(xfIndex, formatIndex);
    }

    if (record.type === BIFF.SST) {
      const parts = [record.data];
      let cursor = index + 1;
      while (cursor < records.length && records[cursor]?.type === BIFF.CONTINUE) {
        parts.push(records[cursor]!.data);
        cursor += 1;
      }
      sharedStrings = readSst(parts);
      index = cursor - 1;
    }
  }

  const cells: SheetCell[] = [];
  let currentSheet = -1;
  let formulaRow = -1;
  let formulaCol = -1;

  const pushNumber = (row: number, col: number, value: number, xf: number) => {
    const formatIndex = xfFormats.get(xf) ?? null;
    const formatCode = formatIndex == null ? null : formats.get(formatIndex) || null;
    if (looksLikeExcelDate(value, formatIndex, formatCode)) {
      const date = excelSerialToDate(value, date1904);
      cells.push({ row, col, value: date || formatCellNumber(value) });
      return;
    }
    cells.push({ row, col, value: formatCellNumber(value) });
  };

  for (const record of records) {
    if (record.type === BIFF.BOF && record.data.length >= 4) {
      const kind = record.data.readUInt16LE(2);
      if (kind === 0x0010) currentSheet += 1;
      continue;
    }
    if (currentSheet !== 0) continue;

    if (record.type === BIFF.NUMBER && record.data.length >= 14) {
      pushNumber(
        record.data.readUInt16LE(0),
        record.data.readUInt16LE(2),
        record.data.readDoubleLE(6),
        record.data.readUInt16LE(4),
      );
      continue;
    }

    if (record.type === BIFF.RK && record.data.length >= 10) {
      pushNumber(
        record.data.readUInt16LE(0),
        record.data.readUInt16LE(2),
        decodeRk(record.data.readInt32LE(6)),
        record.data.readUInt16LE(4),
      );
      continue;
    }

    if (record.type === BIFF.MULRK && record.data.length >= 6) {
      const row = record.data.readUInt16LE(0);
      let col = record.data.readUInt16LE(2);
      let offset = 4;
      while (offset + 6 <= record.data.length - 2) {
        const xf = record.data.readUInt16LE(offset);
        const value = decodeRk(record.data.readInt32LE(offset + 2));
        pushNumber(row, col, value, xf);
        col += 1;
        offset += 6;
      }
      continue;
    }

    if (record.type === BIFF.LABEL && record.data.length >= 8) {
      const row = record.data.readUInt16LE(0);
      const col = record.data.readUInt16LE(2);
      const charCount = record.data.readUInt16LE(6);
      const parsed = readBiffString(record.data, 8, charCount);
      cells.push({ row, col, value: parsed.text });
      continue;
    }

    if (record.type === BIFF.LABELSST && record.data.length >= 10) {
      const row = record.data.readUInt16LE(0);
      const col = record.data.readUInt16LE(2);
      const sstIndex = record.data.readUInt32LE(6);
      cells.push({ row, col, value: sharedStrings[sstIndex] || "" });
      continue;
    }

    if (record.type === BIFF.FORMULA && record.data.length >= 14) {
      formulaRow = record.data.readUInt16LE(0);
      formulaCol = record.data.readUInt16LE(2);
      const xf = record.data.readUInt16LE(4);
      const result = record.data.readUInt16LE(12);
      if (result !== 0xffff) {
        pushNumber(formulaRow, formulaCol, record.data.readDoubleLE(6), xf);
        formulaRow = -1;
        formulaCol = -1;
      }
      continue;
    }

    if (record.type === BIFF.STRING && formulaRow >= 0 && formulaCol >= 0) {
      const charCount = record.data.readUInt16LE(0);
      const parsed = readBiffString(record.data, 2, charCount);
      cells.push({ row: formulaRow, col: formulaCol, value: parsed.text });
      formulaRow = -1;
      formulaCol = -1;
      continue;
    }

    if (record.type === BIFF.BOOLERR && record.data.length >= 8) {
      const row = record.data.readUInt16LE(0);
      const col = record.data.readUInt16LE(2);
      const isError = record.data.readUInt8(7) === 1;
      const value = record.data.readUInt8(6);
      cells.push({
        row,
        col,
        value: isError ? "" : value ? "VERDADERO" : "FALSO",
      });
    }
  }

  if (!cells.length) throw new Error("El Excel .xls no trae movimientos legibles");

  const byRow = new Map<number, Map<number, string>>();
  let maxCol = 0;
  for (const cell of cells) {
    const row = byRow.get(cell.row) || new Map<number, string>();
    row.set(cell.col, cell.value);
    byRow.set(cell.row, row);
    maxCol = Math.max(maxCol, cell.col);
  }

  return [...byRow.keys()]
    .sort((left, right) => left - right)
    .map((rowIndex) => {
      const row = byRow.get(rowIndex) || new Map();
      const values: string[] = [];
      for (let col = 0; col <= maxCol; col += 1) values.push(row.get(col) || "");
      return values.join("\t");
    })
    .filter((line) => line.replace(/\t/g, "").trim())
    .join("\n");
};

const workbookXlsToText = (buffer: Buffer) => {
  let workbook: Buffer;
  try {
    workbook = readOleStream(buffer, "Workbook");
  } catch {
    workbook = readOleStream(buffer, "Book");
  }
  return parseBiffWorkbook(workbook);
};

export const workbookBufferToText = (buffer: Buffer) => {
  if (!buffer.length) throw new Error("El archivo está vacío");
  if (buffer.subarray(0, 2).toString("utf8") === "PK") {
    return workbookXlsxToText(buffer);
  }
  if (isOleCompound(buffer)) {
    return workbookXlsToText(buffer);
  }
  if (buffer.length >= 4 && buffer.readUInt16LE(0) === BIFF.BOF) {
    return parseBiffWorkbook(buffer);
  }
  if (bufferLooksLikeText(buffer)) {
    return textWorkbookToText(buffer);
  }
  throw new Error("El archivo no es un Excel válido");
};
