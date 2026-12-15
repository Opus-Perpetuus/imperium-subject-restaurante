import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { audit } from "./audit.ts";
import { get_check, recompute_check, set_account_state, active_waiters } from "./checks.ts";
import { rule_error } from "./errors.ts";
import { effective_settings } from "./settings.ts";
import { acreditar_cuenta, aplicar_canje, devolver_canje, validar_canje } from "./lealtad.ts";

/** Cobro (#497, plan §2.1 5–7, 10, 12): precuenta, ticket, división, pagos mixtos, propina, listas de precios. */

export const FORMAS_PAGO = ["efectivo", "tarjeta", "transferencia", "puntos"] as const;
export type FormaPago = (typeof FORMAS_PAGO)[number];

const T_CHECK = "rest_check";
const T_LINE = "rest_check_line";
const T_PAY = "rest_payment";

export type PagoInput = {
  forma: string;
  monto_cents?: number;
  propina_cents?: number;
  /** Alternativa a `propina_cents`: porcentaje sobre el monto (solo si las propinas están activas). */
  propina_pct?: number;
  recibido_cents?: number;
  parte?: string;
  waiter_id?: string | null;
  line_ids?: string[];
  comensal?: number;
};

const is_int = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n);
const line_total = (l: DomainRow) => Math.round(Number(l.cantidad) * Number(l.precio_cents));
const live_line = (l: DomainRow) => l.estado_linea !== "borrador" && l.estado_linea !== "cancelado";

/** Reparte `total` en `n` partes enteras; el sobrante va a las primeras (nunca se pierde un centavo). */
export function split_even(total: number, n: number): number[] {
  const base = Math.floor(total / n);
  const rest = total - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < rest ? 1 : 0));
}

export async function lines_of(data: KirletDataClient, check_id: string): Promise<DomainRow[]> {
  return (await data.findMany(T_LINE, { where: { check_id }, limit: 5000 })).filter(live_line);
}

export async function valid_payments(data: KirletDataClient, check_id: string): Promise<DomainRow[]> {
  const rows = await data.findMany(T_PAY, { where: { check_id }, limit: 5000 });
  return rows.filter((p) => (p.estado ?? "valida") === "valida").sort((a, b) => String(a.pagado_en).localeCompare(String(b.pagado_en)));
}

export async function resumen(data: KirletDataClient, check_id: string) {
  const check = await get_check(data, check_id);
  const lines = await lines_of(data, check_id);
  const pays = await valid_payments(data, check_id);
  const subtotal = lines.reduce((s, l) => s + line_total(l), 0);
  const pagado = pays.reduce((s, p) => s + Number(p.monto_cents ?? 0), 0);
  const propina = pays.reduce((s, p) => s + Number(p.propina_cents ?? 0), 0);
  const paid_lines = new Set(pays.flatMap((p) => (Array.isArray(p.line_ids) ? (p.line_ids as string[]) : [])));
  return {
    check,
    lines,
    pagos: pays,
    subtotal_cents: subtotal,
    pagado_cents: pagado,
    propina_cents: propina,
    pendiente_cents: Math.max(0, subtotal - pagado),
    paid_lines,
  };
}

// ── Precuenta, división y documentos ──────────────────────────────────────────

export async function sugeridas(data: KirletDataClient, branch_id: string, base_cents: number) {
  const s = await effective_settings(data, branch_id);
  if (s.propinas_activas !== true) return [];
  const pcts = Array.isArray(s.propinas_sugeridas) ? (s.propinas_sugeridas as number[]) : [];
  return pcts.map((pct) => ({ pct, propina_cents: Math.round((base_cents * pct) / 100), total_cents: base_cents + Math.round((base_cents * pct) / 100) }));
}

export type DivisionModo = "comensal" | "platillo" | "partes_iguales";

