import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { marca_de_cuenta } from "./marca.ts";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { audit } from "./audit.ts";
import { get_check, active_waiters, curso_marchado } from "./checks.ts";
import { rule_error } from "./errors.ts";
import { effective_settings } from "./settings.ts";
import { load_menu, type MenuItem } from "./menu.ts";

/** Comanda única (plan §4, §7): marcas NUEVO / CAMBIO / CANCELADO por estación; impresión siempre manual. */

export type Marca = "NUEVO" | "CAMBIO" | "CANCELADO";
export type LineSnapshot = { cantidad: number; notas: string; mods: string; estado: string; impreso_en: string };
const NO_STATION = "_sin_estacion";
const DOC = "orden_cocina";

export function station_key(station_id: string | null | undefined): string {
  return station_id ? String(station_id) : NO_STATION;
}

function mods_text(mods: DomainRow[]): string {
  return mods
    .map((m) => String(m.nombre))
    .sort()
    .join(", ");
}

/** Marca de una línea respecto de lo último impreso en su estación (null = sin cambios / no va). */
export function mark_of(line: DomainRow, snap: LineSnapshot | null | undefined, mods: string): Marca | null | "OMITIR" {
  if (line.estado_linea === "borrador") return "OMITIR";
  if (line.estado_linea === "cancelado") return snap && snap.estado !== "cancelado" ? "CANCELADO" : "OMITIR";
  if (!snap || snap.estado === "cancelado") return "NUEVO";
  const same = Number(snap.cantidad) === Number(line.cantidad) && String(snap.notas) === String(line.notas ?? "") && String(snap.mods) === mods;
  return same ? null : "CAMBIO";
}

export type KitchenLine = {
  line_id: string;
  producto: string;
  cantidad: number;
  cantidad_anterior: number | null;
  notas: string;
  modificadores: string;
  comensal: number;
  marca: Marca | null;
  /** Tiempo (curso); 0 = sin tiempo. */
  curso: number;
  /** Tiempo 2+ aún sin marchar: cocina lo prepara cuando lo pidan. */
  en_espera: boolean;
};

export type KitchenOrder = {
  documento: typeof DOC;
  check_id: string;
  folio: string;
  mesa: string | null;
  tipo: string;
  meseros: string;
  estacion_id: string | null;
  estacion: string;
  reimpresion: boolean;
  hay_marcas: boolean;
  lineas: KitchenLine[];
  texto: string;
};

async function station_name(data: KirletDataClient, station_id: string | null): Promise<string> {
  if (!station_id) return "General";
  const st = await data.findOne("rest_station", { id: station_id });
  if (!st) throw rule_error("estacion_no_encontrada", "La estación no existe", 404);
  return String(st.name);
}

async function build_order(data: KirletDataClient, check_id: string, station_id: string | null): Promise<{ order: KitchenOrder; lines: DomainRow[] }> {
  const check = await get_check(data, check_id);
  const name = await station_name(data, station_id);
  const key = station_key(station_id);
  const all = await data.findMany("rest_check_line", { where: { check_id }, limit: 5000 });
  const mine = all.filter((l) => station_key(l.station_id as string | null) === key).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const mods = await data.findMany("rest_line_modifier", { limit: 20000 });
  const table = check.table_id ? await data.findOne("rest_table", { id: String(check.table_id) }) : null;
  const logs = await data.findMany("rest_print_log", { where: { check_id, documento: DOC }, limit: 5000 });
  const reimpresion = logs.some((l) => station_key(l.station_id as string | null) === key);
  const out: KitchenLine[] = [];
  const touched: DomainRow[] = [];
  for (const l of mine) {
    const m = mods_text(mods.filter((x) => x.line_id === l.id));
    const snaps = (l.last_printed_snapshot ?? {}) as Record<string, LineSnapshot>;
    const snap = snaps[key] ?? null;
    const marca = mark_of(l, snap, m);
    if (marca === "OMITIR") continue;
    out.push({
      line_id: String(l.id),
      producto: String(l.product_name ?? l.product_id),
      cantidad: Number(l.cantidad),
      cantidad_anterior: marca === "CAMBIO" && snap ? Number(snap.cantidad) : null,
      notas: String(l.notas ?? ""),
      modificadores: m,
      comensal: Number(l.comensal ?? 0),
      marca,
      curso: Number(l.curso ?? 0),
      en_espera: l.estado_linea !== "cancelado" && !curso_marchado(check, Number(l.curso ?? 0)),
    });
    touched.push(l);
  }
  const meseros = (await active_waiters(data, check_id)).map((w) => String(w.employee_name || w.employee_id)).join(", ");
  const order: KitchenOrder = {
    documento: DOC,
    check_id,
    folio: String(check.folio),
    mesa: table ? String(table.name) : null,
    tipo: String(check.tipo),
    meseros,
    estacion_id: station_id,
    estacion: name,
    reimpresion,
    hay_marcas: out.some((x) => x.marca),
    lineas: out,
    texto: "",
  };
  order.texto = kitchen_text(order);
  return { order, lines: touched };
}

