import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { rule_error } from "./errors.ts";
import { load_menu } from "./menu.ts";

/** Reportes día/mes/año por platillo, categoría, mesero y forma de pago (#497 req. 9). */

export type Periodo = "dia" | "mes" | "anio";
export type Eje = "platillo" | "categoria" | "mesero" | "forma";
const TZ = "America/Mexico_City";

/** Fecha local del negocio («YYYY-MM-DD HH:mm:ss») de un instante ISO; evita mover cenas a otro día por UTC. */
export function local_stamp(iso: string, tz = TZ): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("sv-SE", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(d);
}

export function period_key(stamp: string, periodo: Periodo): string {
  return periodo === "dia" ? stamp.slice(0, 10) : periodo === "mes" ? stamp.slice(0, 7) : stamp.slice(0, 4);
}

type Fila = { periodo: string; clave: string; nombre: string; cantidad: number; ventas_cents: number; propinas_cents: number };

export type ReporteInput = { periodo?: string; por?: string; desde?: string; hasta?: string; branch_id?: string; tz?: string };

export async function reporte(data: KirletDataClient, input: ReporteInput) {
  const periodo = (input.periodo ?? "dia") as Periodo;
  const por = (input.por ?? "platillo") as Eje;
  if (!["dia", "mes", "anio"].includes(periodo)) throw rule_error("periodo_invalido", "Periodo: dia, mes o anio", 400);
  if (!["platillo", "categoria", "mesero", "forma"].includes(por)) throw rule_error("eje_invalido", "Agrupar por: platillo, categoria, mesero o forma", 400);
  const tz = input.tz || TZ;
  const branch = input.branch_id ?? "";
  const in_range = (stamp: string) => (!input.desde || stamp.slice(0, 10) >= input.desde) && (!input.hasta || stamp.slice(0, 10) <= input.hasta);
  const checks = (await data.findMany("rest_check", { where: { estado_cuenta: "pagada" }, limit: 100000 })).filter((c) => !branch || String(c.branch_id ?? "") === branch);
  const cat_of = new Map((await load_menu(branch, data).catch(() => [])).map((m) => [m.id, m.category]));
  const acc = new Map<string, Fila>();
  const add = (periodo_key: string, clave: string, nombre: string, cantidad: number, ventas: number, propinas: number) => {
    const k = `${periodo_key}|${clave}`;
    const f = acc.get(k) ?? { periodo: periodo_key, clave, nombre, cantidad: 0, ventas_cents: 0, propinas_cents: 0 };
    f.cantidad += cantidad;
    f.ventas_cents += ventas;
    f.propinas_cents += propinas;
    acc.set(k, f);
  };
  for (const c of checks) {
    const stamp = local_stamp(String(c.cerrada_en ?? ""), tz);
    if (!stamp || !in_range(stamp)) continue;
    const pk = period_key(stamp, periodo);
    const id = String(c.id);
    const pays = (await data.findMany("rest_payment", { where: { check_id: id }, limit: 5000 })).filter((p) => (p.estado ?? "valida") === "valida");
    if (por === "forma") {
      for (const p of pays) add(pk, String(p.forma), String(p.forma), 1, Number(p.monto_cents), Number(p.propina_cents ?? 0));
      continue;
    }
    const lines = (await data.findMany("rest_check_line", { where: { check_id: id }, limit: 5000 })).filter((l) => l.estado_linea !== "borrador" && l.estado_linea !== "cancelado");
    if (por === "platillo" || por === "categoria") {
      for (const l of lines) {
        const venta = Math.round(Number(l.cantidad) * Number(l.precio_cents));
        if (por === "platillo") add(pk, String(l.product_id), String(l.product_name ?? l.product_id), Number(l.cantidad), venta, 0);
        else {
          const cat = cat_of.get(String(l.product_id)) ?? "Sin categoría";
          add(pk, cat, cat, Number(l.cantidad), venta, 0);
        }
      }
      continue;
    }
    // mesero: ventas en partes iguales entre los meseros de la cuenta; propina al mesero indicado en el pago o en partes iguales.
    const ws = (await data.findMany("rest_check_waiter", { where: { check_id: id }, limit: 100 })) as DomainRow[];
    const names = new Map(ws.map((w) => [String(w.employee_id), String(w.employee_name ?? w.employee_id)]));
    const heads = names.size > 0 ? [...names.keys()] : ["sin_mesero"];
    if (heads[0] === "sin_mesero") names.set("sin_mesero", "Sin mesero");
    const venta = lines.reduce((s, l) => s + Math.round(Number(l.cantidad) * Number(l.precio_cents)), 0);
    const share = (total: number) => {
      const base = Math.floor(total / heads.length);
      return heads.map((_, i) => base + (i < total - base * heads.length ? 1 : 0));
    };
    const ventas = share(venta);
    const propinas = heads.map(() => 0);
    for (const p of pays) {
      const tip = Number(p.propina_cents ?? 0);
      const idx = p.waiter_id ? heads.indexOf(String(p.waiter_id)) : -1;
      if (idx >= 0) propinas[idx]! += tip;
      else share(tip).forEach((v, i) => (propinas[i]! += v));
    }
    heads.forEach((h, i) => add(pk, h, names.get(h) ?? h, 1, ventas[i]!, propinas[i]!));
  }
  const filas = [...acc.values()].sort((a, b) => a.periodo.localeCompare(b.periodo) || b.ventas_cents - a.ventas_cents || a.nombre.localeCompare(b.nombre));
  return {
    periodo,
    por,
    zona_horaria: tz,
    filas,
    total: { cantidad: filas.reduce((s, f) => s + f.cantidad, 0), ventas_cents: filas.reduce((s, f) => s + f.ventas_cents, 0), propinas_cents: filas.reduce((s, f) => s + f.propinas_cents, 0) },
  };
}
