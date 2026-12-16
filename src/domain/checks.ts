import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { marca_de_fila } from "./marca.ts";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { audit } from "./audit.ts";
import { CUENTA_ABIERTA, type TipoCuenta, TIPOS_CUENTA } from "./constants.ts";
import { rule_error } from "./errors.ts";
import { apply_consumption } from "./recipes.ts";
import { effective_settings } from "./settings.ts";
import { derive_service_state, status_of, status_view_map } from "./statuses.ts";

/** Cuentas (plan §4, §8): una sola comanda por cuenta, varios meseros, mesas y bitácora. */

const T_CHECK = "rest_check";
const T_LINE = "rest_check_line";
const T_TABLE = "rest_table";

export type WaiterInput = { employee_id: string; employee_name?: string; rol?: string };

export type OpenCheckInput = {
  branch_id?: string;
  tipo?: TipoCuenta;
  table_id?: string | null;
  comensales?: number;
  waiters?: WaiterInput[];
  cliente?: Record<string, unknown> | null;
  canal?: string;
  public_order_id?: string | null;
  estado_entrega?: string | null;
  lista_precios?: string | null;
};

export function is_open(check: DomainRow): boolean {
  return CUENTA_ABIERTA.includes(String(check.estado_cuenta));
}

export async function get_check(data: KirletDataClient, id: string): Promise<DomainRow> {
  const row = await data.findOne(T_CHECK, { id });
  if (!row) throw rule_error("cuenta_no_encontrada", "La cuenta no existe", 404);
  return row;
}

export async function get_open_check(data: KirletDataClient, id: string): Promise<DomainRow> {
  const row = await get_check(data, id);
  if (!is_open(row)) throw rule_error("cuenta_cerrada", "La cuenta ya no está abierta");
  return row;
}

async function next_folio(data: KirletDataClient, branch_id: string): Promise<string> {
  const rows = await data.findMany(T_CHECK, { where: { branch_id }, limit: 100000 });
  let max = 0;
  for (const r of rows) {
    const n = Number(String(r.folio).replace(/\D/g, ""));
    if (n > max) max = n;
  }
  return `R-${String(max + 1).padStart(5, "0")}`;
}

/** Refleja la cuenta abierta de la mesa en su fila (color y tiempo del plano). */
export async function sync_table(data: KirletDataClient, table_id: string | null | undefined): Promise<void> {
  if (!table_id) return;
  const table = await data.findOne(T_TABLE, { id: table_id });
  if (!table) return;
  const open = (await data.findMany(T_CHECK, { where: { table_id, estado_cuenta: { in: [...CUENTA_ABIERTA] } }, limit: 5 }))[0];
  const next = open ? String(open.estado_cuenta) : "libre";
  const changed = String(table.estado_cuenta_actual ?? "libre") !== next || String(table.current_check_id ?? "") !== String(open?.id ?? "");
  if (!changed) return;
  await data.update(
    T_TABLE,
    { id: table_id },
    { estado_cuenta_actual: next, current_check_id: open ? open.id : null, estado_desde: now_iso(), updated_at: now_iso() },
  );
}