/** Texto plano de la orden de cocina (sin precios). Las plantillas ESC/POS son de otro módulo. */
export function kitchen_text(o: Omit<KitchenOrder, "texto">): string {
  const rows = [`ORDEN DE COCINA${o.reimpresion ? " (REIMPRESIÓN)" : ""} · ${o.estacion}`, `Cuenta ${o.folio}${o.mesa ? ` · Mesa ${o.mesa}` : ` · ${o.tipo.replace("_", " ")}`}`];
  if (o.meseros) rows.push(`Mesero(s): ${o.meseros}`);
  for (const l of o.lineas) {
    const tag = l.marca ? `[${l.marca}] ` : "";
    const qty = l.cantidad_anterior !== null ? `${l.cantidad_anterior}→${l.cantidad}` : String(l.cantidad);
    const curso = l.curso ? `T${l.curso}${l.en_espera ? " ESPERAR" : ""} · ` : "";
    rows.push(`${tag}${curso}${qty} x ${l.producto}${l.comensal ? ` (comensal ${l.comensal})` : ""}`);
    if (l.modificadores) rows.push(`   + ${l.modificadores}`);
    if (l.notas) rows.push(`   * ${l.notas}`);
  }
  return rows.join("\n");
}

/** Vista previa: no escribe nada. */
export async function preview_order(data: KirletDataClient, check_id: string, station_id: string | null): Promise<KitchenOrder> {
  return (await build_order(data, check_id, station_id)).order;
}

/**
 * Imprimir / reimprimir (manual): marca lo impreso por estación, deja renglón en
 * `rest_print_log` y en la bitácora de la comanda y de cada línea marcada.
 */
export async function print_order(data: KirletDataClient, actor: string | null, check_id: string, station_id: string | null): Promise<KitchenOrder> {
  const { order, lines } = await build_order(data, check_id, station_id);
  if (!order.lineas.length) throw rule_error("nada_que_imprimir", "No hay platillos confirmados para esta estación");
  const key = station_key(station_id);
  const ts = now_iso();
  const mods = await data.findMany("rest_line_modifier", { limit: 20000 });
  for (const l of lines) {
    const snaps = { ...((l.last_printed_snapshot ?? {}) as Record<string, LineSnapshot>) };
    snaps[key] = {
      cantidad: Number(l.cantidad),
      notas: String(l.notas ?? ""),
      mods: mods_text(mods.filter((x) => x.line_id === l.id)),
      estado: String(l.estado_linea) === "cancelado" ? "cancelado" : "activo",
      impreso_en: ts,
    };
    await data.update("rest_check_line", { id: String(l.id) }, { last_printed_snapshot: snaps, updated_at: ts });
  }
  await data.insert("rest_print_log", {
    ...(await marca_de_cuenta(data, check_id)),
    id: new_id("rprt"),
    check_id,
    documento: DOC,
    station_id,
    usuario: actor,
    reimpresion: order.reimpresion,
    snapshot: order.lineas,
    impreso_en: ts,
    created_by: actor,
    updated_by: actor,
    created_at: ts,
    updated_at: ts,
  });
  await audit(data, {
    check_id,
    accion: "imprimir",
    usuario: actor,
    despues: { documento: DOC, estacion: order.estacion, reimpresion: order.reimpresion, nuevos: count(order, "NUEVO"), cambios: count(order, "CAMBIO"), cancelados: count(order, "CANCELADO") },
  });
  for (const l of order.lineas.filter((x) => x.marca)) {
    await audit(data, { check_id, line_id: l.line_id, accion: "imprimir", usuario: actor, despues: { estacion: order.estacion, marca: l.marca, cantidad: l.cantidad } });
  }
  return order;
}

function count(o: KitchenOrder, m: Marca): number {
  return o.lineas.filter((l) => l.marca === m).length;
}

/** Estaciones y cuántas marcas pendientes de imprimir tiene la comanda en cada una. */
export async function print_status(data: KirletDataClient, check_id: string): Promise<Array<{ estacion_id: string | null; estacion: string; pendientes: number; reimpresion: boolean }>> {
  const stations = await data.findMany("rest_station", { limit: 500 });
  const lines = await data.findMany("rest_check_line", { where: { check_id }, limit: 5000 });
  const keys = new Set(lines.map((l) => station_key(l.station_id as string | null)));
  const out = [];
  for (const k of keys) {
    const id = k === NO_STATION ? null : k;
    if (id && !stations.find((s) => s.id === id)) continue;
    const o = await preview_order(data, check_id, id);
    out.push({ estacion_id: id, estacion: o.estacion, pendientes: o.lineas.filter((l) => l.marca).length, reimpresion: o.reimpresion });
  }
  return out;
}

// ── KDS básico (plan §5): estado por línea ──────────────────────────────────────

