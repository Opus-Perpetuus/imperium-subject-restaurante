import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { random_token } from "./crypto.ts";
import { rule_error } from "./errors.ts";
import { known_unit_cost, type WasteItem } from "./mermas.ts";

/**
 * Inventario teórico vs físico (plan §10 fase 2).
 * Teórico = base (físico del último conteo cerrado) + entradas − consumo de recetas − mermas
 * desde ese cierre. El conteo físico se compara contra eso y deja faltante/sobrante en dinero.
 */

export const TIPOS_ENTRADA = ["compra", "inicial", "ajuste", "traspaso"] as const;

const r4 = (n: number) => Math.round(n * 10000) / 10000;

export async function add_entry(
  data: KirletDataClient,
  actor: string | null,
  input: { branch_id?: string; tipo?: string; insumo_product_id: string; insumo_name?: string; cantidad: number; unidad?: string; costo_unitario_cents?: number; referencia?: string },
): Promise<DomainRow> {
  const tipo = input.tipo ?? "compra";
  if (!(TIPOS_ENTRADA as readonly string[]).includes(tipo)) throw rule_error("tipo_invalido", `Tipo de entrada inválido; usa: ${TIPOS_ENTRADA.join(", ")}`, 400);
  if (!input.insumo_product_id) throw rule_error("insumo_requerido", "Falta el insumo", 400);
  const q = Number(input.cantidad);
  if (!Number.isFinite(q) || q === 0 || (q < 0 && tipo !== "ajuste")) throw rule_error("cantidad_invalida", "La cantidad debe ser mayor que 0 (solo un ajuste puede ser negativo)", 400);
  if (input.costo_unitario_cents !== undefined && !(Number(input.costo_unitario_cents) >= 0)) throw rule_error("costo_invalido", "El costo no puede ser negativo", 400);
  const ts = now_iso();
  return data.insert("rest_stock_entry", {
    id: new_id("rent"),
    branch_id: input.branch_id ?? "",
    tipo,
    insumo_product_id: input.insumo_product_id,
    insumo_name: input.insumo_name ?? null,
    cantidad: q,
    unidad: input.unidad ?? null,
    costo_unitario_cents: Math.round(Number(input.costo_unitario_cents ?? 0)),
    referencia: input.referencia ?? null,
    hecho_en: ts,
    usuario: actor,
    created_by: actor,
    updated_by: actor,
    created_at: ts,
    updated_at: ts,
  });
}

export type Theoretical = {
  insumo_product_id: string;
  insumo_name: string;
  unidad: string;
  base: number;
  entradas: number;
  consumo: number;
  mermas: number;
  teorico: number;
  costo_unitario_cents: number;
};

async function last_closed(data: KirletDataClient, branch_id: string): Promise<DomainRow | null> {
  const rows = await data.findMany("rest_stock_count", { where: { branch_id, estado: "cerrado" }, limit: 1000 });
  return rows.sort((a, b) => String(b.cerrado_en).localeCompare(String(a.cerrado_en)))[0] ?? null;
}

/** Teórico por insumo entre `desde` (exclusivo) y `hasta` (inclusivo). */
export async function compute_theoretical(data: KirletDataClient, branch_id: string, desde: string | null, hasta: string): Promise<Theoretical[]> {
  const acc = new Map<string, Theoretical>();
  const get = (id: string, name?: string | null, unidad?: string | null): Theoretical => {
    let t = acc.get(id);
    if (!t) {
      t = { insumo_product_id: id, insumo_name: name || id, unidad: unidad || "", base: 0, entradas: 0, consumo: 0, mermas: 0, teorico: 0, costo_unitario_cents: 0 };
      acc.set(id, t);
    }
    if (name && t.insumo_name === id) t.insumo_name = name;
    if (unidad && !t.unidad) t.unidad = unidad;
    return t;
  };
  const inside = (ts: unknown) => (!desde || String(ts) > desde) && String(ts) <= hasta;

  const prev = desde ? ((await data.findMany("rest_stock_count", { where: { branch_id, estado: "cerrado" }, limit: 1000 })).find((c) => String(c.cerrado_en) === desde) ?? null) : null;
  if (prev) {
    for (const l of await data.findMany("rest_stock_count_line", { where: { count_id: String(prev.id) }, limit: 5000 })) {
      const t = get(String(l.insumo_product_id), l.insumo_name as string, l.unidad as string);
      t.base = Number(l.fisico ?? l.teorico ?? 0);
    }
  }
  for (const e of await data.findMany("rest_stock_entry", { where: { branch_id }, limit: 50000 })) {
    if (!inside(e.created_at)) continue;
    const t = get(String(e.insumo_product_id), e.insumo_name as string, e.unidad as string);
    t.entradas = r4(t.entradas + Number(e.cantidad));
    if (Number(e.costo_unitario_cents) > 0) t.costo_unitario_cents = Number(e.costo_unitario_cents);
  }
  const checks = new Map((await data.findMany("rest_check", { limit: 50000 })).map((c) => [String(c.id), c]));
  for (const c of await data.findMany("rest_recipe_consumption", { limit: 50000 })) {
    if (!inside(c.created_at)) continue;
    if (String(checks.get(String(c.check_id))?.branch_id ?? "") !== branch_id) continue;
    const t = get(String(c.insumo_product_id), c.insumo_name as string, c.unidad as string);
    t.consumo = r4(t.consumo + Number(c.cantidad));
  }
  for (const w of await data.findMany("rest_waste", { where: { branch_id }, limit: 50000 })) {
    if (!inside(w.created_at)) continue;
    for (const i of (Array.isArray(w.insumos) ? w.insumos : []) as WasteItem[]) {
      const t = get(i.insumo_product_id, i.insumo_name, i.unidad);
      t.mermas = r4(t.mermas + i.cantidad);
    }
  }
  for (const t of acc.values()) {
    t.teorico = r4(t.base + t.entradas - t.consumo - t.mermas);
    if (!t.costo_unitario_cents) t.costo_unitario_cents = await known_unit_cost(data, t.insumo_product_id);
  }
  return [...acc.values()].sort((a, b) => a.insumo_name.localeCompare(b.insumo_name));
}

