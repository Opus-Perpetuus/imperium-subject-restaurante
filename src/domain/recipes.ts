import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { audit } from "./audit.ts";
import { rule_error } from "./errors.ts";
import { effective_settings } from "./settings.ts";

/** Recetas (plan §2.1.13): platillo → insumos de Almacén; costo por porción y descuento al cobrar. */

export type RecipeLineInput = { insumo_product_id: string; insumo_name?: string; cantidad: number; unidad?: string; costo_unitario_cents?: number; merma_pct?: number };
export type RecipeInput = { product_id: string; name?: string; rendimiento?: number; is_active?: boolean; lineas: RecipeLineInput[] };

const r2 = (n: number) => Math.round(n * 10000) / 10000;

function check_lines(lineas: RecipeLineInput[]): void {
  if (!Array.isArray(lineas)) throw rule_error("lineas_invalidas", "Las líneas de la receta deben ser una lista", 400);
  const seen = new Set<string>();
  for (const l of lineas) {
    if (!l.insumo_product_id) throw rule_error("insumo_requerido", "Cada línea necesita un insumo", 400);
    if (seen.has(l.insumo_product_id)) throw rule_error("insumo_repetido", `El insumo ${l.insumo_name ?? l.insumo_product_id} está repetido`, 400);
    seen.add(l.insumo_product_id);
    if (!(Number(l.cantidad) > 0)) throw rule_error("cantidad_invalida", "La cantidad debe ser mayor que 0", 400);
    if (l.merma_pct !== undefined && !(Number(l.merma_pct) >= 0 && Number(l.merma_pct) < 100)) throw rule_error("merma_invalida", "La merma va de 0 a menos de 100 %", 400);
    if (l.costo_unitario_cents !== undefined && !(Number(l.costo_unitario_cents) >= 0)) throw rule_error("costo_invalido", "El costo no puede ser negativo", 400);
  }
}

/** Crea o reemplaza la receta de un platillo con todas sus líneas. */
export async function save_recipe(data: KirletDataClient, actor: string | null, input: RecipeInput): Promise<DomainRow> {
  if (!input.product_id) throw rule_error("platillo_requerido", "Falta el platillo (producto de Almacén)", 400);
  if (input.rendimiento !== undefined && !(Number(input.rendimiento) > 0)) throw rule_error("rendimiento_invalido", "El rendimiento debe ser mayor que 0", 400);
  check_lines(input.lineas ?? []);
  const ts = now_iso();
  const existing = await data.findOne("rest_recipe", { product_id: input.product_id });
  const base = { name: input.name ?? existing?.name ?? null, rendimiento: input.rendimiento ?? existing?.rendimiento ?? 1, is_active: input.is_active ?? existing?.is_active ?? true, updated_by: actor, updated_at: ts };
  const recipe = existing
    ? ((await data.update("rest_recipe", { id: String(existing.id) }, base)) ?? existing)
    : await data.insert("rest_recipe", { id: new_id("rrec"), product_id: input.product_id, ...base, created_by: actor, created_at: ts });
  const id = String(recipe.id);
  for (const old of await data.findMany("rest_recipe_line", { where: { recipe_id: id }, limit: 2000 })) await data.delete("rest_recipe_line", { id: String(old.id) });
  for (const l of input.lineas) {
    await data.insert("rest_recipe_line", {
      id: new_id("rrel"),
      recipe_id: id,
      insumo_product_id: l.insumo_product_id,
      insumo_name: l.insumo_name ?? null,
      cantidad: Number(l.cantidad),
      unidad: l.unidad ?? null,
      costo_unitario_cents: Math.round(Number(l.costo_unitario_cents ?? 0)),
      merma_pct: Number(l.merma_pct ?? 0),
      created_by: actor,
      updated_by: actor,
      created_at: ts,
      updated_at: ts,
    });
  }
  return recipe_view(data, id);
}

export type RecipeView = DomainRow & { lineas: DomainRow[]; costo_receta_cents: number; costo_porcion_cents: number };

/** Costo de la receta: Σ cantidad × (1 + merma) × costo del insumo; por porción = ÷ rendimiento. */
export async function recipe_view(data: KirletDataClient, id: string, price_cents?: number): Promise<RecipeView> {
  const recipe = await data.findOne("rest_recipe", { id });
  if (!recipe) throw rule_error("receta_no_encontrada", "La receta no existe", 404);
  const lineas = await data.findMany("rest_recipe_line", { where: { recipe_id: id }, limit: 2000 });
  const total = lineas.reduce((s, l) => s + Number(l.cantidad) * (1 + Number(l.merma_pct ?? 0) / 100) * Number(l.costo_unitario_cents ?? 0), 0);
  const rend = Number(recipe.rendimiento) > 0 ? Number(recipe.rendimiento) : 1;
  const view = { ...recipe, lineas, costo_receta_cents: Math.round(total), costo_porcion_cents: Math.round(total / rend) } as RecipeView;
  if (price_cents !== undefined && price_cents > 0) {
    view.margen_cents = price_cents - view.costo_porcion_cents;
    view.margen_pct = Math.round(((price_cents - view.costo_porcion_cents) / price_cents) * 1000) / 10;
  }
  return view;
}

export type Insumo = { insumo_product_id: string; insumo_name: string; cantidad: number; unidad: string; costo_cents: number };