export async function division(data: KirletDataClient, check_id: string, modo: DivisionModo, n = 2) {
  const r = await resumen(data, check_id);
  const open = r.lines.filter((l) => !r.paid_lines.has(String(l.id)));
  if (modo === "platillo") {
    const partes = open.map((l) => ({ parte: String(l.product_name ?? l.product_id), line_ids: [String(l.id)], monto_cents: line_total(l) }));
    return { modo, partes, pendiente_cents: r.pendiente_cents };
  }
  if (modo === "partes_iguales") {
    if (!is_int(n) || n < 2 || n > 50) throw rule_error("division_invalida", "Indica entre 2 y 50 partes", 400);
    const partes = split_even(r.pendiente_cents, n).map((monto_cents, i) => ({ parte: `Parte ${i + 1} de ${n}`, line_ids: [] as string[], monto_cents }));
    return { modo, partes, pendiente_cents: r.pendiente_cents };
  }
  // comensal: lo del comensal 0 (compartido) se reparte parejo entre los comensales con consumo propio, o entre los de la cuenta.
  const own = open.filter((l) => Number(l.comensal) > 0);
  const shared = open.filter((l) => !(Number(l.comensal) > 0));
  const ids = [...new Set(own.map((l) => Number(l.comensal)))].sort((a, b) => a - b);
  const heads = ids.length > 0 ? ids : Array.from({ length: Math.max(1, Number(r.check.comensales ?? 1)) }, (_, i) => i + 1);
  const shared_total = shared.reduce((s, l) => s + line_total(l), 0);
  const shares = split_even(shared_total, heads.length);
  const partes = heads.map((c, i) => {
    const mine = own.filter((l) => Number(l.comensal) === c);
    return {
      parte: `Comensal ${c}`,
      comensal: c,
      line_ids: mine.map((l) => String(l.id)),
      monto_cents: mine.reduce((s, l) => s + line_total(l), 0) + (shares[i] ?? 0),
      compartido_cents: shares[i] ?? 0,
    };
  });
  return { modo, partes, pendiente_cents: r.pendiente_cents };
}

export type Documento = Awaited<ReturnType<typeof documento>>;

export async function documento(data: KirletDataClient, check_id: string, tipo: "precuenta" | "ticket_venta", cols = 42) {
  const r = await resumen(data, check_id);
  const s = await effective_settings(data, String(r.check.branch_id ?? ""));
  if (tipo === "ticket_venta" && r.check.estado_cuenta !== "pagada") throw rule_error("cuenta_no_pagada", "El ticket de venta es de una cuenta pagada");
  const waiters = (await active_waiters(data, check_id)).map((w) => String(w.employee_name ?? w.employee_id));
  const money = (c: number) => `$${(c / 100).toFixed(2)}`;
  const rule = "-".repeat(cols);
  const row = (a: string, b: string) => a.slice(0, Math.max(1, cols - b.length - 1)).padEnd(cols - b.length) + b;
  const items = r.lines.map((l) => ({ cantidad: Number(l.cantidad), nombre: String(l.product_name ?? l.product_id), importe_cents: line_total(l), comensal: Number(l.comensal) || null, notas: l.notas ? String(l.notas) : null }));
  const propina = tipo === "ticket_venta" ? r.propina_cents : 0;
  const total = r.subtotal_cents + propina;
  const texto: string[] = [];
  if (s.negocio_nombre) texto.push(String(s.negocio_nombre));
  texto.push(tipo === "precuenta" ? "PRECUENTA (no es comprobante)" : "TICKET DE VENTA", `Cuenta ${r.check.folio}  ${String(r.check.tipo)}`);
  if (waiters.length) texto.push(`Atiende: ${waiters.join(", ")}`);
  texto.push(rule);
  for (const i of items) texto.push(row(`${i.cantidad} ${i.nombre}`, money(i.importe_cents)));
  texto.push(rule, row("Subtotal", money(r.subtotal_cents)));
  if (tipo === "ticket_venta") {
    if (propina > 0) texto.push(row("Propina", money(propina)));
    texto.push(row("TOTAL", money(total)));
    for (const p of r.pagos) {
      texto.push(row(`Pago ${String(p.forma)}${p.parte ? ` (${String(p.parte)})` : ""}`, money(Number(p.monto_cents) + Number(p.propina_cents ?? 0))));
      if (Number(p.cambio_cents) > 0) texto.push(row("  Cambio", money(Number(p.cambio_cents))));
    }
  } else {
    texto.push(row("TOTAL SIN PROPINA", money(total)));
  }
  if (s.ticket_pie) texto.push(rule, String(s.ticket_pie));
  return {
    tipo,
    cuenta: { id: String(r.check.id), folio: String(r.check.folio), tipo: String(r.check.tipo), table_id: r.check.table_id ?? null, comensales: Number(r.check.comensales ?? 1) },
    meseros: waiters,
    partidas: items,
    subtotal_cents: r.subtotal_cents,
    propina_cents: propina,
    total_cents: total,
    pagos: r.pagos.map((p) => ({ id: p.id, forma: p.forma, monto_cents: p.monto_cents, propina_cents: p.propina_cents, parte: p.parte ?? null, cambio_cents: p.cambio_cents })),
    propinas_sugeridas: tipo === "precuenta" ? await sugeridas(data, String(r.check.branch_id ?? ""), r.subtotal_cents) : [],
    abrir_cajon: tipo === "ticket_venta" && s.abrir_cajon_al_cobrar === true,
    texto,
  };
}