/** Teórico en vivo desde el último conteo cerrado (o desde el principio). */
export async function live_theoretical(data: KirletDataClient, branch_id = ""): Promise<{ desde: string | null; insumos: Theoretical[] }> {
  const prev = await last_closed(data, branch_id);
  const desde = prev ? String(prev.cerrado_en) : null;
  return { desde, insumos: await compute_theoretical(data, branch_id, desde, "\uffff") };
}

export async function open_count(data: KirletDataClient, actor: string | null, input: { branch_id?: string; ciego?: boolean; notas?: string }): Promise<DomainRow> {
  const branch_id = input.branch_id ?? "";
  const open = (await data.findMany("rest_stock_count", { where: { branch_id, estado: "abierto" }, limit: 1 }))[0];
  if (open) throw rule_error("conteo_abierto", `Ya hay un conteo abierto (${open.folio}); ciérralo antes de abrir otro`, 409);
  const prev = await last_closed(data, branch_id);
  const ts = now_iso();
  return data.insert("rest_stock_count", {
    id: new_id("rcnt"),
    branch_id,
    folio: `INV-${random_token(6).replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 7).padEnd(7, "0")}`,
    estado: "abierto",
    ciego: input.ciego !== false,
    abierto_en: ts,
    abierto_por: actor,
    desde: prev ? String(prev.cerrado_en) : null,
    notas: input.notas ?? null,
    created_by: actor,
    updated_by: actor,
    created_at: ts,
    updated_at: ts,
  });
}

export async function set_count_lines(
  data: KirletDataClient,
  actor: string | null,
  count_id: string,
  lineas: Array<{ insumo_product_id: string; insumo_name?: string; unidad?: string; fisico: number; notas?: string }>,
): Promise<DomainRow[]> {
  const count = await data.findOne("rest_stock_count", { id: count_id });
  if (!count) throw rule_error("conteo_no_encontrado", "El conteo no existe", 404);
  if (count.estado !== "abierto") throw rule_error("conteo_cerrado", "El conteo ya está cerrado", 409);
  if (!Array.isArray(lineas) || lineas.length === 0) throw rule_error("sin_lineas", "Manda al menos un insumo contado", 400);
  const out: DomainRow[] = [];
  const ts = now_iso();
  for (const l of lineas) {
    if (!l.insumo_product_id) throw rule_error("insumo_requerido", "Cada línea necesita un insumo", 400);
    if (!(Number(l.fisico) >= 0) || l.fisico === null || (l.fisico as unknown) === "") throw rule_error("fisico_invalido", `El conteo de ${l.insumo_product_id} debe ser un número desde 0`, 400);
    const cur = await data.findOne("rest_stock_count_line", { count_id, insumo_product_id: l.insumo_product_id });
    const patch = { fisico: Number(l.fisico), insumo_name: l.insumo_name ?? cur?.insumo_name ?? null, unidad: l.unidad ?? cur?.unidad ?? null, notas: l.notas ?? cur?.notas ?? null, updated_by: actor, updated_at: ts };
    out.push(cur ? ((await data.update("rest_stock_count_line", { id: String(cur.id) }, patch)) ?? cur) : await data.insert("rest_stock_count_line", { id: new_id("rcnl"), count_id, insumo_product_id: l.insumo_product_id, ...patch, created_by: actor, created_at: ts }));
  }
  return out;
}

