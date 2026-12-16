import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { now_iso } from "@opus-perpetuus/imperium-core-kit";
import { audit } from "./audit.ts";
import { active_waiters, clamp_curso, curso_marchado, get_open_check, recompute_check, set_line_state } from "./checks.ts";
import { rule_error } from "./errors.ts";

// ── KDS fase 2 (plan §5 y §13): avanzar por línea, tiempos, expeditor y «todo el día» ──

const ABIERTA = ["ocupada", "por_cobrar"];
const EN_COCINA = ["pendiente", "en_preparacion", "listo"];
const NEXT: Record<string, string> = { pendiente: "en_preparacion", en_preparacion: "listo", listo: "entregado" };

/** Un toque en el KDS: pendiente → en preparación → listo → entregado. */
export async function avanzar_linea(data: KirletDataClient, actor: string | null, line_id: string): Promise<DomainRow> {
  const line = await data.findOne("rest_check_line", { id: line_id });
  if (!line) throw rule_error("linea_no_encontrada", "La línea no existe", 404);
  const next = NEXT[String(line.estado_linea)];
  if (!next) throw rule_error("transicion_invalida", `La línea en ${line.estado_linea} ya no avanza`);
  return set_line_state(data, actor, line_id, next);
}

function fired_of(check: DomainRow): number[] {
  return Array.isArray(check.cursos_marchados) ? (check.cursos_marchados as unknown[]).map(Number) : [];
}

/** Tiempos 2+ con platillos confirmados que aún esperan. */
export function cursos_en_espera(check: DomainRow, lines: DomainRow[]): number[] {
  const set = new Set<number>();
  for (const l of lines) {
    const c = Number(l.curso ?? 0);
    if (l.estado_linea === "borrador" || l.estado_linea === "cancelado") continue;
    if (!curso_marchado(check, c)) set.add(c);
  }
  return [...set].sort((a, b) => a - b);
}

/** «Marchar» un tiempo: cocina empieza a ver esos platillos (y los que se confirmen después en ese tiempo). */
export async function marchar_curso(data: KirletDataClient, actor: string | null, check_id: string, curso_in?: unknown): Promise<{ check_id: string; curso: number; lineas: number; cursos_marchados: number[] }> {
  const check = await get_open_check(data, check_id);
  const lines = await data.findMany("rest_check_line", { where: { check_id }, limit: 5000 });
  const waiting = cursos_en_espera(check, lines);
  const curso = curso_in === undefined || curso_in === null || curso_in === "" ? (waiting[0] ?? 0) : clamp_curso(curso_in);
  if (curso <= 1) throw rule_error("nada_que_marchar", waiting.length ? "Indica un tiempo de 2 en adelante" : "No hay tiempos en espera");
  const fired = fired_of(check);
  if (fired.includes(curso)) throw rule_error("curso_ya_marchado", `El tiempo ${curso} ya se marchó`);
  const ts = now_iso();
  const mine = lines.filter((l) => Number(l.curso ?? 0) === curso && l.estado_linea === "pendiente" && !l.marchada_en);
  for (const l of mine) await data.update("rest_check_line", { id: String(l.id) }, { marchada_en: ts, updated_by: actor, updated_at: ts });
  const cursos_marchados = [...fired, curso].sort((a, b) => a - b);
  await data.update("rest_check", { id: check_id }, { cursos_marchados, updated_by: actor, updated_at: ts });
  await audit(data, { check_id, accion: "marchar", usuario: actor, despues: { curso, lineas: mine.map((l) => l.id) } });
  await recompute_check(data, check_id);
  return { check_id, curso, lineas: mine.length, cursos_marchados };
}

/** Expeditor: entrega de una vez todo lo que está listo en la cuenta. */
export async function entregar_listos(data: KirletDataClient, actor: string | null, check_id: string): Promise<{ check_id: string; entregadas: number }> {
  await get_open_check(data, check_id);
  const ready = await data.findMany("rest_check_line", { where: { check_id, estado_linea: "listo" }, limit: 5000 });
  if (!ready.length) throw rule_error("nada_listo", "No hay platillos listos para entregar");
  for (const l of ready) await set_line_state(data, actor, String(l.id), "entregado");
  return { check_id, entregadas: ready.length };
}