export async function open_check(data: KirletDataClient, actor: string | null, input: OpenCheckInput): Promise<DomainRow> {
  const branch_id = input.branch_id ?? "";
  const tipo: TipoCuenta = input.tipo ?? (input.table_id ? "mesa" : "mostrador");
  if (!TIPOS_CUENTA.includes(tipo)) throw rule_error("tipo_invalido", `Tipo de cuenta inválido: ${tipo}`, 400);
  const comensales = input.comensales ?? 1;
  if (!Number.isInteger(comensales) || comensales < 1 || comensales > 500) {
    throw rule_error("comensales_invalidos", "Comensales debe ser un entero de 1 a 500", 400);
  }
  let table: DomainRow | null = null;
  if (tipo === "mesa") {
    if (!input.table_id) throw rule_error("mesa_requerida", "Una cuenta de mesa necesita mesa", 400);
    table = await data.findOne(T_TABLE, { id: input.table_id });
    if (!table || table.is_active === false) throw rule_error("mesa_no_encontrada", "La mesa no existe o está inactiva", 404);
    const busy = await data.findMany(T_CHECK, { where: { table_id: input.table_id, estado_cuenta: { in: [...CUENTA_ABIERTA] } }, limit: 1 });
    if (busy.length) throw rule_error("mesa_ocupada", `La mesa ${table.name} ya tiene una cuenta abierta`);
  }
  const settings = await effective_settings(data, branch_id);
  const waiters = input.waiters ?? [];
  if (waiters.length > 1 && settings.varios_meseros_por_cuenta === false) {
    throw rule_error("un_solo_mesero", "Este negocio permite un solo mesero por cuenta", 400);
  }
  const ts = now_iso();
  const check = await data.insert(T_CHECK, {
    id: new_id("rchk"),
    branch_id,
    folio: await next_folio(data, branch_id),
    tipo,
    table_id: table ? table.id : null,
    contact_id: null,
    cliente: input.cliente ?? null,
    comensales,
    lista_precios: input.lista_precios ?? null,
    estado_cuenta: "ocupada",
    estado_servicio: "sin_atender",
    estado_servicio_desde: ts,
    estado_entrega: input.estado_entrega ?? null,
    canal: input.canal ?? "mostrador",
    public_order_id: input.public_order_id ?? null,
    abierta_en: ts,
    cerrada_en: null,
    subtotal_cents: 0,
    propina_cents: 0,
    total_cents: 0,
    created_by: actor,
    updated_by: actor,
    created_at: ts,
    updated_at: ts,
  });
  if (table) {
    await data.insert("rest_check_table_history", {
      id: new_id("rcth"),
      check_id: check.id,
      table_id: table.id,
      table_name: table.name,
      desde: ts,
      hasta: null,
      motivo: "apertura",
      usuario: actor,
      created_by: actor,
      updated_by: actor,
      created_at: ts,
      updated_at: ts,
    });
  }
  for (const w of waiters) await insert_waiter(data, actor, check, w);
  await sync_table(data, table ? String(table.id) : null);
  await audit(data, { check_id: String(check.id), accion: "crear", usuario: actor, despues: { folio: check.folio, tipo, table_id: check.table_id, canal: check.canal } });
  return check;
}

async function insert_waiter(data: KirletDataClient, actor: string | null, check: DomainRow, w: WaiterInput): Promise<DomainRow> {
  const ts = now_iso();
  const row = await data.insert("rest_check_waiter", {
    id: new_id("rcwt"),
    check_id: check.id,
    employee_id: w.employee_id,
    employee_name: w.employee_name ?? null,
    rol: w.rol ?? "mesero",
    desde: ts,
    hasta: null,
    created_by: actor,
    updated_by: actor,
    created_at: ts,
    updated_at: ts,
  });
  await audit(data, { check_id: String(check.id), accion: "asignar_mesero", usuario: actor, despues: { employee_id: w.employee_id, employee_name: w.employee_name ?? null, rol: row.rol } });
  return row;
}

export async function active_waiters(data: KirletDataClient, check_id: string): Promise<DomainRow[]> {
  const rows = await data.findMany("rest_check_waiter", { where: { check_id }, limit: 200 });
  return rows.filter((r) => !r.hasta);
}

export async function add_waiter(data: KirletDataClient, actor: string | null, check_id: string, w: WaiterInput): Promise<DomainRow> {
  if (!w.employee_id) throw rule_error("mesero_requerido", "Falta el empleado", 400);
  const check = await get_open_check(data, check_id);
  const settings = await effective_settings(data, String(check.branch_id ?? ""));
  if (settings.meseros_activos === false) throw rule_error("meseros_apagados", "Este negocio no usa meseros", 400);
  const current = await active_waiters(data, check_id);
  const dup = current.find((r) => r.employee_id === w.employee_id);
  if (dup) return dup;
  if (current.length >= 1 && settings.varios_meseros_por_cuenta === false) {
    throw rule_error("un_solo_mesero", "Este negocio permite un solo mesero por cuenta");
  }
  return insert_waiter(data, actor, check, w);
}

export async function remove_waiter(data: KirletDataClient, actor: string | null, check_id: string, employee_id: string): Promise<DomainRow> {
  const check = await get_check(data, check_id);
  const row = (await active_waiters(data, check_id)).find((r) => r.employee_id === employee_id);
  if (!row) throw rule_error("mesero_no_asignado", "Ese mesero no está en la cuenta", 404);
  const ts = now_iso();
  const updated = (await data.update("rest_check_waiter", { id: String(row.id) }, { hasta: ts, updated_by: actor, updated_at: ts })) ?? row;
  await audit(data, { check_id: String(check.id), accion: "quitar_mesero", usuario: actor, antes: { employee_id } });
  return updated;
}

