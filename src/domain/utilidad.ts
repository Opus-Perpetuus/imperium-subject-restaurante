import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { rule_error } from "./errors.ts";
import { load_menu } from "./menu.ts";
import { local_stamp, period_key, type Periodo } from "./reportes.ts";

/**
 * Reportes de utilidad (fase 2, #499): ventas − costo de receta (recetas de Marketo: insumos × merma ÷ rendimiento)
 * por platillo, categoría o sucursal. Los platillos sin receta cuentan con costo 0 y se marcan.
 */

export type EjeUtilidad = "platillo" | "categoria" | "sucursal" | "total";
export type UtilidadInput = { periodo?: string; por?: string; desde?: string; hasta?: string; branch_id?: string; tz?: string };

type Fila = { periodo: string; clave: string; nombre: string; cantidad: number; ventas_cents: number; costo_cents: number; utilidad_cents: number; margen_pct: number | null; sin_receta: boolean };

/** Costo por porción de cada platillo con receta activa. */
export async function costos_por_porcion(data: KirletDataClient): Promise<Map<string, number>> {
  const recipes = (await data.findMany("rest_recipe", { limit: 5000 })).filter((r) => r.is_active !== false);
  const lines = await data.findMany("rest_recipe_line", { limit: 50000 });
  const by_recipe = new Map<string, DomainRow[]>();
  for (const l of lines) by_recipe.set(String(l.recipe_id), [...(by_recipe.get(String(l.recipe_id)) ?? []), l]);
  const out = new Map<string, number>();
  for (const r of recipes) {
    const total = (by_recipe.get(String(r.id)) ?? []).reduce((s, l) => s + Number(l.cantidad) * (1 + Number(l.merma_pct ?? 0) / 100) * Number(l.costo_unitario_cents ?? 0), 0);
    const rend = Number(r.rendimiento) > 0 ? Number(r.rendimiento) : 1;
    out.set(String(r.product_id), total / rend);
  }
  return out;
}

export async function utilidad(data: KirletDataClient, input: UtilidadInput) {
  const periodo = (input.periodo ?? "dia") as Periodo;
  const por = (input.por ?? "platillo") as EjeUtilidad;
  if (!["dia", "mes", "anio"].includes(periodo)) throw rule_error("periodo_invalido", "Periodo: dia, mes o anio", 400);
  if (!["platillo", "categoria", "sucursal", "total"].includes(por)) throw rule_error("eje_invalido", "Agrupar por: platillo, categoria, sucursal o total", 400);
  const tz = input.tz || "America/Mexico_City";
  const in_range = (stamp: string) => (!input.desde || stamp.slice(0, 10) >= input.desde) && (!input.hasta || stamp.slice(0, 10) <= input.hasta);
  const branch = input.branch_id ?? "";
  const costo_de = await costos_por_porcion(data);
  const cat_of = new Map((await load_menu(branch, data).catch(() => [])).map((m) => [m.id, m.category]));
  const sucursales = new Map((await data.findMany("rest_branch", { limit: 1000 })).map((b) => [String(b.id), String(b.name)]));
  const checks = (await data.findMany("rest_check", { where: { estado_cuenta: "pagada" }, limit: 100000 })).filter((c) => !branch || String(c.branch_id ?? "") === branch);
  const acc = new Map<string, Fila & { _sin: number }>();
  let gastos = 0;
  const ses_ids = new Set<string>();
  for (const c of checks) {
    const stamp = local_stamp(String(c.cerrada_en ?? ""), tz);
    if (!stamp || !in_range(stamp)) continue;
    const pk = period_key(stamp, periodo);
    const lines = (await data.findMany("rest_check_line", { where: { check_id: String(c.id) }, limit: 5000 })).filter((l) => l.estado_linea !== "borrador" && l.estado_linea !== "cancelado");
    for (const l of lines) {
      const pid = String(l.product_id);
      const venta = Math.round(Number(l.cantidad) * Number(l.precio_cents));
      const tiene = costo_de.has(pid);
      const costo = Math.round(Number(l.cantidad) * (costo_de.get(pid) ?? 0));
      const [clave, nombre] =
        por === "platillo" ? [pid, String(l.product_name ?? pid)] : por === "categoria" ? [cat_of.get(pid) ?? "Sin categoría", cat_of.get(pid) ?? "Sin categoría"] : por === "sucursal" ? [String(c.branch_id ?? ""), sucursales.get(String(c.branch_id ?? "")) ?? (String(c.branch_id ?? "") || "Principal")] : ["total", "Total"];
      const k = `${pk}|${clave}`;
      const f = acc.get(k) ?? { periodo: pk, clave, nombre, cantidad: 0, ventas_cents: 0, costo_cents: 0, utilidad_cents: 0, margen_pct: null, sin_receta: false, _sin: 0 };
      f.cantidad += Number(l.cantidad);
      f.ventas_cents += venta;
      f.costo_cents += costo;
      if (!tiene) {
        f._sin += venta;
        f.sin_receta = true;
      }
      acc.set(k, f);
    }
    if (c.pos_session_id) ses_ids.add(String(c.pos_session_id));
  }
  const filas = [...acc.values()].map(({ _sin, ...f }) => {
    const utilidad_cents = f.ventas_cents - f.costo_cents;
    return { ...f, utilidad_cents, margen_pct: f.ventas_cents > 0 ? Math.round((utilidad_cents / f.ventas_cents) * 1000) / 10 : null, ventas_sin_receta_cents: _sin };
  });
  filas.sort((a, b) => a.periodo.localeCompare(b.periodo) || b.utilidad_cents - a.utilidad_cents || a.nombre.localeCompare(b.nombre));
  // Gastos de caja (salidas) del mismo rango, como dato aparte para ver la utilidad operativa.
  const movs = await data.findMany("rest_cash_movement", { limit: 100000 });
  const sesiones = new Map((await data.findMany("rest_cash_session", { limit: 100000 })).map((s) => [String(s.id), s]));
  for (const m of movs) {
    if (m.tipo !== "salida") continue;
    const ses = sesiones.get(String(m.session_id));
    if (branch && String(ses?.branch_id ?? "") !== branch) continue;
    const stamp = local_stamp(String(m.hecho_en ?? ""), tz);
    if (stamp && in_range(stamp)) gastos += Number(m.monto_cents);
  }
  const ventas = filas.reduce((s, f) => s + f.ventas_cents, 0);
  const costo = filas.reduce((s, f) => s + f.costo_cents, 0);
  const sin_receta = filas.reduce((s, f) => s + f.ventas_sin_receta_cents, 0);
  return {
    periodo,
    por,
    zona_horaria: tz,
    filas,
    total: {
      cantidad: filas.reduce((s, f) => s + f.cantidad, 0),
      ventas_cents: ventas,
      costo_cents: costo,
      utilidad_cents: ventas - costo,
      margen_pct: ventas > 0 ? Math.round(((ventas - costo) / ventas) * 1000) / 10 : null,
      ventas_sin_receta_cents: sin_receta,
      gastos_caja_cents: gastos,
      utilidad_operativa_cents: ventas - costo - gastos,
    },
    aviso: sin_receta > 0 ? "Hay ventas de platillos sin receta: su costo cuenta como 0, captura la receta para ver la utilidad real" : null,
  };
}