export type ExpeditorRow = {
  id: string;
  check_id: string;
  folio: string;
  mesa: string;
  meseros: string;
  pendientes: number;
  en_preparacion: number;
  listos: number;
  entregados: number;
  en_espera: number;
  cursos_en_espera: string;
  siguiente_curso: number | null;
  estaciones: string;
  listo_para_servir: boolean;
  estado: string;
  minutos: number;
};

async function open_checks(data: KirletDataClient, branch_id?: string): Promise<DomainRow[]> {
  return (await data.findMany("rest_check", { where: { estado_cuenta: { in: ABIERTA } }, limit: 5000 })).filter((c) => !branch_id || !c.branch_id || c.branch_id === branch_id);
}

function minutes_since(iso: unknown, now: number): number {
  const t = Date.parse(String(iso ?? ""));
  return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / 60000)) : 0;
}

/** Una fila por cuenta con algo en cocina: cuánto falta por estación y qué tiempos esperan. */
export async function expeditor_rows(data: KirletDataClient, opts: { branch_id?: string } = {}): Promise<ExpeditorRow[]> {
  const checks = await open_checks(data, opts.branch_id);
  const tables = new Map((await data.findMany("rest_table", { limit: 5000 })).map((t) => [String(t.id), String(t.name)]));
  const stations = new Map((await data.findMany("rest_station", { limit: 500 })).map((s) => [String(s.id), String(s.name)]));
  const lines = await data.findMany("rest_check_line", { limit: 20000 });
  const now = Date.now();
  const out: ExpeditorRow[] = [];
  for (const c of checks) {
    const mine = lines.filter((l) => l.check_id === c.id && l.estado_linea !== "borrador" && l.estado_linea !== "cancelado");
    if (!mine.some((l) => EN_COCINA.includes(String(l.estado_linea)))) continue;
    const fired = mine.filter((l) => curso_marchado(c, Number(l.curso ?? 0)));
    const held = mine.filter((l) => !curso_marchado(c, Number(l.curso ?? 0)));
    const count = (st: string) => fired.filter((l) => l.estado_linea === st).length;
    const per_station = new Map<string, { done: number; total: number }>();
    for (const l of fired) {
      const name = l.station_id ? (stations.get(String(l.station_id)) ?? "Estación") : "General";
      const cur = per_station.get(name) ?? { done: 0, total: 0 };
      cur.total += 1;
      if (l.estado_linea === "listo" || l.estado_linea === "entregado") cur.done += 1;
      per_station.set(name, cur);
    }
    const waiting = cursos_en_espera(c, mine);
    const open_fired = fired.filter((l) => EN_COCINA.includes(String(l.estado_linea)));
    const listo_para_servir = open_fired.length > 0 && open_fired.every((l) => l.estado_linea === "listo");
    const oldest = open_fired.map((l) => String(l.marchada_en ?? l.confirmada_en ?? "")).filter(Boolean).sort()[0];
    const meseros = (await active_waiters(data, String(c.id))).map((w) => String(w.employee_name || w.employee_id)).join(", ");
    out.push({
      id: String(c.id),
      check_id: String(c.id),
      folio: String(c.folio),
      mesa: c.table_id ? (tables.get(String(c.table_id)) ?? "") : String(c.tipo ?? "").replace("_", " "),
      meseros,
      pendientes: count("pendiente"),
      en_preparacion: count("en_preparacion"),
      listos: count("listo"),
      entregados: count("entregado"),
      en_espera: held.length,
      cursos_en_espera: waiting.map((n) => `T${n}`).join(", "),
      siguiente_curso: waiting[0] ?? null,
      estaciones: [...per_station.entries()].map(([n, v]) => `${n} ${v.done}/${v.total}`).join(" · "),
      listo_para_servir,
      estado: listo_para_servir ? "Listo para servir" : open_fired.length ? "En cocina" : waiting.length ? "Esperando tiempo" : "Servido",
      minutos: oldest ? minutes_since(oldest, now) : 0,
    });
  }
  return out.sort((a, b) => Number(b.listo_para_servir) - Number(a.listo_para_servir) || b.minutos - a.minutos);
}