export async function table_history(data: KirletDataClient, check_id: string): Promise<DomainRow[]> {
  const rows = await data.findMany("rest_check_table_history", { where: { check_id }, limit: 500 });
  return rows.sort((a, b) => String(a.desde).localeCompare(String(b.desde)));
}

async function close_history(data: KirletDataClient, check_id: string, ts: string): Promise<void> {
  for (const h of await table_history(data, check_id)) {
    if (!h.hasta) await data.update("rest_check_table_history", { id: String(h.id) }, { hasta: ts, updated_at: ts });
  }
}

/** Cambio de mesa: la cuenta se pasa a una mesa libre; queda el historial. */
export async function move_table(
  data: KirletDataClient,
  actor: string | null,
  check_id: string,
  table_id: string,
  motivo?: string,
): Promise<DomainRow> {
  const check = await get_open_check(data, check_id);
  if (check.table_id === table_id) throw rule_error("misma_mesa", "La cuenta ya está en esa mesa", 400);
  const dest = await data.findOne(T_TABLE, { id: table_id });
  if (!dest || dest.is_active === false) throw rule_error("mesa_no_encontrada", "La mesa destino no existe o está inactiva", 404);
  const busy = await data.findMany(T_CHECK, { where: { table_id, estado_cuenta: { in: [...CUENTA_ABIERTA] } }, limit: 1 });
  if (busy.length) throw rule_error("mesa_ocupada", `La mesa ${dest.name} ya tiene cuenta: use unir cuentas`);
  const ts = now_iso();
  const old_table = String(check.table_id ?? "");
  await close_history(data, check_id, ts);
  await data.insert("rest_check_table_history", {
    id: new_id("rcth"),
    check_id,
    table_id,
    table_name: dest.name,
    desde: ts,
    hasta: null,
    motivo: motivo ?? "cambio de mesa",
    usuario: actor,
    created_by: actor,
    updated_by: actor,
    created_at: ts,
    updated_at: ts,
  });
  const updated =
    (await data.update(T_CHECK, { id: check_id }, { table_id, tipo: "mesa", updated_by: actor, updated_at: ts })) ?? check;
  await sync_table(data, old_table || null);
  await sync_table(data, table_id);
  await audit(data, { check_id, accion: "cambiar_mesa", usuario: actor, motivo: motivo ?? null, antes: { table_id: old_table || null }, despues: { table_id } });
  return updated;
}

/** Unir cuentas: lo de `source` pasa a `target`; `source` queda «unida» y su mesa libre. */
export async function merge_checks(data: KirletDataClient, actor: string | null, target_id: string, source_id: string): Promise<DomainRow> {
  if (target_id === source_id) throw rule_error("misma_cuenta", "No se puede unir una cuenta consigo misma", 400);
  const target = await get_open_check(data, target_id);
  const source = await get_open_check(data, source_id);
  if (String(target.branch_id ?? "") !== String(source.branch_id ?? "")) {
    throw rule_error("otra_sucursal", "Las cuentas son de sucursales distintas", 400);
  }
  const ts = now_iso();
  const lines = await data.findMany(T_LINE, { where: { check_id: source_id }, limit: 5000 });
  for (const line of lines) await data.update(T_LINE, { id: String(line.id) }, { check_id: target_id, updated_at: ts });
  const have = new Set((await active_waiters(data, target_id)).map((w) => String(w.employee_id)));
  for (const w of await active_waiters(data, source_id)) {
    if (!have.has(String(w.employee_id))) {
      await insert_waiter(data, actor, target, { employee_id: String(w.employee_id), employee_name: String(w.employee_name ?? ""), rol: String(w.rol ?? "mesero") });
    }
    await data.update("rest_check_waiter", { id: String(w.id) }, { hasta: ts, updated_at: ts });
  }
  const source_table = String(source.table_id ?? "");
  if (source_table) {
    const t = await data.findOne(T_TABLE, { id: source_table });
    await data.insert("rest_check_table_history", {
      id: new_id("rcth"),
      check_id: target_id,
      table_id: source_table,
      table_name: t?.name ?? null,
      desde: ts,
      hasta: ts,
      motivo: `unión con ${source.folio}`,
      usuario: actor,
      created_by: actor,
      updated_by: actor,
      created_at: ts,
      updated_at: ts,
    });
  }
  await close_history(data, source_id, ts);
  const comensales = Number(target.comensales ?? 1) + Number(source.comensales ?? 1);
  await data.update(T_CHECK, { id: target_id }, { comensales, updated_by: actor, updated_at: ts });
  await data.update(T_CHECK, { id: source_id }, { estado_cuenta: "unida", cerrada_en: ts, updated_by: actor, updated_at: ts });
  await sync_table(data, source_table || null);
  await audit(data, { check_id: source_id, accion: "unir", usuario: actor, despues: { unida_en: target_id, folio_destino: target.folio, lineas: lines.length } });
  await audit(data, { check_id: target_id, accion: "unir", usuario: actor, antes: { folio_origen: source.folio }, despues: { lineas_recibidas: lines.length, comensales } });
  return recompute_check(data, target_id);
}

