import type { KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { rule_error } from "./errors.ts";
import { load_menu } from "./menu.ts";
import { local_stamp, period_key, type Periodo } from "./reportes.ts";
import { costos_por_porcion } from "./utilidad.ts";

/** Multi-sucursal avanzado (fase 3, #499): menú central con precio por sucursal y reportes consolidados. */

export type PrecioSucursal = { product_id: string; product_name?: string; precio_cents?: number | null; disponible?: boolean };

async function exige_sucursal(data: KirletDataClient, branch_id: string) {
  const b = await data.findOne("rest_branch", { id: branch_id });
  if (!b || b.is_active === false) throw rule_error("sucursal_no_encontrada", "La sucursal no existe o está inactiva", 404);
  return b;
}

/** Fija precio y disponibilidad de platillos en una sucursal (upsert); `precio_cents: null` vuelve al precio central. */
export async function fijar_precios(data: KirletDataClient, actor: string | null, branch_id: string, items: PrecioSucursal[]) {
  await exige_sucursal(data, branch_id);
  if (!Array.isArray(items) || items.length === 0) throw rule_error("items_requeridos", "Manda al menos un platillo", 400);
  const ts = now_iso();
  const out = [];
  for (const it of items) {
    if (!it.product_id) throw rule_error("producto_requerido", "Cada platillo necesita product_id", 400);
    if (it.precio_cents !== undefined && it.precio_cents !== null && (!Number.isInteger(it.precio_cents) || it.precio_cents < 0)) throw rule_error("precio_invalido", `Precio inválido para ${it.product_id}`, 400);
    const prev = await data.findOne("rest_branch_menu", { branch_id, product_id: it.product_id });
    const patch = {
      product_name: it.product_name ?? prev?.product_name ?? null,
      precio_cents: it.precio_cents === undefined ? (prev?.precio_cents ?? null) : it.precio_cents,
      disponible: it.disponible ?? prev?.disponible ?? true,
      is_active: true,
      updated_by: actor,
      updated_at: ts,
    };
    out.push(prev ? ((await data.update("rest_branch_menu", { id: String(prev.id) }, patch)) ?? prev) : await data.insert("rest_branch_menu", { id: new_id("rbmn"), branch_id, product_id: it.product_id, ...patch, created_by: actor, created_at: ts }));
  }
  return out;
}

/** Copia a otras sucursales los precios y disponibilidad de una sucursal origen (menú central). */
export async function copiar_menu(data: KirletDataClient, actor: string | null, origen: string, destinos: string[]) {
  await exige_sucursal(data, origen);
  if (!Array.isArray(destinos) || destinos.length === 0) throw rule_error("destinos_requeridos", "Indica a qué sucursales copiar", 400);
  if (destinos.includes(origen)) throw rule_error("destino_invalido", "El origen no puede ser también destino", 400);
  const src = (await data.findMany("rest_branch_menu", { where: { branch_id: origen }, limit: 5000 })).filter((r) => r.is_active !== false);
  let copiados = 0;
  for (const d of destinos) {
    await exige_sucursal(data, d);
    await fijar_precios(data, actor, d, src.map((r) => ({ product_id: String(r.product_id), product_name: r.product_name ? String(r.product_name) : undefined, precio_cents: r.precio_cents === null ? null : Number(r.precio_cents), disponible: r.disponible !== false })));
    copiados += src.length;
  }
  return { sucursales: destinos.length, precios_copiados: copiados };
}

/** Menú de una sucursal con precio central y precio de sucursal lado a lado. */
export async function menu_sucursal(data: KirletDataClient, branch_id: string) {
  await exige_sucursal(data, branch_id);
  const central = await load_menu("", undefined).catch(() => []);
  const aplicado = new Map((await load_menu(branch_id, data).catch(() => [])).map((m) => [m.id, m]));
  return central.map((m) => {
    const a = aplicado.get(m.id);
    return { product_id: m.id, nombre: m.name, categoria: m.category, precio_central_cents: m.price_cents, precio_sucursal_cents: a ? a.price_cents : null, disponible: Boolean(a), distinto: Boolean(a) && a!.price_cents !== m.price_cents };
  });
}

export type ConsolidadoInput = { periodo?: string; desde?: string; hasta?: string; tz?: string; branch_ids?: string[] };

/** Ventas, tickets, propinas, costo y utilidad por sucursal y total de la cadena. */
export async function consolidado(data: KirletDataClient, input: ConsolidadoInput) {
  const periodo = (input.periodo ?? "dia") as Periodo;
  if (!["dia", "mes", "anio"].includes(periodo)) throw rule_error("periodo_invalido", "Periodo: dia, mes o anio", 400);
  const tz = input.tz || "America/Mexico_City";
  const in_range = (stamp: string) => (!input.desde || stamp.slice(0, 10) >= input.desde) && (!input.hasta || stamp.slice(0, 10) <= input.hasta);
  const nombres = new Map((await data.findMany("rest_branch", { limit: 1000 })).map((b) => [String(b.id), String(b.name)]));
  const costo_de = await costos_por_porcion(data);
  const checks = (await data.findMany("rest_check", { where: { estado_cuenta: "pagada" }, limit: 100000 })).filter((c) => !input.branch_ids?.length || input.branch_ids.includes(String(c.branch_id ?? "")));
  type Fila = { periodo: string; branch_id: string; sucursal: string; tickets: number; comensales: number; ventas_cents: number; costo_cents: number; utilidad_cents: number; propinas_cents: number; ticket_promedio_cents: number; formas: Record<string, number> };
  const acc = new Map<string, Fila>();
  for (const c of checks) {
    const stamp = local_stamp(String(c.cerrada_en ?? ""), tz);
    if (!stamp || !in_range(stamp)) continue;
    const pk = period_key(stamp, periodo);
    const bid = String(c.branch_id ?? "");
    const k = `${pk}|${bid}`;
    const f = acc.get(k) ?? { periodo: pk, branch_id: bid, sucursal: nombres.get(bid) ?? (bid || "Principal"), tickets: 0, comensales: 0, ventas_cents: 0, costo_cents: 0, utilidad_cents: 0, propinas_cents: 0, ticket_promedio_cents: 0, formas: {} };
    const lines = (await data.findMany("rest_check_line", { where: { check_id: String(c.id) }, limit: 5000 })).filter((l) => l.estado_linea !== "borrador" && l.estado_linea !== "cancelado");
    f.tickets += 1;
    f.comensales += Number(c.comensales ?? 0);
    for (const l of lines) {
      f.ventas_cents += Math.round(Number(l.cantidad) * Number(l.precio_cents));
      f.costo_cents += Math.round(Number(l.cantidad) * (costo_de.get(String(l.product_id)) ?? 0));
    }
    for (const p of (await data.findMany("rest_payment", { where: { check_id: String(c.id) }, limit: 5000 })).filter((x) => (x.estado ?? "valida") === "valida")) {
      f.propinas_cents += Number(p.propina_cents ?? 0);
      f.formas[String(p.forma)] = (f.formas[String(p.forma)] ?? 0) + Number(p.monto_cents);
    }
    acc.set(k, f);
  }
  const filas = [...acc.values()].map((f) => ({ ...f, utilidad_cents: f.ventas_cents - f.costo_cents, ticket_promedio_cents: f.tickets ? Math.round(f.ventas_cents / f.tickets) : 0 }));
  filas.sort((a, b) => a.periodo.localeCompare(b.periodo) || b.ventas_cents - a.ventas_cents || a.sucursal.localeCompare(b.sucursal));
  const sum = (key: "tickets" | "comensales" | "ventas_cents" | "costo_cents" | "propinas_cents") => filas.reduce((s, f) => s + f[key], 0);
  const ventas = sum("ventas_cents");
  const formas: Record<string, number> = {};
  for (const f of filas) for (const [k, v] of Object.entries(f.formas)) formas[k] = (formas[k] ?? 0) + v;
  return {
    periodo,
    zona_horaria: tz,
    filas: filas.map((f) => ({ ...f, participacion_pct: ventas > 0 ? Math.round((f.ventas_cents / ventas) * 1000) / 10 : 0 })),
    total: { tickets: sum("tickets"), comensales: sum("comensales"), ventas_cents: ventas, costo_cents: sum("costo_cents"), utilidad_cents: ventas - sum("costo_cents"), propinas_cents: sum("propinas_cents"), ticket_promedio_cents: sum("tickets") ? Math.round(ventas / sum("tickets")) : 0, formas },
  };
}
