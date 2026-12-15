import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { audit } from "./audit.ts";
import { rule_error } from "./errors.ts";
import { local_stamp } from "./reportes.ts";
import { effective_settings } from "./settings.ts";

/**
 * Reparto de propinas (fase 2, #499). Reglas:
 *  - directa: cada mesero se queda con lo que le pagaron (o su parte si el pago no indica mesero);
 *  - partes_iguales: todo se junta y se reparte parejo entre los meseros que atendieron;
 *  - por_ventas: todo se junta y se reparte según lo que vendió cada mesero.
 * Antes se aparta `pool_pct` % para el personal de apoyo (cocina, barra, ayudantes), en partes iguales.
 * Nunca se pierde ni se inventa un centavo y una propina no se reparte dos veces.
 */

export const REGLAS_PROPINA = ["directa", "partes_iguales", "por_ventas"] as const;
export type ReglaPropina = (typeof REGLAS_PROPINA)[number];

export type RepartoInput = {
  desde?: string;
  hasta?: string;
  branch_id?: string;
  regla?: string;
  pool_pct?: number;
  /** Personal de apoyo que comparte el fondo común. */
  apoyo?: Array<{ employee_id: string; employee_name?: string }>;
  tz?: string;
};

export type FilaReparto = { employee_id: string; nombre: string; rol: "mesero" | "apoyo"; ventas_cents: number; propina_directa_cents: number; propina_cents: number };