export type DraftLineInput = {
  product_id: string;
  product_name?: string;
  cantidad: number;
  precio_cents: number;
  notas?: string;
  comensal?: number;
  station_id?: string | null;
  modifiers?: Array<{ modifier_id?: string; nombre: string; precio_cents?: number }>;
  origen?: string;
  public_order_id?: string | null;
  /** Tiempo: 0 sin tiempo, 1 sale al confirmar, 2+ espera a que se marche. */
  curso?: number;
};

export function clamp_curso(v: unknown): number {
  const n = Math.trunc(Number(v ?? 0));
  return Number.isFinite(n) ? Math.min(9, Math.max(0, n)) : 0;
}

/** ¿La línea ya puede verse en cocina? Tiempo 0/1 al confirmar; 2+ cuando se marcha. */
export function curso_marchado(check: DomainRow, curso: number): boolean {
  if (curso <= 1) return true;
  const fired = Array.isArray(check.cursos_marchados) ? (check.cursos_marchados as unknown[]).map(Number) : [];
  return fired.includes(curso);
}

export async function add_draft_line(data: KirletDataClient, actor: string | null, check_id: string, input: DraftLineInput): Promise<DomainRow> {
  const check = await get_open_check(data, check_id);
  if (!input.product_id) throw rule_error("producto_requerido", "Falta el producto", 400);
  if (typeof input.cantidad !== "number" || !(input.cantidad > 0) || input.cantidad > 999) {
    throw rule_error("cantidad_invalida", "La cantidad debe ser mayor que 0 y no pasar de 999", 400);
  }
  if (!Number.isInteger(input.precio_cents) || input.precio_cents < 0) throw rule_error("precio_invalido", "Precio inválido", 400);
  const ts = now_iso();
  const mods = input.modifiers ?? [];
  const mods_cents = mods.reduce((s, m) => s + Number(m.precio_cents ?? 0), 0);
  const line = await data.insert(T_LINE, {
    ...marca_de_fila(check),
    id: new_id("rlin"),
    check_id,
    product_id: input.product_id,
    product_name: input.product_name ?? null,
    cantidad: input.cantidad,
    precio_cents: input.precio_cents + mods_cents,
    comensal: input.comensal ?? 0,
    notas: input.notas ?? null,
    station_id: input.station_id ?? null,
    estado_linea: "borrador",
    curso: clamp_curso(input.curso),
    confirmada_en: null,
    cambio_pendiente: false,
    last_printed_snapshot: null,
    origen: input.origen ?? "mostrador",
    public_order_id: input.public_order_id ?? null,
    created_by: actor,
    updated_by: actor,
    created_at: ts,
    updated_at: ts,
  });
  for (const m of mods) {
    await data.insert("rest_line_modifier", {
      ...marca_de_fila(line),
      id: new_id("rlmo"),
      line_id: line.id,
      modifier_id: m.modifier_id ?? null,
      nombre: m.nombre,
      precio_cents: Number(m.precio_cents ?? 0),
      created_by: actor,
      updated_by: actor,
      created_at: ts,
      updated_at: ts,
    });
  }
  await audit(data, {
    check_id,
    line_id: String(line.id),
    accion: "agregar",
    usuario: actor,
    despues: { product_id: input.product_id, product_name: input.product_name, cantidad: input.cantidad, notas: input.notas ?? null, origen: input.origen ?? "mostrador" },
  });
  await recompute_check(data, String(check.id));
  return line;
}

