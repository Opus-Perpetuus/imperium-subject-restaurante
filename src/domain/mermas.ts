import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { random_token } from "./crypto.ts";
import { rule_error } from "./errors.ts";
import { stock_out } from "./recipes.ts";

/** Mermas (plan §10 fase 2): insumos o platillos perdidos, con motivo, costo y salida a Almacén. */

export const MOTIVOS_MERMA = ["caducado", "quemado", "caida", "error_cocina", "devolucion_cliente", "sobreproduccion", "robo_extravio", "otro"] as const;
/** Estos motivos exigen una nota que explique qué pasó. */
const MOTIVOS_CON_NOTA: readonly string[] = ["robo_extravio", "otro"];

export type WasteInput = {
  branch_id?: string;
  product_id: string;
  product_name?: string;
  es_platillo?: boolean;
  cantidad: number;
  unidad?: string;
  motivo: string;
  notas?: string;
  costo_unitario_cents?: number;
  autorizo?: string;
  hecho_en?: string;
};

export type WasteItem = { insumo_product_id: string; insumo_name: string; cantidad: number; unidad: string; costo_cents: number; aplicado: boolean };

const r4 = (n: number) => Math.round(n * 10000) / 10000;

/** Último costo conocido de un insumo: entradas de inventario, luego recetas. */
export async function known_unit_cost(data: KirletDataClient, insumo_product_id: string): Promise<number> {
  const entries = (await data.findMany("rest_stock_entry", { where: { insumo_product_id }, limit: 2000 }))
    .filter((e) => Number(e.costo_unitario_cents) > 0)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  if (entries[0]) return Number(entries[0].costo_unitario_cents);
  const rl = (await data.findMany("rest_recipe_line", { where: { insumo_product_id }, limit: 200 })).find((l) => Number(l.costo_unitario_cents) > 0);
  return rl ? Number(rl.costo_unitario_cents) : 0;
}

async function expand(data: KirletDataClient, input: WasteInput): Promise<WasteItem[]> {
  if (!input.es_platillo) {
    const unit = input.costo_unitario_cents !== undefined ? Number(input.costo_unitario_cents) : await known_unit_cost(data, input.product_id);
    return [{ insumo_product_id: input.product_id, insumo_name: input.product_name ?? input.product_id, cantidad: Number(input.cantidad), unidad: input.unidad ?? "", costo_cents: Math.round(Number(input.cantidad) * unit), aplicado: false }];
  }
  const recipe = await data.findOne("rest_recipe", { product_id: input.product_id });
  if (!recipe || recipe.is_active === false) throw rule_error("sin_receta", "El platillo no tiene receta activa; registra la merma de sus insumos", 422);
  const rend = Number(recipe.rendimiento) > 0 ? Number(recipe.rendimiento) : 1;
  const lines = await data.findMany("rest_recipe_line", { where: { recipe_id: String(recipe.id) }, limit: 2000 });
  return lines.map((l) => {
    const q = r4((Number(l.cantidad) * (1 + Number(l.merma_pct ?? 0) / 100) * Number(input.cantidad)) / rend);
    return { insumo_product_id: String(l.insumo_product_id), insumo_name: String(l.insumo_name ?? l.insumo_product_id), cantidad: q, unidad: String(l.unidad ?? ""), costo_cents: Math.round(q * Number(l.costo_unitario_cents ?? 0)), aplicado: false };
  });
}

async function deliver(data: KirletDataClient, row: DomainRow): Promise<DomainRow> {
  const items = (Array.isArray(row.insumos) ? (row.insumos as WasteItem[]) : []).map((i) => ({ ...i }));
  let error: string | null = null;
  let any_sink = true;
  for (const i of items) {
    if (i.aplicado) continue;
    try {
      const sent = await stock_out({ check_id: `merma:${row.id}`, folio: String(row.folio), insumo_product_id: i.insumo_product_id, cantidad: i.cantidad, unidad: i.unidad });
      if (!sent) any_sink = false;
      else i.aplicado = true;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      break;
    }
  }
  const ts = now_iso();
  const all = items.every((i) => i.aplicado);
  const estado = all ? "aplicado" : error ? "error" : any_sink ? "pendiente" : "pendiente";
  return (await data.update("rest_waste", { id: String(row.id) }, { insumos: items, estado, error, aplicado_en: all ? ts : null, updated_at: ts })) ?? row;
}