export type KdsRow = {
  id: string;
  check_id: string;
  folio: string;
  mesa: string | null;
  product_id: string;
  producto: string;
  cantidad: number;
  notas: string;
  modificadores: string;
  estacion: string;
  estado_linea: string;
  aviso: string;
  minutos: number;
  curso: number;
  station_id: string | null;
};

const KDS_ESTADOS = ["pendiente", "en_preparacion", "listo"];

export async function kds_rows(data: KirletDataClient, opts: { station_id?: string; branch_id?: string } = {}): Promise<KdsRow[]> {
  const settings = await effective_settings(data, opts.branch_id ?? "");
  if (settings.cocina_usa_sistema === "papel") return [];
  const checks = (await data.findMany("rest_check", { where: { estado_cuenta: { in: ["ocupada", "por_cobrar"] } }, limit: 5000 })).filter((c) => !opts.branch_id || !c.branch_id || c.branch_id === opts.branch_id);
  const by_id = new Map(checks.map((c) => [String(c.id), c]));
  const stations = new Map((await data.findMany("rest_station", { limit: 500 })).map((s) => [String(s.id), String(s.name)]));
  const tables = new Map((await data.findMany("rest_table", { limit: 5000 })).map((t) => [String(t.id), String(t.name)]));
  const mods = await data.findMany("rest_line_modifier", { limit: 20000 });
  const lines = await data.findMany("rest_check_line", { limit: 20000 });
  const now = Date.now();
  const rows: KdsRow[] = [];
  for (const l of lines) {
    const c = by_id.get(String(l.check_id));
    if (!c) continue;
    if (opts.station_id && station_key(l.station_id as string | null) !== station_key(opts.station_id)) continue;
    const cancelled_pending = l.estado_linea === "cancelado" && l.cambio_pendiente === true;
    if (!KDS_ESTADOS.includes(String(l.estado_linea)) && !cancelled_pending) continue;
    // Tiempo 2+ sin marchar: lo ve el expeditor («en espera»), no la estación.
    if (!cancelled_pending && !curso_marchado(c, Number(l.curso ?? 0))) continue;
    const since = Date.parse(String(l.marchada_en ?? l.confirmada_en ?? l.created_at));
    rows.push({
      id: String(l.id),
      check_id: String(l.check_id),
      folio: String(c.folio),
      mesa: c.table_id ? (tables.get(String(c.table_id)) ?? null) : null,
      product_id: String(l.product_id ?? ""),
      producto: String(l.product_name ?? l.product_id),
      cantidad: Number(l.cantidad),
      notas: String(l.notas ?? ""),
      modificadores: mods_text(mods.filter((x) => x.line_id === l.id)),
      estacion: l.station_id ? (stations.get(String(l.station_id)) ?? "") : "General",
      estado_linea: String(l.estado_linea),
      aviso: cancelled_pending ? "CANCELADO" : l.cambio_pendiente ? "CAMBIO" : "",
      minutos: Number.isFinite(since) ? Math.max(0, Math.floor((now - since) / 60000)) : 0,
      curso: Number(l.curso ?? 0),
      station_id: l.station_id ? String(l.station_id) : null,
    });
  }
  return rows.sort((a, b) => b.minutos - a.minutos);
}

/** Cocina atiende una línea cancelada: la quita de la pantalla. */
export async function kds_dismiss_cancelled(data: KirletDataClient, actor: string | null, line_id: string): Promise<DomainRow> {
  const line = await data.findOne("rest_check_line", { id: line_id });
  if (!line) throw rule_error("linea_no_encontrada", "La línea no existe", 404);
  if (line.estado_linea !== "cancelado") throw rule_error("linea_no_cancelada", "Solo se descarta una línea cancelada");
  return (await data.update("rest_check_line", { id: line_id }, { cambio_pendiente: false, updated_by: actor, updated_at: now_iso() })) ?? line;
}

// ── Menú táctil por categorías ──────────────────────────────────────────────────

const PALETTE = ["#e4572e", "#17bebb", "#ffc914", "#76b041", "#6a4c93", "#1982c4", "#ff924c", "#8ac926"];

export function category_color(name: string): string {
  let h = 0;
  for (const ch of name.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length]!;
}

export type MenuCategory = { nombre: string; color: string; imagen: string | null; platillos: MenuItem[] };

export async function touch_menu(branch_id = "", data?: KirletDataClient): Promise<MenuCategory[]> {
  const items = await load_menu(branch_id, data);
  const by = new Map<string, MenuItem[]>();
  for (const i of items) by.set(i.category, [...(by.get(i.category) ?? []), i]);
  return [...by.entries()]
    .sort(([a], [b]) => a.localeCompare(b, "es"))
    .map(([nombre, platillos]) => ({
      nombre,
      color: category_color(nombre),
      imagen: platillos.find((p) => p.image)?.image ?? null,
      platillos: platillos.sort((a, b) => a.name.localeCompare(b.name, "es")),
    }));
}