/** Edita una línea: borrador libre; confirmada marca «cambio pendiente» para cocina. */
export async function update_line(
  data: KirletDataClient,
  actor: string | null,
  line_id: string,
  patch: { cantidad?: number; notas?: string; comensal?: number; curso?: number },
): Promise<DomainRow> {
  const line = await data.findOne(T_LINE, { id: line_id });
  if (!line) throw rule_error("linea_no_encontrada", "La línea no existe", 404);
  await get_open_check(data, String(line.check_id));
  if (line.estado_linea === "cancelado") throw rule_error("linea_cancelada", "La línea está cancelada");
  const clean: DomainRow = {};
  if (patch.cantidad !== undefined) {
    if (typeof patch.cantidad !== "number" || !(patch.cantidad > 0) || patch.cantidad > 999) {
      throw rule_error("cantidad_invalida", "La cantidad debe ser mayor que 0 y no pasar de 999", 400);
    }
    clean.cantidad = patch.cantidad;
  }
  if (patch.notas !== undefined) clean.notas = String(patch.notas).slice(0, 500);
  if (patch.comensal !== undefined) clean.comensal = patch.comensal;
  if (patch.curso !== undefined && clamp_curso(patch.curso) !== Number(line.curso ?? 0)) {
    if (line.estado_linea !== "borrador") throw rule_error("curso_confirmado", "El tiempo solo se cambia en el borrador");
    clean.curso = clamp_curso(patch.curso);
  }
  if (Object.keys(clean).length === 0) return line;
  const confirmed = line.estado_linea !== "borrador";
  if (confirmed && (clean.cantidad !== undefined || clean.notas !== undefined)) clean.cambio_pendiente = true;
  const ts = now_iso();
  const updated = (await data.update(T_LINE, { id: line_id }, { ...clean, updated_by: actor, updated_at: ts })) ?? line;
  await audit(data, {
    check_id: String(line.check_id),
    line_id,
    accion: "modificar",
    usuario: actor,
    antes: { cantidad: line.cantidad, notas: line.notas ?? null, comensal: line.comensal },
    despues: clean,
  });
  await recompute_check(data, String(line.check_id));
  return updated;
}

export async function remove_draft_line(data: KirletDataClient, actor: string | null, line_id: string): Promise<void> {
  const line = await data.findOne(T_LINE, { id: line_id });
  if (!line) throw rule_error("linea_no_encontrada", "La línea no existe", 404);
  if (line.estado_linea !== "borrador") throw rule_error("linea_confirmada", "Solo se quita un borrador; una confirmada se cancela con permiso");
  await data.delete("rest_line_modifier", { line_id });
  await data.delete(T_LINE, { id: line_id });
  await audit(data, { check_id: String(line.check_id), line_id, accion: "cancelar", usuario: actor, motivo: "borrador descartado", antes: { product_name: line.product_name, cantidad: line.cantidad } });
  await recompute_check(data, String(line.check_id));
}

/**
 * Confirmar: el borrador pasa a la comanda única de la cuenta. No imprime nada
 * (plan §2.2.2): imprimir es manual. `public_order_id` limita a lo de un pedido público.
 */
export async function confirm_check(
  data: KirletDataClient,
  actor: string | null,
  check_id: string,
  opts: { public_order_id?: string } = {},
): Promise<{ check: DomainRow; confirmadas: number }> {
  const open = await get_open_check(data, check_id);
  const where: Record<string, string> = { check_id, estado_linea: "borrador" };
  if (opts.public_order_id) where.public_order_id = opts.public_order_id;
  const drafts = await data.findMany(T_LINE, { where, limit: 5000 });
  if (!drafts.length) throw rule_error("nada_que_confirmar", "No hay borrador que confirmar");
  const ts = now_iso();
  for (const d of drafts) {
    const fires = curso_marchado(open, Number(d.curso ?? 0));
    await data.update(T_LINE, { id: String(d.id) }, { estado_linea: "pendiente", confirmada_en: ts, marchada_en: fires ? ts : null, updated_by: actor, updated_at: ts });
  }
  await audit(data, {
    check_id,
    accion: "confirmar",
    usuario: actor,
    despues: { lineas: drafts.map((d) => ({ id: d.id, product_name: d.product_name, cantidad: d.cantidad })) },
  });
  const check = await recompute_check(data, check_id);
  return { check, confirmadas: drafts.length };
}