export type TodoElDiaRow = { id: string; product_id: string; producto: string; estacion: string; pendientes: number; en_preparacion: number; por_hacer: number; en_espera: number; cuentas: number };

/** «Todo el día» (all-day): cuánto hay que preparar de cada platillo, sumando todas las cuentas. */
export async function todo_el_dia(data: KirletDataClient, opts: { station_id?: string; branch_id?: string } = {}): Promise<TodoElDiaRow[]> {
  const checks = new Map((await open_checks(data, opts.branch_id)).map((c) => [String(c.id), c]));
  const stations = new Map((await data.findMany("rest_station", { limit: 500 })).map((s) => [String(s.id), String(s.name)]));
  const lines = await data.findMany("rest_check_line", { limit: 20000 });
  const mods = await data.findMany("rest_line_modifier", { limit: 20000 });
  const agg = new Map<string, TodoElDiaRow & { _cuentas: Set<string> }>();
  for (const l of lines) {
    const c = checks.get(String(l.check_id));
    if (!c) continue;
    const st = String(l.estado_linea);
    if (st !== "pendiente" && st !== "en_preparacion") continue;
    if (opts.station_id && String(l.station_id ?? "") !== opts.station_id) continue;
    const m = mods.filter((x) => x.line_id === l.id).map((x) => String(x.nombre)).sort().join(", ");
    const producto = `${String(l.product_name ?? l.product_id)}${m ? ` (${m})` : ""}`;
    const estacion = l.station_id ? (stations.get(String(l.station_id)) ?? "") : "General";
    const key = `${estacion}|${producto}`;
    const row = agg.get(key) ?? { id: key, product_id: String(l.product_id ?? ""), producto, estacion, pendientes: 0, en_preparacion: 0, por_hacer: 0, en_espera: 0, cuentas: 0, _cuentas: new Set<string>() };
    const qty = Number(l.cantidad);
    if (!curso_marchado(c, Number(l.curso ?? 0))) row.en_espera += qty;
    else if (st === "pendiente") row.pendientes += qty;
    else row.en_preparacion += qty;
    row.por_hacer = row.pendientes + row.en_preparacion;
    row._cuentas.add(String(c.id));
    row.cuentas = row._cuentas.size;
    agg.set(key, row);
  }
  return [...agg.values()]
    .map(({ _cuentas, ...r }) => r)
    .sort((a, b) => b.por_hacer - a.por_hacer || a.producto.localeCompare(b.producto, "es"));
}

/** Tiempos promedio (minutos) de lo entregado: marcha → listo y marcha → entregado, por estación. */
export async function tiempos_por_estacion(data: KirletDataClient): Promise<Array<{ id: string; estacion: string; platillos: number; min_preparacion: number; min_entrega: number }>> {
  const stations = new Map((await data.findMany("rest_station", { limit: 500 })).map((s) => [String(s.id), String(s.name)]));
  const lines = (await data.findMany("rest_check_line", { where: { estado_linea: "entregado" }, limit: 20000 })).filter((l) => l.listo_en || l.entregado_en);
  const agg = new Map<string, { n: number; prep: number; ent: number; n_prep: number }>();
  for (const l of lines) {
    const start = Date.parse(String(l.marchada_en ?? l.confirmada_en ?? ""));
    if (!Number.isFinite(start)) continue;
    const name = l.station_id ? (stations.get(String(l.station_id)) ?? "") : "General";
    const cur = agg.get(name) ?? { n: 0, prep: 0, ent: 0, n_prep: 0 };
    const listo = Date.parse(String(l.listo_en ?? ""));
    const ent = Date.parse(String(l.entregado_en ?? ""));
    if (Number.isFinite(listo)) {
      cur.prep += (listo - start) / 60000;
      cur.n_prep += 1;
    }
    if (Number.isFinite(ent)) {
      cur.ent += (ent - start) / 60000;
      cur.n += 1;
    }
    agg.set(name, cur);
  }
  return [...agg.entries()].map(([estacion, v]) => ({
    id: estacion,
    estacion,
    platillos: Math.max(v.n, v.n_prep),
    min_preparacion: v.n_prep ? Math.round(v.prep / v.n_prep) : 0,
    min_entrega: v.n ? Math.round(v.ent / v.n) : 0,
  }));
}