/** Pasa la cuenta a «por cobrar» (manual) y la deja en bitácora. Sin borradores pendientes. */
export async function precuenta(data: KirletDataClient, actor: string | null, check_id: string) {
  const check = await get_check(data, check_id);
  if (check.estado_cuenta !== "ocupada" && check.estado_cuenta !== "por_cobrar") throw rule_error("cuenta_cerrada", "La cuenta ya no está abierta");
  const all = await data.findMany(T_LINE, { where: { check_id }, limit: 5000 });
  if (all.some((l) => l.estado_linea === "borrador")) throw rule_error("borradores_pendientes", "Confirma o descarta los platillos en borrador antes de la precuenta");
  const lines = await lines_of(data, check_id);
  if (lines.length === 0) throw rule_error("cuenta_vacia", "La cuenta no tiene platillos");
  if (check.estado_cuenta === "ocupada") await set_account_state(data, actor, check_id, "por_cobrar");
  return documento(data, check_id, "precuenta");
}

/** Bitácora de impresión: precuenta y ticket de venta (manual; reimpresión si ya existía). */
export async function imprimir_documento(data: KirletDataClient, actor: string | null, check_id: string, tipo: "precuenta" | "ticket_venta") {
  const doc = tipo === "precuenta" ? await precuenta(data, actor, check_id) : await documento(data, check_id, tipo);
  const prev = await data.findMany("rest_print_log", { where: { check_id, documento: tipo }, limit: 500 });
  const ts = now_iso();
  await data.insert("rest_print_log", {
    id: new_id("rprt"),
    check_id,
    documento: tipo,
    station_id: null,
    usuario: actor,
    reimpresion: prev.length > 0,
    snapshot: { total_cents: doc.total_cents, propina_cents: doc.propina_cents },
    impreso_en: ts,
    created_by: actor,
    created_at: ts,
    updated_at: ts,
  });
  return { ...doc, reimpresion: prev.length > 0 };
}

// ── Cobro ─────────────────────────────────────────────────────────────────────

async function open_cash_session(data: KirletDataClient, branch_id: string): Promise<DomainRow | null> {
  const rows = await data.findMany("rest_cash_session", { where: { estado: "abierta" }, limit: 50 });
  return rows.find((r) => String(r.branch_id ?? "") === branch_id) ?? null;
}