/** Descarta el borrador de un pedido público rechazado (sin permiso: nunca llegó a cocina). */
export async function discard_drafts(data: KirletDataClient, actor: string | null, check_id: string, public_order_id: string, motivo: string): Promise<number> {
  const drafts = await data.findMany(T_LINE, { where: { check_id, estado_linea: "borrador", public_order_id }, limit: 5000 });
  const ts = now_iso();
  for (const d of drafts) {
    await data.update(T_LINE, { id: String(d.id) }, { estado_linea: "cancelado", cancelada_por: actor, cancel_motivo: motivo, updated_by: actor, updated_at: ts });
    await audit(data, { check_id, line_id: String(d.id), accion: "cancelar", usuario: actor, motivo, antes: { estado_linea: "borrador" } });
  }
  await recompute_check(data, check_id);
  return drafts.length;
}

export async function cancel_line(
  data: KirletDataClient,
  actor: string | null,
  line_id: string,
  input: { motivo?: string; autorizo?: string },
): Promise<DomainRow> {
  const line = await data.findOne(T_LINE, { id: line_id });
  if (!line) throw rule_error("linea_no_encontrada", "La línea no existe", 404);
  const check = await get_open_check(data, String(line.check_id));
  if (line.estado_linea === "cancelado") throw rule_error("linea_cancelada", "La línea ya está cancelada");
  const settings = await effective_settings(data, String(check.branch_id ?? ""));
  const confirmed = line.estado_linea !== "borrador";
  const need_permission =
    settings.cancelar_requiere_permiso === "siempre" || (settings.cancelar_requiere_permiso === "solo_confirmado" && confirmed);
  if (need_permission && !input.autorizo) throw rule_error("permiso_requerido", "Cancelar requiere la autorización de un responsable", 403);
  if (settings.cancelar_motivo_obligatorio && !input.motivo?.trim()) throw rule_error("motivo_requerido", "Cancelar requiere motivo", 400);
  const ts = now_iso();
  const updated =
    (await data.update(T_LINE, { id: line_id }, {
      estado_linea: "cancelado",
      cancelada_por: actor,
      cancel_motivo: input.motivo ?? null,
      autorizo: input.autorizo ?? null,
      cambio_pendiente: confirmed,
      updated_by: actor,
      updated_at: ts,
    })) ?? line;
  await audit(data, {
    check_id: String(line.check_id),
    line_id,
    accion: "cancelar",
    usuario: actor,
    autorizo: input.autorizo ?? null,
    motivo: input.motivo ?? null,
    antes: { estado_linea: line.estado_linea, cantidad: line.cantidad },
  });
  await recompute_check(data, String(line.check_id));
  return updated;
}

const LINE_FLOW: Record<string, string[]> = {
  pendiente: ["en_preparacion", "listo", "entregado"],
  en_preparacion: ["listo", "entregado"],
  listo: ["entregado", "en_preparacion"],
  entregado: [],
};

/** Cocina/mesero cambian el estado de una línea; atenderla limpia su «cambio pendiente». */
export async function set_line_state(data: KirletDataClient, actor: string | null, line_id: string, estado: string): Promise<DomainRow> {
  const line = await data.findOne(T_LINE, { id: line_id });
  if (!line) throw rule_error("linea_no_encontrada", "La línea no existe", 404);
  const allowed = LINE_FLOW[String(line.estado_linea)] ?? [];
  if (!allowed.includes(estado)) {
    throw rule_error("transicion_invalida", `No se puede pasar de ${line.estado_linea} a ${estado}`);
  }
  const ts = now_iso();
  const stamp: DomainRow = {};
  if (estado === "en_preparacion") stamp.preparacion_en = ts;
  if (estado === "listo") stamp.listo_en = ts;
  if (estado === "entregado") stamp.entregado_en = ts;
  if (!line.marchada_en) stamp.marchada_en = ts;
  const updated = (await data.update(T_LINE, { id: line_id }, { estado_linea: estado, cambio_pendiente: false, ...stamp, updated_by: actor, updated_at: ts })) ?? line;
  await audit(data, { check_id: String(line.check_id), line_id, accion: "estado", usuario: actor, antes: { estado_linea: line.estado_linea }, despues: { estado_linea: estado } });
  await recompute_check(data, String(line.check_id));
  return updated;
}