/** Insumos que consume una cuenta: líneas confirmadas no canceladas × receta activa de cada platillo. */
export async function compute_consumption(data: KirletDataClient, check_id: string): Promise<{ insumos: Insumo[]; sin_receta: string[] }> {
  const lines = (await data.findMany("rest_check_line", { where: { check_id }, limit: 5000 })).filter((l) => l.estado_linea !== "borrador" && l.estado_linea !== "cancelado");
  const recipes = (await data.findMany("rest_recipe", { limit: 5000 })).filter((r) => r.is_active !== false);
  const rlines = await data.findMany("rest_recipe_line", { limit: 50000 });
  const acc = new Map<string, Insumo>();
  const sin = new Set<string>();
  for (const l of lines) {
    const rec = recipes.find((r) => r.product_id === l.product_id);
    if (!rec) {
      sin.add(String(l.product_name ?? l.product_id));
      continue;
    }
    const factor = Number(l.cantidad) / (Number(rec.rendimiento) > 0 ? Number(rec.rendimiento) : 1);
    for (const rl of rlines.filter((x) => x.recipe_id === rec.id)) {
      const q = Number(rl.cantidad) * (1 + Number(rl.merma_pct ?? 0) / 100) * factor;
      const key = String(rl.insumo_product_id);
      const cur = acc.get(key) ?? { insumo_product_id: key, insumo_name: String(rl.insumo_name ?? key), cantidad: 0, unidad: String(rl.unidad ?? ""), costo_cents: 0 };
      cur.cantidad = r2(cur.cantidad + q);
      cur.costo_cents += Math.round(q * Number(rl.costo_unitario_cents ?? 0));
      acc.set(key, cur);
    }
  }
  return { insumos: [...acc.values()], sin_receta: [...sin] };
}

/** Salida de inventario hacia Almacén; se inyecta (pruebas y despliegue). Lanza si falla. */
export type StockSink = (movimiento: { check_id: string; folio: string; insumo_product_id: string; cantidad: number; unidad: string }) => Promise<void>;
let sink: StockSink | null = null;
export function set_stock_sink(fn: StockSink | null): void {
  sink = fn;
}
/** Salida de un insumo hacia Almacén. `false` si no hay destino conectado (queda pendiente). Lanza si Almacén falla. */
export async function stock_out(m: Parameters<StockSink>[0]): Promise<boolean> {
  if (!sink) return false;
  await sink(m);
  return true;
}

async function deliver(data: KirletDataClient, folio: string, row: DomainRow): Promise<DomainRow> {
  if (!sink) return row;
  const ts = now_iso();
  try {
    await sink({ check_id: String(row.check_id), folio, insumo_product_id: String(row.insumo_product_id), cantidad: Number(row.cantidad), unidad: String(row.unidad ?? "") });
    return (await data.update("rest_recipe_consumption", { id: String(row.id) }, { estado: "aplicado", aplicado_en: ts, error: null, updated_at: ts })) ?? row;
  } catch (e) {
    return (await data.update("rest_recipe_consumption", { id: String(row.id) }, { estado: "error", error: e instanceof Error ? e.message : String(e), updated_at: ts })) ?? row;
  }
}

/** Al cobrar: registra (una sola vez por cuenta e insumo) y manda el descuento. Sin el ajuste activo no hace nada. */
export async function apply_consumption(data: KirletDataClient, actor: string | null, check_id: string): Promise<DomainRow[]> {
  const check = await data.findOne("rest_check", { id: check_id });
  if (!check) throw rule_error("cuenta_no_encontrada", "La cuenta no existe", 404);
  const s = await effective_settings(data, String(check.branch_id ?? ""));
  if (s.recetas_descuentan !== true) return [];
  const { insumos } = await compute_consumption(data, check_id);
  const out: DomainRow[] = [];
  const ts = now_iso();
  let changed = false;
  for (const i of insumos) {
    let row = await data.findOne("rest_recipe_consumption", { check_id, insumo_product_id: i.insumo_product_id });
    if (!row) {
      changed = true;
      row = await data.insert("rest_recipe_consumption", { id: new_id("rcon"), check_id, ...i, estado: "pendiente", created_by: actor, updated_by: actor, created_at: ts, updated_at: ts });
    }
    if (row.estado !== "aplicado") {
      const antes = row.estado;
      row = await deliver(data, String(check.folio), row);
      if (row.estado !== antes) changed = true;
    }
    out.push(row);
  }
  if (changed) {
    await audit(data, { check_id, accion: "consumo", usuario: actor, despues: { insumos: out.length, pendientes: out.filter((r) => r.estado !== "aplicado").length } });
  }
  return out;
}

/** Reintenta los descuentos pendientes o con error (cuando Almacén estaba caído). */
export async function retry_consumption(data: KirletDataClient): Promise<{ intentados: number; aplicados: number }> {
  const rows = (await data.findMany("rest_recipe_consumption", { limit: 5000 })).filter((r) => r.estado !== "aplicado");
  let aplicados = 0;
  for (const r of rows) {
    const check = await data.findOne("rest_check", { id: String(r.check_id) });
    const res = await deliver(data, String(check?.folio ?? ""), r);
    if (res.estado === "aplicado") aplicados++;
  }
  return { intentados: rows.length, aplicados };
}