export async function pagar(data: KirletDataClient, actor: string | null, check_id: string, pagos: PagoInput[]) {
  if (!Array.isArray(pagos) || pagos.length === 0) throw rule_error("pagos_requeridos", "Indica al menos un pago", 400);
  const check0 = await get_check(data, check_id);
  if (check0.estado_cuenta !== "ocupada" && check0.estado_cuenta !== "por_cobrar") throw rule_error("cuenta_cerrada", "La cuenta ya no está abierta");
  if (check0.estado_cuenta === "ocupada") await precuenta(data, actor, check_id);
  const r = await resumen(data, check_id);
  const s = await effective_settings(data, String(r.check.branch_id ?? ""));
  const waiters = await active_waiters(data, check_id);
  const all_waiters = await data.findMany("rest_check_waiter", { where: { check_id }, limit: 200 });
  const session = await open_cash_session(data, String(r.check.branch_id ?? ""));
  const line_by_id = new Map(r.lines.map((l) => [String(l.id), l]));
  const taken = new Set(r.paid_lines);
  let applied = 0;
  const prepared: Array<{ row: DomainRow; cambio: number }> = [];
  for (const [i, p] of pagos.entries()) {
    const n = i + 1;
    if (!(FORMAS_PAGO as readonly string[]).includes(String(p.forma))) throw rule_error("forma_invalida", `Pago ${n}: forma «${p.forma}» no válida (efectivo, tarjeta, transferencia o puntos)`, 400);
    let line_ids = Array.isArray(p.line_ids) ? p.line_ids.map(String) : [];
    if (p.comensal !== undefined && line_ids.length === 0) {
      line_ids = r.lines.filter((l) => Number(l.comensal) === Number(p.comensal) && !taken.has(String(l.id))).map((l) => String(l.id));
    }
    for (const id of line_ids) {
      if (!line_by_id.has(id)) throw rule_error("linea_invalida", `Pago ${n}: el platillo ${id} no es de esta cuenta`, 400);
      if (taken.has(id)) throw rule_error("linea_ya_pagada", `Pago ${n}: el platillo ${id} ya está pagado`);
    }
    let monto = p.monto_cents;
    if (monto === undefined && line_ids.length > 0) monto = line_ids.reduce((sum, id) => sum + line_total(line_by_id.get(id)!), 0);
    if (!is_int(monto) || monto <= 0) throw rule_error("monto_invalido", `Pago ${n}: el monto debe ser un entero de centavos mayor a 0`, 400);
    for (const id of line_ids) taken.add(id);
    applied += monto;
    let propina = p.propina_cents ?? 0;
    if (p.propina_pct !== undefined) {
      if (typeof p.propina_pct !== "number" || p.propina_pct < 0 || p.propina_pct > 100) throw rule_error("propina_invalida", `Pago ${n}: porcentaje de propina inválido`, 400);
      propina = Math.round((monto * p.propina_pct) / 100);
    }
    if (!is_int(propina) || propina < 0) throw rule_error("propina_invalida", `Pago ${n}: la propina debe ser un entero de centavos`, 400);
    if (propina > 0 && s.propinas_activas !== true) throw rule_error("propinas_desactivadas", "Las propinas están desactivadas en los ajustes");
    if (p.waiter_id && !all_waiters.some((w) => String(w.employee_id) === String(p.waiter_id))) throw rule_error("mesero_invalido", `Pago ${n}: el mesero no atiende esta cuenta`, 400);
    if (p.forma === "puntos" && propina > 0) throw rule_error("propina_con_puntos", `Pago ${n}: la propina no se paga con puntos`, 400);
    let recibido = 0;
    let cambio = 0;
    if (p.forma === "efectivo") {
      recibido = p.recibido_cents ?? monto + propina;
      if (!is_int(recibido) || recibido < monto + propina) throw rule_error("recibido_insuficiente", `Pago ${n}: el efectivo recibido no cubre monto y propina`);
      cambio = recibido - monto - propina;
    }
    const ts = now_iso();
    prepared.push({
      cambio,
      row: {
        id: new_id("rpay"),
        check_id,
        forma: p.forma,
        monto_cents: monto,
        propina_cents: propina,
        parte: p.parte ?? (p.comensal !== undefined ? `Comensal ${p.comensal}` : null),
        waiter_id: p.waiter_id ?? null,
        pos_session_id: session ? String(session.id) : null,
        pagado_en: ts,
        recibido_cents: recibido,
        cambio_cents: cambio,
        line_ids,
        comensal: p.comensal ?? 0,
        estado: "valida",
        created_by: actor,
        updated_by: actor,
        created_at: ts,
        updated_at: ts,
      },
    });
  }
  if (applied > r.pendiente_cents) throw rule_error("excede_pendiente", `Los pagos (${applied}) exceden lo pendiente (${r.pendiente_cents})`);
  const con_puntos = prepared.filter((x) => x.row.forma === "puntos");
  const puntos = await validar_canje(data, r.check, con_puntos.map((x) => Number(x.row.monto_cents)));
  con_puntos.forEach((x, i) => (x.row.puntos_usados = puntos[i]));
  const saved: DomainRow[] = [];
  for (const { row } of prepared) {
    const ins = await data.insert(T_PAY, row);
    saved.push(ins);
    if (row.forma === "puntos") await aplicar_canje(data, actor, r.check, ins, Number(row.puntos_usados));
    await audit(data, { check_id, accion: "cobrar", usuario: actor, despues: { pago_id: row.id, forma: row.forma, monto_cents: row.monto_cents, propina_cents: row.propina_cents, parte: row.parte } });
  }
  const after = await resumen(data, check_id);
  await data.update(T_CHECK, { id: check_id }, { propina_cents: after.propina_cents, updated_by: actor, updated_at: now_iso() });
  await recompute_check(data, check_id);
  let cerrada = false;
  if (after.pendiente_cents === 0) {
    await set_account_state(data, actor, check_id, "pagada");
    cerrada = true;
  }
  let lealtad: Awaited<ReturnType<typeof acreditar_cuenta>> = null;
  if (cerrada) lealtad = await acreditar_cuenta(data, actor, check_id).catch(() => null);
  const final = await get_check(data, check_id);
  void waiters;
  return {
    cuenta: final,
    pagos: saved,
    pagado_cents: after.pagado_cents,
    pendiente_cents: after.pendiente_cents,
    propina_cents: after.propina_cents,
    cambio_cents: prepared.reduce((sum, p) => sum + p.cambio, 0),
    cerrada,
    ...(lealtad ? { lealtad } : {}),
  };
}