/** Recalcula totales y el estado de servicio derivado de las líneas; refleja en la mesa. */
export async function recompute_check(data: KirletDataClient, check_id: string): Promise<DomainRow> {
  const check = await get_check(data, check_id);
  const lines = await data.findMany(T_LINE, { where: { check_id }, limit: 5000 });
  const service = derive_service_state(lines.map((l) => ({ estado_linea: String(l.estado_linea), cambio_pendiente: l.cambio_pendiente === true })));
  const subtotal = lines
    .filter((l) => l.estado_linea !== "borrador" && l.estado_linea !== "cancelado")
    .reduce((s, l) => s + Math.round(Number(l.cantidad) * Number(l.precio_cents)), 0);
  const patch: DomainRow = { subtotal_cents: subtotal, total_cents: subtotal + Number(check.propina_cents ?? 0), updated_at: now_iso() };
  if (service !== check.estado_servicio) {
    patch.estado_servicio = service;
    patch.estado_servicio_desde = now_iso();
  }
  const updated = (await data.update(T_CHECK, { id: check_id }, patch)) ?? check;
  await sync_table(data, check.table_id ? String(check.table_id) : null);
  return updated;
}

const ACCOUNT_FLOW: Record<string, string[]> = {
  ocupada: ["por_cobrar", "cancelada"],
  por_cobrar: ["ocupada", "cancelada", "pagada"],
};

/** Estado de cuenta: precuenta (por cobrar), reabrir, cancelar. El cobro (pagada) lo cierra Cobro. */
export async function set_account_state(
  data: KirletDataClient,
  actor: string | null,
  check_id: string,
  estado: string,
  motivo?: string,
): Promise<DomainRow> {
  const check = await get_check(data, check_id);
  const allowed = ACCOUNT_FLOW[String(check.estado_cuenta)] ?? [];
  if (!allowed.includes(estado)) throw rule_error("transicion_invalida", `No se puede pasar de ${check.estado_cuenta} a ${estado}`);
  if (estado === "cancelada" && !motivo?.trim()) throw rule_error("motivo_requerido", "Cancelar la cuenta requiere motivo", 400);
  const ts = now_iso();
  const terminal = estado === "pagada" || estado === "cancelada";
  const updated =
    (await data.update(T_CHECK, { id: check_id }, {
      estado_cuenta: estado,
      ...(terminal ? { cerrada_en: ts } : { cerrada_en: null }),
      updated_by: actor,
      updated_at: ts,
    })) ?? check;
  if (terminal) await close_history(data, check_id, ts);
  // Al cobrar, las recetas descuentan insumos (si el ajuste está activo). Un fallo de Almacén no tumba el cobro.
  if (estado === "pagada") await apply_consumption(data, actor, check_id).catch(() => []);
  await sync_table(data, check.table_id ? String(check.table_id) : null);
  await audit(data, {
    check_id,
    accion: estado === "por_cobrar" ? "precuenta" : estado === "pagada" ? "cerrar" : estado === "cancelada" ? "cancelar" : "estado",
    usuario: actor,
    motivo: motivo ?? null,
    antes: { estado_cuenta: check.estado_cuenta },
    despues: { estado_cuenta: estado },
  });
  return updated;
}

// ── Plano / lista de mesas ────────────────────────────────────────────────────

export type BoardRow = {
  id: string;
  kind: "mesa" | "cuenta";
  area_id: string | null;
  area: string | null;
  name: string;
  capacity: number | null;
  x: number | null;
  y: number | null;
  check_id: string | null;
  folio: string | null;
  tipo: string | null;
  estado_cuenta: string;
  estado_cuenta_nombre: string;
  estado_cuenta_color: string;
  estado_cuenta_icono: string;
  estado_cuenta_tone: string;
  estado_servicio: string | null;
  estado_servicio_nombre: string | null;
  estado_servicio_color: string | null;
  estado_servicio_icono: string | null;
  estado_servicio_tone: string | null;
  minutos_en_estado: number;
  minutos_abierta: number;
  total_cents: number;
  comensales: number | null;
  meseros: string;
  meseros_ids: string[];
};

function minutes_since(iso: unknown, now: number): number {
  const t = Date.parse(String(iso ?? ""));
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.floor((now - t) / 60_000));
}

