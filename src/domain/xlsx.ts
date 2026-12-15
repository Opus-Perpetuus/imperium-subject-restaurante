import { inflateRawSync } from "node:zlib";

/**
 * Lector mínimo de .xlsx (primera hoja) sin dependencias: un .xlsx es un zip con XML.
 * Devuelve las filas como texto; las fechas llegan como número de serie de Excel.
 */

function entries(buf: Buffer): Map<string, Buffer> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("No es un archivo .xlsx válido (no se encontró el índice del zip)");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("Zip dañado");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    const lnlen = buf.readUInt16LE(lho + 26);
    const lxlen = buf.readUInt16LE(lho + 28);
    const start = lho + 30 + lnlen + lxlen;
    const raw = buf.subarray(start, start + csize);
    out.set(name, method === 0 ? raw : method === 8 ? inflateRawSync(raw) : Buffer.alloc(0));
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

function unescape_xml(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&");
}

function text_of(si: string): string {
  const parts = [...si.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => unescape_xml(m[1] ?? ""));
  return parts.join("");
}

function col_index(ref: string): number {
  const letters = ref.replace(/[^A-Z]/gi, "").toUpperCase();
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function read_xlsx(buf: Buffer): string[][] {
  const files = entries(buf);
  const shared = files.get("xl/sharedStrings.xml");
  const strings = shared ? [...shared.toString("utf8").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => text_of(m[1] ?? "")) : [];
  let sheet_name = "xl/worksheets/sheet1.xml";
  if (!files.has(sheet_name)) {
    const first = [...files.keys()].filter((k) => /^xl\/worksheets\/[^/]+\.xml$/.test(k)).sort()[0];
    if (!first) throw new Error("El .xlsx no tiene hojas");
    sheet_name = first;
  }
  const xml = files.get(sheet_name)!.toString("utf8");
  const rows: string[][] = [];
  for (const row of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const c of (row[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1] ?? "";
      const body = c[2] ?? "";
      const ref = attrs.match(/\br="([A-Z]+\d+)"/)?.[1];
      const type = attrs.match(/\bt="([^"]+)"/)?.[1];
      const idx = ref ? col_index(ref) : cells.length;
      let value = "";
      const v = body.match(/<v[^>]*>([\s\S]*?)<\/v>/)?.[1];
      if (type === "s") value = strings[Number(v)] ?? "";
      else if (type === "inlineStr") value = text_of(body);
      else if (v !== undefined) value = unescape_xml(v);
      while (cells.length < idx) cells.push("");
      cells[idx] = value;
    }
    rows.push(cells);
  }
  return rows;
}