/** Reparte `total` en proporción a `pesos` con el método del mayor residuo; la suma es exactamente `total`. */
export function reparto_proporcional(total: number, pesos: number[]): number[] {
  const suma = pesos.reduce((s, p) => s + p, 0);
  if (pesos.length === 0) return [];
  if (suma <= 0) {
    const base = Math.floor(total / pesos.length);
    const rest = total - base * pesos.length;
    return pesos.map((_, i) => base + (i < rest ? 1 : 0));
  }
  const exact = pesos.map((p) => (total * p) / suma);
  const out = exact.map((x) => Math.floor(x));
  let faltan = total - out.reduce((s, v) => s + v, 0);
  const order = exact.map((x, i) => ({ i, frac: x - Math.floor(x) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; faltan > 0; k = (k + 1) % order.length, faltan--) out[order[k]!.i]! += 1;
  return out;
}

async function repartidos(data: KirletDataClient): Promise<Set<string>> {
  const rows = await data.findMany("rest_tip_payout", { limit: 10000 });
  return new Set(rows.flatMap((r) => (Array.isArray(r.payment_ids) ? (r.payment_ids as string[]) : [])));
}

export async function calcular_reparto(data: KirletDataClient, input: RepartoInput) {
  const s = await effective_settings(data, input.branch_id ?? "");
  const regla = (input.regla ?? String(s.propinas_reparto_regla ?? "directa")) as ReglaPropina;
  if (!REGLAS_PROPINA.includes(regla)) throw rule_error("regla_invalida", "Regla: directa, partes_iguales o por_ventas", 400);
  const pool_pct = input.pool_pct ?? Number(s.propinas_pool_pct ?? 0);
  if (!Number.isInteger(pool_pct) || pool_pct < 0 || pool_pct > 100) throw rule_error("pool_invalido", "El fondo común es un porcentaje entero de 0 a 100", 400);
  const apoyo = input.apoyo ?? [];
  if (pool_pct > 0 && apoyo.length === 0) throw rule_error("apoyo_requerido", "Indica al personal de apoyo que recibe el fondo común", 400);
  const tz = input.tz || "America/Mexico_City";
  const in_range = (stamp: string) => (!input.desde || stamp.slice(0, 10) >= input.desde) && (!input.hasta || stamp.slice(0, 10) <= input.hasta);
  const ya = await repartidos(data);
  const checks = (await data.findMany("rest_check", { where: { estado_cuenta: "pagada" }, limit: 100000 })).filter((c) => !input.branch_id || String(c.branch_id ?? "") === input.branch_id);

  const mesero = new Map<string, { nombre: string; ventas: number; directa: number }>();
  const payment_ids: string[] = [];
  let cuentas = 0;
  let total = 0;
  const get = (id: string, nombre: string) => {
    const m = mesero.get(id) ?? { nombre, ventas: 0, directa: 0 };
    mesero.set(id, m);
    return m;
  };
  for (const c of checks) {
    const stamp = local_stamp(String(c.cerrada_en ?? ""), tz);
    if (!stamp || !in_range(stamp)) continue;
    const id = String(c.id);
    const pays = (await data.findMany("rest_payment", { where: { check_id: id }, limit: 5000 })).filter((p) => (p.estado ?? "valida") === "valida" && Number(p.propina_cents ?? 0) > 0 && !ya.has(String(p.id)));
    if (pays.length === 0) continue;
    cuentas++;
    const ws = (await data.findMany("rest_check_waiter", { where: { check_id: id }, limit: 100 })) as DomainRow[];
    const names = new Map(ws.map((w) => [String(w.employee_id), String(w.employee_name ?? w.employee_id)]));
    const heads = names.size > 0 ? [...names.keys()] : ["sin_mesero"];
    if (heads[0] === "sin_mesero") names.set("sin_mesero", "Sin mesero asignado");
    const lines = (await data.findMany("rest_check_line", { where: { check_id: id }, limit: 5000 })).filter((l) => l.estado_linea !== "borrador" && l.estado_linea !== "cancelado");
    const venta = lines.reduce((sum, l) => sum + Math.round(Number(l.cantidad) * Number(l.precio_cents)), 0);
    reparto_proporcional(venta, heads.map(() => 1)).forEach((v, i) => (get(heads[i]!, names.get(heads[i]!)!).ventas += v));
    for (const p of pays) {
      const tip = Number(p.propina_cents);
      total += tip;
      payment_ids.push(String(p.id));
      if (p.waiter_id && heads.includes(String(p.waiter_id))) get(String(p.waiter_id), names.get(String(p.waiter_id))!).directa += tip;
      else reparto_proporcional(tip, heads.map(() => 1)).forEach((v, i) => (get(heads[i]!, names.get(heads[i]!)!).directa += v));
    }
  }
  const pool = Math.floor((total * pool_pct) / 100);
  const neto = total - pool;
  const ids = [...mesero.keys()];
  let tocan: number[];
  if (regla === "directa") {
    // Cada quien conserva lo suyo; el fondo común sale de cada uno en proporción a su propina directa.
    const quita = reparto_proporcional(pool, ids.map((i) => mesero.get(i)!.directa));
    tocan = ids.map((i, k) => mesero.get(i)!.directa - quita[k]!);
  } else if (regla === "partes_iguales") tocan = reparto_proporcional(neto, ids.map(() => 1));
  else tocan = reparto_proporcional(neto, ids.map((i) => mesero.get(i)!.ventas));
  const filas: FilaReparto[] = ids.map((i, k) => ({ employee_id: i, nombre: mesero.get(i)!.nombre, rol: "mesero", ventas_cents: mesero.get(i)!.ventas, propina_directa_cents: mesero.get(i)!.directa, propina_cents: tocan[k]! }));
  const apoyo_partes = reparto_proporcional(pool, apoyo.map(() => 1));
  apoyo.forEach((a, k) => filas.push({ employee_id: a.employee_id, nombre: a.employee_name ?? a.employee_id, rol: "apoyo", ventas_cents: 0, propina_directa_cents: 0, propina_cents: apoyo_partes[k]! }));
  filas.sort((a, b) => b.propina_cents - a.propina_cents || a.nombre.localeCompare(b.nombre));
  return { regla, pool_pct, desde: input.desde ?? null, hasta: input.hasta ?? null, branch_id: input.branch_id ?? "", zona_horaria: tz, cuentas, total_cents: total, fondo_comun_cents: pool, filas, payment_ids };
}

/** Confirma el reparto: guarda el pago de propinas y marca esos cobros como repartidos. */
export async function repartir(data: KirletDataClient, actor: string | null, input: RepartoInput & { notas?: string }) {
  const r = await calcular_reparto(data, input);
  if (r.total_cents <= 0) throw rule_error("sin_propinas", "No hay propinas por repartir en ese periodo");
  const ts = now_iso();
  const row = await data.insert("rest_tip_payout", {
    id: new_id("rtip"),
    branch_id: input.branch_id ?? "",
    desde: input.desde ?? null,
    hasta: input.hasta ?? null,
    regla: r.regla,
    pool_pct: r.pool_pct,
    total_cents: r.total_cents,
    cuentas: r.cuentas,
    filas: r.filas,
    payment_ids: r.payment_ids,
    pagado_en: ts,
    notas: input.notas ?? null,
    created_by: actor,
    updated_by: actor,
    created_at: ts,
    updated_at: ts,
  });
  await audit(data, { accion: "propinas", usuario: actor, motivo: `Reparto ${r.regla} ${input.desde ?? ""}..${input.hasta ?? ""}`, despues: { reparto: row.id, total_cents: r.total_cents, personas: r.filas.length } });
  return { id: String(row.id), ...r, payment_ids: undefined };
}