/** Mesas por área con su cuenta abierta, más las cuentas de mostrador / para llevar / domicilio. */
export async function board(
  data: KirletDataClient,
  opts: { branch_id?: string; area_id?: string; now?: number } = {},
): Promise<BoardRow[]> {
  const now = opts.now ?? Date.now();
  const branch = opts.branch_id ?? "";
  const defs = (await data.findMany("rest_status_def", { limit: 1000 })).filter((r) => !r.branch_id || String(r.branch_id) === branch);
  const views = status_view_map(defs);
  const areas = new Map((await data.findMany("rest_area", { limit: 1000 })).map((a) => [String(a.id), a]));
  const tables = (await data.findMany(T_TABLE, { limit: 5000 })).filter(
    (t) => t.is_active !== false && (!opts.branch_id || String(t.branch_id ?? "") === branch) && (!opts.area_id || t.area_id === opts.area_id),
  );
  const checks = await data.findMany(T_CHECK, { where: { estado_cuenta: { in: [...CUENTA_ABIERTA] } }, limit: 5000 });
  const open = checks.filter((c) => !opts.branch_id || String(c.branch_id ?? "") === branch);
  const waiters = await data.findMany("rest_check_waiter", { limit: 20000 });
  const by_check = new Map<string, DomainRow[]>();
  for (const w of waiters) {
    if (w.hasta) continue;
    const list = by_check.get(String(w.check_id)) ?? [];
    list.push(w);
    by_check.set(String(w.check_id), list);
  }
  const build = (base: Pick<BoardRow, "id" | "kind" | "area_id" | "area" | "name" | "capacity" | "x" | "y">, check: DomainRow | undefined): BoardRow => {
    const cuenta = status_of(views, "cuenta", check ? String(check.estado_cuenta) : "libre");
    const serv = check ? status_of(views, "servicio", String(check.estado_servicio)) : null;
    const ws = check ? (by_check.get(String(check.id)) ?? []) : [];
    return {
      ...base,
      check_id: check ? String(check.id) : null,
      folio: check ? String(check.folio) : null,
      tipo: check ? String(check.tipo) : null,
      estado_cuenta: cuenta.clave,
      estado_cuenta_nombre: cuenta.nombre,
      estado_cuenta_color: cuenta.color,
      estado_cuenta_icono: cuenta.icono,
      estado_cuenta_tone: cuenta.tone,
      estado_servicio: serv ? serv.clave : null,
      estado_servicio_nombre: serv ? serv.nombre : null,
      estado_servicio_color: serv ? serv.color : null,
      estado_servicio_icono: serv ? serv.icono : null,
      estado_servicio_tone: serv ? serv.tone : null,
      minutos_en_estado: check ? minutes_since(check.estado_servicio_desde ?? check.abierta_en, now) : 0,
      minutos_abierta: check ? minutes_since(check.abierta_en, now) : 0,
      total_cents: check ? Number(check.total_cents ?? 0) : 0,
      comensales: check ? Number(check.comensales ?? 0) : null,
      meseros: ws.map((w) => String(w.employee_name || w.employee_id)).join(", "),
      meseros_ids: ws.map((w) => String(w.employee_id)),
    };
  };
  const rows: BoardRow[] = [];
  const open_by_table = new Map(open.filter((c) => c.table_id).map((c) => [String(c.table_id), c]));
  for (const t of tables.sort((a, b) => String(a.name).localeCompare(String(b.name), "es", { numeric: true }))) {
    rows.push(
      build(
        {
          id: String(t.id),
          kind: "mesa",
          area_id: t.area_id ? String(t.area_id) : null,
          area: t.area_id ? String(areas.get(String(t.area_id))?.name ?? "") || null : null,
          name: String(t.name),
          capacity: t.capacity === null || t.capacity === undefined ? null : Number(t.capacity),
          x: t.x === null || t.x === undefined ? null : Number(t.x),
          y: t.y === null || t.y === undefined ? null : Number(t.y),
        },
        open_by_table.get(String(t.id)),
      ),
    );
  }
  if (!opts.area_id) {
    for (const c of open.filter((c) => !c.table_id)) {
      rows.push(
        build({ id: String(c.id), kind: "cuenta", area_id: null, area: null, name: `${c.folio} · ${String(c.tipo).replace("_", " ")}`, capacity: null, x: null, y: null }, c),
      );
    }
  }
  return rows;
}

export function check_view(check: DomainRow, extra: Record<string, unknown> = {}): DomainRow {
  return { ...check, ...extra };
}
