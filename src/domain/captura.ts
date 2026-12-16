import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { marca_de_fila } from "./marca.ts";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { audit } from "./audit.ts";
import { add_draft_line, clamp_curso, get_open_check, recompute_check, remove_draft_line, update_line } from "./checks.ts";
import { rule_error } from "./errors.ts";
import { load_menu, station_for, type MenuItem } from "./menu.ts";

// ── Captura táctil de la cuenta (plan §4): menú → borrador → Confirmar ────────────

export type CapturaInput = {
  product_id?: unknown;
  cantidad?: unknown;
  curso?: unknown;
  notas?: unknown;
  comensal?: unknown;
  modifier_ids?: unknown;
};

/** Los formularios mandan texto; el menú táctil manda números. Ambos valen. */
export function num_or(v: unknown, fallback: number): number {
  if (v === undefined || v === null || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

function ids_of(v: unknown): string[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  if (typeof v === "string") return v.split(",").map((s) => s.trim()).filter(Boolean);
  return [];
}

/** Grupos de modificadores que aplican a un platillo: del platillo, de su categoría o generales. */
export async function modifiers_for(data: KirletDataClient, item: Pick<MenuItem, "id" | "category">): Promise<Array<{ id: string; grupo: string; nombre: string; precio_cents: number }>> {
  const groups = (await data.findMany("rest_modifier_group", { limit: 2000 })).filter((g) => {
    if (g.is_active === false) return false;
    if (g.product_id) return String(g.product_id) === item.id;
    if (g.category) return String(g.category).toLowerCase() === item.category.toLowerCase();
    return true;
  });
  const by = new Map(groups.map((g) => [String(g.id), String(g.name)]));
  const mods = await data.findMany("rest_modifier", { limit: 5000 });
  return mods
    .filter((m) => m.is_active !== false && by.has(String(m.group_id)))
    .sort((a, b) => Number(a.orden ?? 0) - Number(b.orden ?? 0))
    .map((m) => ({ id: String(m.id), grupo: by.get(String(m.group_id))!, nombre: String(m.name), precio_cents: Number(m.precio_cents ?? 0) }));
}

async function menu_item(branch_id: string, product_id: string): Promise<MenuItem> {
  const item = (await load_menu(branch_id)).find((m) => m.id === product_id);
  if (!item) throw rule_error("platillo_no_disponible", "El platillo no está en el menú o no está disponible", 404);
  return item;
}

async function pick_modifiers(data: KirletDataClient, item: MenuItem, ids: string[]) {
  if (!ids.length) return [];
  const allowed = new Map((await modifiers_for(data, item)).map((m) => [m.id, m]));
  return ids.map((id) => {
    const m = allowed.get(id);
    if (!m) throw rule_error("modificador_invalido", "Ese modificador no aplica a este platillo", 400);
    return { modifier_id: m.id, nombre: m.nombre, precio_cents: m.precio_cents };
  });
}

/**
 * Toque en el menú: agrega al borrador con el precio del menú (no el del cliente).
 * Si ya hay en el borrador el mismo platillo, sin notas ni modificadores y en el
 * mismo tiempo, suma la cantidad en vez de repetir el renglón.
 */
export async function agregar_desde_menu(data: KirletDataClient, actor: string | null, check_id: string, b: CapturaInput): Promise<DomainRow> {
  const check = await get_open_check(data, check_id);
  const product_id = String(b.product_id ?? "").trim();
  if (!product_id) throw rule_error("producto_requerido", "Falta el producto", 400);
  const cantidad = num_or(b.cantidad, 1);
  const curso = clamp_curso(b.curso);
  const comensal = Math.max(0, Math.trunc(num_or(b.comensal, 0)) || 0);
  const notas = String(b.notas ?? "").trim();
  const item = await menu_item(String(check.branch_id ?? ""), product_id);
  const mods = await pick_modifiers(data, item, ids_of(b.modifier_ids) ?? []);
  if (!notas && !mods.length) {
    const drafts = await data.findMany("rest_check_line", { where: { check_id, estado_linea: "borrador", product_id }, limit: 500 });
    const all_mods = drafts.length ? await data.findMany("rest_line_modifier", { limit: 20000 }) : [];
    const same = drafts.find(
      (d) => !d.notas && Number(d.curso ?? 0) === curso && Number(d.comensal ?? 0) === comensal && !d.public_order_id && !all_mods.some((m) => m.line_id === d.id),
    );
    if (same) return update_line(data, actor, String(same.id), { cantidad: Number(same.cantidad) + cantidad });
  }
  return add_draft_line(data, actor, check_id, {
    product_id,
    product_name: item.name,
    cantidad,
    precio_cents: item.price_cents,
    notas: notas || undefined,
    comensal,
    curso,
    station_id: await station_for(data, String(check.branch_id ?? ""), item),
    modifiers: mods,
  });
}

/** Botones + y − del borrador. Quitar la última pieza de un borrador lo borra; una confirmada se cancela con permiso. */
export async function ajustar_cantidad(data: KirletDataClient, actor: string | null, line_id: string, delta: number): Promise<DomainRow | { id: string; eliminada: true }> {
  const line = await data.findOne("rest_check_line", { id: line_id });
  if (!line) throw rule_error("linea_no_encontrada", "La línea no existe", 404);
  const next = Number(line.cantidad) + delta;
  if (next <= 0) {
    if (line.estado_linea !== "borrador") throw rule_error("usa_cancelar", "Para quitar un platillo ya confirmado usa Cancelar (pide permiso)");
    await remove_draft_line(data, actor, line_id);
    return { id: line_id, eliminada: true };
  }
  return update_line(data, actor, line_id, { cantidad: next });
}

/** Formulario de la línea: cantidad, notas, tiempo y modificadores. */
export async function editar_linea(data: KirletDataClient, actor: string | null, line_id: string, b: CapturaInput): Promise<DomainRow> {
  const line = await data.findOne("rest_check_line", { id: line_id });
  if (!line) throw rule_error("linea_no_encontrada", "La línea no existe", 404);
  const check = await get_open_check(data, String(line.check_id));
  const patch: { cantidad?: number; notas?: string; curso?: number; comensal?: number } = {};
  if (b.cantidad !== undefined && b.cantidad !== "") patch.cantidad = num_or(b.cantidad, Number(line.cantidad));
  if (b.notas !== undefined && String(b.notas ?? "") !== String(line.notas ?? "")) patch.notas = String(b.notas ?? "");
  if (b.curso !== undefined && b.curso !== "") patch.curso = clamp_curso(b.curso);
  if (b.comensal !== undefined && b.comensal !== "") patch.comensal = Math.max(0, Math.trunc(num_or(b.comensal, 0)) || 0);
  let updated = await update_line(data, actor, line_id, patch);
  const ids = ids_of(b.modifier_ids);
  if (ids !== undefined) {
    const current = await data.findMany("rest_line_modifier", { where: { line_id }, limit: 200 });
    const before = current.map((m) => String(m.modifier_id ?? "")).sort().join(",");
    if (before !== [...ids].sort().join(",")) {
      if (line.estado_linea === "cancelado") throw rule_error("linea_cancelada", "La línea está cancelada");
      const item = await menu_item(String(check.branch_id ?? ""), String(line.product_id)).catch(() => ({ id: String(line.product_id), category: "", name: "", description: "", price_cents: 0, image: null, disponible: true }) as MenuItem);
      const mods = await pick_modifiers(data, item, ids);
      const old_cents = current.reduce((s, m) => s + Number(m.precio_cents ?? 0), 0);
      const new_cents = mods.reduce((s, m) => s + m.precio_cents, 0);
      const ts = now_iso();
      for (const m of current) await data.delete("rest_line_modifier", { id: String(m.id) });
      for (const m of mods) {
        await data.insert("rest_line_modifier", { ...marca_de_fila(line), id: new_id("rlmo"), line_id, ...m, created_by: actor, updated_by: actor, created_at: ts, updated_at: ts });
      }
      const fresh = (await data.findOne("rest_check_line", { id: line_id })) ?? updated;
      updated =
        (await data.update(
          "rest_check_line",
          { id: line_id },
          { precio_cents: Number(fresh.precio_cents) - old_cents + new_cents, ...(line.estado_linea !== "borrador" ? { cambio_pendiente: true } : {}), updated_by: actor, updated_at: ts },
        )) ?? fresh;
      await audit(data, { check_id: String(line.check_id), line_id, accion: "modificar", usuario: actor, antes: { modificadores: current.map((m) => m.nombre) }, despues: { modificadores: mods.map((m) => m.nombre) } });
      await recompute_check(data, String(line.check_id));
    }
  }
  return updated;
}