export async function count_view(data: KirletDataClient, id: string): Promise<DomainRow> {
  const count = await data.findOne("rest_stock_count", { id });
  if (!count) throw rule_error("conteo_no_encontrado", "El conteo no existe", 404);
  const lines = await data.findMany("rest_stock_count_line", { where: { count_id: id }, limit: 5000 });
  const hide = count.estado === "abierto" && count.ciego === true;
  if (hide) {
    // Conteo ciego: el que cuenta no ve lo que «debería» haber.
    return { ...count, lineas: lines.map((l) => ({ id: l.id, insumo_product_id: l.insumo_product_id, insumo_name: l.insumo_name, unidad: l.unidad, fisico: l.fisico, notas: l.notas })) };
  }
  if (count.estado === "abierto") {
    const th = new Map((await compute_theoretical(data, String(count.branch_id ?? ""), (count.desde as string) ?? null, "\uffff")).map((t) => [t.insumo_product_id, t]));
    return {
      ...count,
      lineas: lines.map((l) => {
        const t = th.get(String(l.insumo_product_id));
        const teorico = t?.teorico ?? 0;
        return { ...l, teorico, diferencia: r4(Number(l.fisico) - teorico) };
      }),
    };
  }
  return { ...count, lineas: lines };
}

export async function close_count(data: KirletDataClient, actor: string | null, id: string): Promise<DomainRow> {
  const count = await data.findOne("rest_stock_count", { id });
  if (!count) throw rule_error("conteo_no_encontrado", "El conteo no existe", 404);
  if (count.estado !== "abierto") throw rule_error("conteo_cerrado", "El conteo ya está cerrado", 409);
  const lines = await data.findMany("rest_stock_count_line", { where: { count_id: id }, limit: 5000 });
  if (lines.length === 0) throw rule_error("sin_lineas", "No se puede cerrar un conteo sin insumos contados", 422);
  const cerrado = now_iso();
  const branch_id = String(count.branch_id ?? "");
  const th = new Map((await compute_theoretical(data, branch_id, (count.desde as string) ?? null, cerrado)).map((t) => [t.insumo_product_id, t]));
  let faltante = 0;
  let sobrante = 0;
  for (const l of lines) {
    const t = th.get(String(l.insumo_product_id));
    const teorico = t?.teorico ?? 0;
    const diff = r4(Number(l.fisico) - teorico);
    const cost = t?.costo_unitario_cents ?? (await known_unit_cost(data, String(l.insumo_product_id)));
    const valor = Math.round(diff * cost);
    if (valor < 0) faltante += -valor;
    else sobrante += valor;
    await data.update(
      "rest_stock_count_line",
      { id: String(l.id) },
      { base: t?.base ?? 0, entradas: t?.entradas ?? 0, consumo: t?.consumo ?? 0, mermas: t?.mermas ?? 0, teorico, diferencia: diff, costo_unitario_cents: cost, valor_diferencia_cents: valor, unidad: l.unidad ?? t?.unidad ?? null, insumo_name: l.insumo_name ?? t?.insumo_name ?? null, updated_by: actor, updated_at: cerrado },
    );
  }
  // Insumos con movimiento que nadie contó: quedan listados y su teórico pasa como base del siguiente conteo.
  const counted = new Set(lines.map((l) => String(l.insumo_product_id)));
  const sin_contar: string[] = [];
  for (const t of th.values()) {
    if (counted.has(t.insumo_product_id) || (t.base === 0 && t.entradas === 0 && t.consumo === 0 && t.mermas === 0)) continue;
    sin_contar.push(t.insumo_product_id);
    await data.insert("rest_stock_count_line", {
      id: new_id("rcnl"),
      count_id: id,
      insumo_product_id: t.insumo_product_id,
      insumo_name: t.insumo_name,
      unidad: t.unidad,
      base: t.base,
      entradas: t.entradas,
      consumo: t.consumo,
      mermas: t.mermas,
      teorico: t.teorico,
      fisico: null,
      diferencia: null,
      costo_unitario_cents: t.costo_unitario_cents,
      valor_diferencia_cents: 0,
      created_by: actor,
      updated_by: actor,
      created_at: cerrado,
      updated_at: cerrado,
    });
  }
  const resumen = { insumos_contados: lines.length, sin_contar, faltante_cents: faltante, sobrante_cents: sobrante, neto_cents: sobrante - faltante };
  await data.update("rest_stock_count", { id }, { estado: "cerrado", cerrado_en: cerrado, cerrado_por: actor, resumen, updated_by: actor, updated_at: cerrado });
  return count_view(data, id);
}