/** Anula un pago de una cuenta aún abierta (motivo obligatorio, queda en bitácora). */
export async function anular_pago(data: KirletDataClient, actor: string | null, payment_id: string, motivo: string) {
  const pay = await data.findOne(T_PAY, { id: payment_id });
  if (!pay) throw rule_error("pago_no_encontrado", "El pago no existe", 404);
  if ((pay.estado ?? "valida") !== "valida") throw rule_error("pago_anulado", "El pago ya estaba anulado");
  if (!motivo?.trim()) throw rule_error("motivo_requerido", "Anular un pago requiere motivo", 400);
  const check = await get_check(data, String(pay.check_id));
  if (check.estado_cuenta !== "por_cobrar" && check.estado_cuenta !== "ocupada") throw rule_error("cuenta_cerrada", "La cuenta ya está cerrada; reábrela con el permiso correspondiente");
  const ts = now_iso();
  await data.update(T_PAY, { id: payment_id }, { estado: "anulada", anulado_en: ts, anulado_por: actor, anulado_motivo: motivo.trim(), updated_by: actor, updated_at: ts });
  await devolver_canje(data, actor, pay);
  await audit(data, { check_id: String(check.id), accion: "cobrar", usuario: actor, motivo: motivo.trim(), antes: { pago_id: payment_id, monto_cents: pay.monto_cents, forma: pay.forma }, despues: { anulado: true } });
  const after = await resumen(data, String(check.id));
  await data.update(T_CHECK, { id: String(check.id) }, { propina_cents: after.propina_cents, updated_at: now_iso() });
  await recompute_check(data, String(check.id));
  return { pendiente_cents: after.pendiente_cents, pagado_cents: after.pagado_cents };
}

// ── Listas de precios ─────────────────────────────────────────────────────────

export async function price_in_list(data: KirletDataClient, list_id: string, product_id: string): Promise<number | null> {
  const rows = await data.findMany("rest_price_list_item", { where: { list_id, product_id }, limit: 2 });
  const row = rows[0];
  return row ? Number(row.precio_cents) : null;
}

/** Cambia la lista de precios de la cuenta y reprecia los platillos que la lista define (solo sin pagos). */
export async function aplicar_lista(data: KirletDataClient, actor: string | null, check_id: string, list_id: string | null) {
  const check = await get_check(data, check_id);
  if (check.estado_cuenta !== "ocupada" && check.estado_cuenta !== "por_cobrar") throw rule_error("cuenta_cerrada", "La cuenta ya no está abierta");
  if ((await valid_payments(data, check_id)).length > 0) throw rule_error("cuenta_con_pagos", "No se cambia la lista de precios de una cuenta con pagos");
  if (list_id) {
    const list = await data.findOne("rest_price_list", { id: list_id });
    if (!list || list.is_active === false) throw rule_error("lista_no_encontrada", "La lista de precios no existe o está inactiva", 404);
  }
  const changes: Array<{ line_id: string; antes: number; despues: number }> = [];
  const lines = (await data.findMany(T_LINE, { where: { check_id }, limit: 5000 })).filter((l) => l.estado_linea !== "cancelado");
  for (const l of lines) {
    const precio = list_id ? await price_in_list(data, list_id, String(l.product_id)) : null;
    if (precio === null || precio === Number(l.precio_cents)) continue;
    await data.update(T_LINE, { id: String(l.id) }, { precio_cents: precio, updated_by: actor, updated_at: now_iso() });
    changes.push({ line_id: String(l.id), antes: Number(l.precio_cents), despues: precio });
  }
  await data.update(T_CHECK, { id: check_id }, { lista_precios: list_id, updated_by: actor, updated_at: now_iso() });
  await recompute_check(data, check_id);
  await audit(data, { check_id, accion: "modificar", usuario: actor, antes: { lista_precios: check.lista_precios ?? null }, despues: { lista_precios: list_id, precios_cambiados: changes } });
  return { lista_precios: list_id, cambios: changes, cuenta: await get_check(data, check_id) };
}