export async function record_waste(data: KirletDataClient, actor: string | null, input: WasteInput): Promise<DomainRow> {
  if (!input.product_id) throw rule_error("producto_requerido", "Falta el insumo o platillo", 400);
  if (!(Number(input.cantidad) > 0)) throw rule_error("cantidad_invalida", "La cantidad debe ser mayor que 0", 400);
  if (!(MOTIVOS_MERMA as readonly string[]).includes(input.motivo)) throw rule_error("motivo_invalido", `Motivo inválido; usa: ${MOTIVOS_MERMA.join(", ")}`, 400);
  if (MOTIVOS_CON_NOTA.includes(input.motivo) && !input.notas?.trim()) throw rule_error("nota_requerida", "Este motivo necesita una nota que explique qué pasó", 400);
  if (input.costo_unitario_cents !== undefined && !(Number(input.costo_unitario_cents) >= 0)) throw rule_error("costo_invalido", "El costo no puede ser negativo", 400);
  const insumos = await expand(data, input);
  const ts = now_iso();
  const row = await data.insert("rest_waste", {
    id: new_id("rwst"),
    branch_id: input.branch_id ?? "",
    folio: `MER-${random_token(6).replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 7).padEnd(7, "0")}`,
    product_id: input.product_id,
    product_name: input.product_name ?? null,
    es_platillo: input.es_platillo === true,
    cantidad: Number(input.cantidad),
    unidad: input.unidad ?? null,
    motivo: input.motivo,
    notas: input.notas?.trim() || null,
    costo_cents: insumos.reduce((s, i) => s + i.costo_cents, 0),
    insumos,
    estado: "pendiente",
    hecho_en: input.hecho_en ?? ts,
    usuario: actor,
    autorizo: input.autorizo ?? null,
    created_by: actor,
    updated_by: actor,
    created_at: ts,
    updated_at: ts,
  });
  return deliver(data, row);
}

export async function retry_waste(data: KirletDataClient): Promise<{ intentados: number; aplicados: number }> {
  const rows = (await data.findMany("rest_waste", { limit: 5000 })).filter((r) => r.estado !== "aplicado");
  let aplicados = 0;
  for (const r of rows) if ((await deliver(data, r)).estado === "aplicado") aplicados++;
  return { intentados: rows.length, aplicados };
}

export type WasteFilter = { branch_id?: string; desde?: string; hasta?: string; motivo?: string };

export async function list_waste(data: KirletDataClient, f: WasteFilter = {}): Promise<DomainRow[]> {
  const rows = await data.findMany("rest_waste", { orderBy: { created_at: "desc" }, limit: 5000 });
  return rows.filter((r) => (!f.branch_id || r.branch_id === f.branch_id) && (!f.motivo || r.motivo === f.motivo) && (!f.desde || String(r.hecho_en) >= f.desde) && (!f.hasta || String(r.hecho_en) <= f.hasta));
}

/** Resumen por motivo y por insumo con el costo perdido. */
export async function waste_summary(data: KirletDataClient, f: WasteFilter = {}) {
  const rows = await list_waste(data, f);
  const por_motivo = new Map<string, { motivo: string; registros: number; costo_cents: number }>();
  const por_insumo = new Map<string, { insumo_product_id: string; insumo_name: string; unidad: string; cantidad: number; costo_cents: number }>();
  for (const r of rows) {
    const m = por_motivo.get(String(r.motivo)) ?? { motivo: String(r.motivo), registros: 0, costo_cents: 0 };
    m.registros += 1;
    m.costo_cents += Number(r.costo_cents ?? 0);
    por_motivo.set(m.motivo, m);
    for (const i of (Array.isArray(r.insumos) ? r.insumos : []) as WasteItem[]) {
      const x = por_insumo.get(i.insumo_product_id) ?? { insumo_product_id: i.insumo_product_id, insumo_name: i.insumo_name, unidad: i.unidad, cantidad: 0, costo_cents: 0 };
      x.cantidad = r4(x.cantidad + i.cantidad);
      x.costo_cents += i.costo_cents;
      por_insumo.set(x.insumo_product_id, x);
    }
  }
  return {
    registros: rows.length,
    costo_total_cents: rows.reduce((s, r) => s + Number(r.costo_cents ?? 0), 0),
    por_motivo: [...por_motivo.values()].sort((a, b) => b.costo_cents - a.costo_cents),
    por_insumo: [...por_insumo.values()].sort((a, b) => b.costo_cents - a.costo_cents),
  };
}
