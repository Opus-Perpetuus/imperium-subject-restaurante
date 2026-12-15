import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { call_subject, new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { random_token } from "./crypto.ts";
import { rule_error } from "./errors.ts";
import { load_menu, ALMACEN } from "./menu.ts";
import { decode_text, parse_delimited } from "./tabular.ts";
import { read_xlsx } from "./xlsx.ts";

/**
 * Importar el menú y los productos desde Excel (.xlsx), CSV o una exportación de Abacre.
 * Flujo: previsualizar (no escribe en Almacén; guarda el lote) → aplicar (manda a Almacén).
 * Los productos viven en Almacén; aquí solo se crea/actualiza por `ProductSink`.
 */

export const ORIGENES = ["excel", "csv", "abacre"] as const;

export type Campo = "codigo" | "nombre" | "descripcion" | "categoria" | "precio" | "costo" | "unidad" | "estacion" | "activo";

/** Nombres de columna reconocidos (ya normalizados: minúsculas, sin acentos ni signos). */
const ALIASES: Record<Campo, string[]> = {
  codigo: ["codigo", "clave", "sku", "code", "item code", "item no", "item number", "plu", "barcode", "codigo de barras", "id"],
  nombre: ["nombre", "producto", "platillo", "articulo", "descripcion corta", "name", "item", "item name", "menu item", "menu item name", "product", "product name", "dish"],
  descripcion: ["descripcion", "detalle", "description", "notes", "notas"],
  categoria: ["categoria", "grupo", "familia", "departamento", "linea", "category", "group", "menu group", "menu category", "department"],
  precio: ["precio", "precio venta", "precio de venta", "precio publico", "precio 1", "price", "price 1", "sale price", "selling price", "unit price", "importe"],
  costo: ["costo", "costo unitario", "costo de compra", "cost", "unit cost", "purchase price"],
  unidad: ["unidad", "unidad de medida", "um", "unit", "uom"],
  estacion: ["estacion", "area de preparacion", "impresora", "cocina barra", "station", "printer", "kitchen", "prep area"],
  activo: ["activo", "disponible", "habilitado", "estatus", "estado", "active", "available", "enabled", "status"],
};

export function normalize_header(h: unknown): string {
  return String(h ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export type Mapeo = Partial<Record<Campo, number>>;

/** Detecta el renglón de encabezados (en los primeros 15) y a qué campo corresponde cada columna. */
export function detect_mapping(rows: string[][], override?: Record<string, string>): { header_row: number; mapeo: Mapeo; encabezados: string[] } {
  let best = { header_row: -1, mapeo: {} as Mapeo, hits: 0, encabezados: [] as string[] };
  for (let r = 0; r < Math.min(rows.length, 15); r++) {
    const mapeo: Mapeo = {};
    let hits = 0;
    const norm = rows[r]!.map(normalize_header);
    for (const campo of Object.keys(ALIASES) as Campo[]) {
      const explicit = override?.[campo] !== undefined ? norm.indexOf(normalize_header(override[campo])) : -1;
      const idx = explicit >= 0 ? explicit : norm.findIndex((h, i) => ALIASES[campo].includes(h) && !Object.values(mapeo).includes(i));
      if (idx >= 0) {
        mapeo[campo] = idx;
        hits++;
      }
    }
    if (mapeo.nombre !== undefined && hits > best.hits) best = { header_row: r, mapeo, hits, encabezados: rows[r]! };
  }
  if (best.header_row < 0) {
    throw rule_error("sin_encabezado", "No encontré una columna de nombre (Nombre, Producto, Platillo, Item Name…) en las primeras filas; manda el mapeo de columnas", 422);
  }
  return { header_row: best.header_row, mapeo: best.mapeo, encabezados: best.encabezados };
}

/** «$1,234.50», «1.234,50», «85», «85,5» → centavos; `null` si no es número. */
export function parse_money_cents(raw: unknown): number | null {
  let s = String(raw ?? "").trim().replace(/[^\d.,-]/g, "");
  if (!s || s === "-") return null;
  const neg = s.startsWith("-");
  s = s.replace(/-/g, "");
  const dot = s.lastIndexOf(".");
  const comma = s.lastIndexOf(",");
  if (dot >= 0 && comma >= 0) {
    const dec = Math.max(dot, comma);
    s = s.slice(0, dec).replace(/[.,]/g, "") + "." + s.slice(dec + 1);
  } else if (comma >= 0) {
    s = /,\d{1,2}$/.test(s) ? s.replace(/,(\d{1,2})$/, ".$1").replace(/,/g, "") : s.replace(/,/g, "");
  } else if (dot >= 0 && (s.match(/\./g) ?? []).length > 1) {
    s = s.replace(/\./g, "");
  }
  const n = Number(s);
  return Number.isFinite(n) ? Math.round((neg ? -n : n) * 100) : null;
}

function parse_bool(raw: unknown): boolean {
  const s = normalize_header(raw);
  if (!s) return true;
  return !["no", "0", "false", "inactivo", "inactive", "disabled", "baja", "n", "agotado"].includes(s);
}

export type ImportRow = {
  fila: number;
  codigo: string;
  nombre: string;
  descripcion: string;
  categoria: string;
  precio_cents: number;
  costo_cents: number;
  unidad: string;
  estacion: string;
  activo: boolean;
  estado: "nuevo" | "actualizar" | "omitido" | "error";
  error: string | null;
  product_id: string | null;
};

export type ParseInput = { origen?: string; formato?: string; archivo?: string; contenido?: string; contenido_base64?: string; mapeo?: Record<string, string> };

export function read_rows(input: ParseInput): { rows: string[][]; formato: "xlsx" | "csv" } {
  let buf: Buffer;
  if (input.contenido_base64) buf = Buffer.from(String(input.contenido_base64), "base64");
  else if (typeof input.contenido === "string") buf = Buffer.from(input.contenido, "utf8");
  else throw rule_error("sin_contenido", "Manda el archivo en contenido (texto CSV) o contenido_base64 (.xlsx o CSV)", 400);
  if (buf.length === 0) throw rule_error("archivo_vacio", "El archivo está vacío", 422);
  if (buf.length > 10_000_000) throw rule_error("archivo_grande", "El archivo pasa de 10 MB", 413);
  const by_name = /\.xlsx$/i.test(input.archivo ?? "");
  const is_zip = buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50;
  const formato = input.formato === "xlsx" || is_zip || by_name ? "xlsx" : "csv";
  if (formato === "xlsx") {
    if (!is_zip) throw rule_error("xlsx_invalido", "El archivo no es un .xlsx válido (guarda como .xlsx, no .xls antiguo)", 422);
    try {
      return { rows: read_xlsx(buf), formato };
    } catch (e) {
      throw rule_error("xlsx_invalido", e instanceof Error ? e.message : "No pude leer el .xlsx", 422);
    }
  }
  return { rows: parse_delimited(decode_text(buf)), formato };
}

const MAX_ROWS = 5000;

/** Convierte las filas en renglones normalizados con validación (sin tocar la base). */
export function rows_to_items(rows: string[][], override?: Record<string, string>): { items: ImportRow[]; mapeo: Mapeo; encabezados: string[] } {
  const { header_row, mapeo, encabezados } = detect_mapping(rows, override);
  const body = rows.slice(header_row + 1);
  if (body.length > MAX_ROWS) throw rule_error("demasiadas_filas", `Máximo ${MAX_ROWS} filas por importación`, 413);
  const cell = (r: string[], c: Campo) => (mapeo[c] === undefined ? "" : String(r[mapeo[c]!] ?? "").trim());
  const items: ImportRow[] = [];
  const seen = new Map<string, number>();
  body.forEach((r, i) => {
    if (r.every((x) => String(x ?? "").trim() === "")) return;
    const fila = header_row + 2 + i;
    const nombre = cell(r, "nombre");
    const precio = parse_money_cents(cell(r, "precio"));
    const costo = parse_money_cents(cell(r, "costo"));
    const item: ImportRow = {
      fila,
      codigo: cell(r, "codigo"),
      nombre,
      descripcion: cell(r, "descripcion"),
      categoria: cell(r, "categoria") || "Menú",
      precio_cents: precio ?? 0,
      costo_cents: costo ?? 0,
      unidad: cell(r, "unidad"),
      estacion: cell(r, "estacion"),
      activo: mapeo.activo === undefined ? true : parse_bool(cell(r, "activo")),
      estado: "nuevo",
      error: null,
      product_id: null,
    };
    if (!nombre) {
      item.estado = "error";
      item.error = "Falta el nombre";
    } else if (mapeo.precio !== undefined && cell(r, "precio") !== "" && precio === null) {
      item.estado = "error";
      item.error = `Precio inválido: «${cell(r, "precio")}»`;
    } else if ((precio ?? 0) < 0 || (costo ?? 0) < 0) {
      item.estado = "error";
      item.error = "Precio o costo negativo";
    } else {
      const key = (item.codigo || nombre).toLowerCase();
      const first = seen.get(key);
      if (first !== undefined) {
        item.estado = "omitido";
        item.error = `Repetido en el archivo (igual a la fila ${first})`;
      } else seen.set(key, fila);
    }
    items.push(item);
  });
  if (items.length === 0) throw rule_error("sin_filas", "El archivo no tiene filas de productos debajo de los encabezados", 422);
  return { items, mapeo, encabezados };
}

/** Destino real de los productos: Almacén. Se inyecta en pruebas. */
export type ProductSink = (p: { product_id: string | null; codigo: string; nombre: string; descripcion: string; categoria: string; precio_cents: number; costo_cents: number; unidad: string; activo: boolean }) => Promise<{ product_id: string }>;
let product_sink: ProductSink | null = null;
export function set_product_sink(fn: ProductSink | null): void {
  product_sink = fn;
}

async function almacen_sink(p: Parameters<ProductSink>[0]): Promise<{ product_id: string }> {
  const body = {
    name: p.nombre,
    codigo: p.codigo || undefined,
    descripcion: p.descripcion || undefined,
    etiquetas: p.categoria,
    unidad: p.unidad || undefined,
    costoVenta: p.precio_cents / 100,
    ...(p.costo_cents > 0 ? { ultimoCostoCompra: p.costo_cents / 100 } : {}),
    puedoVenderlo: true,
    is_active: p.activo,
  };
  if (p.product_id) {
    await call_subject(ALMACEN, `PATCH /products/${encodeURIComponent(p.product_id)}`, { body });
    return { product_id: p.product_id };
  }
  const out = await call_subject<{ id?: string; data?: { id?: string } }>(ALMACEN, "POST /products", { body });
  const id = out?.id ?? out?.data?.id;
  if (!id) throw new Error("Almacén no devolvió el id del producto");
  return { product_id: String(id) };
}

const key_name = (s: string) => normalize_header(s);

export async function preview_import(data: KirletDataClient, actor: string | null, input: ParseInput & { branch_id?: string }): Promise<{ batch: DomainRow; items: DomainRow[] }> {
  const origen = (ORIGENES as readonly string[]).includes(String(input.origen)) ? String(input.origen) : "excel";
  const { rows, formato } = read_rows(input);
  const { items, mapeo, encabezados } = rows_to_items(rows, input.mapeo);
  // Clasifica contra el menú actual de Almacén: mismo nombre → actualizar.
  const menu = await load_menu(input.branch_id ?? "").catch(() => []);
  const by_name = new Map(menu.map((m) => [key_name(m.name), m]));
  for (const it of items) {
    if (it.estado !== "nuevo") continue;
    const found = by_name.get(key_name(it.nombre));
    if (found) {
      it.estado = "actualizar";
      it.product_id = found.id;
    }
  }
  const ts = now_iso();
  const resumen = {
    total: items.length,
    nuevos: items.filter((i) => i.estado === "nuevo").length,
    actualizar: items.filter((i) => i.estado === "actualizar").length,
    omitidos: items.filter((i) => i.estado === "omitido").length,
    errores: items.filter((i) => i.estado === "error").length,
    columnas_reconocidas: Object.fromEntries(Object.entries(mapeo).map(([k, v]) => [k, encabezados[v as number]])),
  };
  const batch = await data.insert("rest_import_batch", {
    id: new_id("rimp"),
    branch_id: input.branch_id ?? "",
    folio: `IMP-${random_token(6).replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 7).padEnd(7, "0")}`,
    origen,
    formato,
    archivo: input.archivo ?? null,
    estado: "previsualizado",
    mapeo: input.mapeo ?? null,
    resumen,
    created_by: actor,
    updated_by: actor,
    created_at: ts,
    updated_at: ts,
  });
  const saved: DomainRow[] = [];
  for (const it of items) {
    saved.push(await data.insert("rest_import_item", { id: new_id("rimi"), batch_id: batch.id, ...it, created_at: ts, updated_at: ts }));
  }
  return { batch, items: saved };
}

/** Manda a Almacén los renglones nuevos/por actualizar. Reintentable: los ya aplicados no se repiten. */
export async function apply_import(data: KirletDataClient, actor: string | null, batch_id: string): Promise<{ batch: DomainRow; aplicados: number; errores: number; pendientes: number }> {
  const batch = await data.findOne("rest_import_batch", { id: batch_id });
  if (!batch) throw rule_error("lote_no_encontrado", "El lote de importación no existe", 404);
  const sink = product_sink ?? almacen_sink;
  const items = (await data.findMany("rest_import_item", { where: { batch_id }, limit: 10000 })).sort((a, b) => Number(a.fila) - Number(b.fila));
  let aplicados = 0;
  let errores = 0;
  let pendientes = 0;
  for (const it of items) {
    if (it.estado === "aplicado") {
      aplicados++;
      continue;
    }
    if (it.estado !== "nuevo" && it.estado !== "actualizar" && it.estado !== "fallo") continue;
    try {
      const out = await sink({
        product_id: (it.product_id as string) ?? null,
        codigo: String(it.codigo ?? ""),
        nombre: String(it.nombre),
        descripcion: String(it.descripcion ?? ""),
        categoria: String(it.categoria ?? "Menú"),
        precio_cents: Number(it.precio_cents ?? 0),
        costo_cents: Number(it.costo_cents ?? 0),
        unidad: String(it.unidad ?? ""),
        activo: it.activo !== false,
      });
      await data.update("rest_import_item", { id: String(it.id) }, { estado: "aplicado", product_id: out.product_id, error: null, aplicado_en: now_iso(), updated_at: now_iso() });
      aplicados++;
    } catch (e) {
      errores++;
      await data.update("rest_import_item", { id: String(it.id) }, { estado: "fallo", error: e instanceof Error ? e.message : String(e), updated_at: now_iso() });
    }
  }
  pendientes = items.filter((i) => i.estado === "error" || i.estado === "omitido").length;
  const ts = now_iso();
  const done = errores === 0;
  const saved = (await data.update("rest_import_batch", { id: batch_id }, { estado: done ? "aplicado" : "con_errores", aplicado_en: done ? ts : null, resumen: { ...(batch.resumen as object), aplicados, fallidos: errores }, updated_by: actor, updated_at: ts })) ?? batch;
  return { batch: saved, aplicados, errores, pendientes };
}
