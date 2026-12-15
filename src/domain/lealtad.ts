import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { audit } from "./audit.ts";
import { rule_error } from "./errors.ts";
import { effective_settings } from "./settings.ts";

/** Lealtad (fase 3, #499): clientes frecuentes y puntos. Los puntos se ganan al cobrar y se canjean como forma de pago «puntos». */

export const NIVELES = [
  { clave: "oro", nombre: "Oro", gasto_min_cents: 1_500_000, multiplicador: 1.5 },
  { clave: "plata", nombre: "Plata", gasto_min_cents: 500_000, multiplicador: 1.25 },
  { clave: "bronce", nombre: "Bronce", gasto_min_cents: 0, multiplicador: 1 },
] as const;

export function nivel_de(gasto_cents: number) {
  return NIVELES.find((n) => gasto_cents >= n.gasto_min_cents) ?? NIVELES[NIVELES.length - 1]!;
}

const norm_tel = (t: unknown) => String(t ?? "").replace(/\D/g, "");

export type ClienteInput = { name?: string; telefono?: string; email?: string; fiscal?: Record<string, unknown> | null; notas?: string };

export async function crear_cliente(data: KirletDataClient, actor: string | null, input: ClienteInput): Promise<DomainRow> {
  const name = String(input.name ?? "").trim();
  if (!name) throw rule_error("nombre_requerido", "El nombre del cliente es obligatorio", 400);
  const tel = norm_tel(input.telefono);
  if (input.telefono && tel.length < 8) throw rule_error("telefono_invalido", "El teléfono debe tener al menos 8 dígitos", 400);
  if (tel) {
    const dup = (await data.findMany("rest_customer", { where: { telefono: tel }, limit: 1 }))[0];
    if (dup) throw rule_error("cliente_duplicado", `Ya existe un cliente con ese teléfono (${String(dup.name)})`, 409);
  }
  if (input.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.email)) throw rule_error("email_invalido", "Correo inválido", 400);
  const ts = now_iso();
  return data.insert("rest_customer", {
    id: new_id("rcus"),
    name,
    telefono: tel || null,
    email: input.email?.trim() || null,
    fiscal: input.fiscal ?? null,
    puntos: 0,
    puntos_ganados_total: 0,
    visitas: 0,
    gasto_total_cents: 0,
    nivel: "bronce",
    ultima_visita: null,
    notas: input.notas ?? null,
    is_active: true,
    created_by: actor,
    updated_by: actor,
    created_at: ts,
    updated_at: ts,
  });
}

export async function get_cliente(data: KirletDataClient, id: string): Promise<DomainRow> {
  const c = await data.findOne("rest_customer", { id });
  if (!c || c.is_active === false) throw rule_error("cliente_no_encontrado", "El cliente no existe", 404);
  return c;
}

export async function buscar_clientes(data: KirletDataClient, q: string): Promise<DomainRow[]> {
  const needle = q.trim().toLowerCase();
  const digits = norm_tel(q);
  const rows = (await data.findMany("rest_customer", { limit: 5000 })).filter((c) => c.is_active !== false);
  return rows.filter((c) => !needle || String(c.name).toLowerCase().includes(needle) || (digits.length >= 4 && String(c.telefono ?? "").includes(digits))).slice(0, 50);
}

async function move(data: KirletDataClient, actor: string | null, c: DomainRow, tipo: string, puntos: number, extra: { check_id?: string; payment_id?: string; nota?: string }): Promise<DomainRow> {
  const saldo = Number(c.puntos) + puntos;
  if (saldo < 0) throw rule_error("puntos_insuficientes", `El cliente solo tiene ${c.puntos} puntos`);
  const ts = now_iso();
  await data.insert("rest_loyalty_move", { id: new_id("rlmv"), customer_id: String(c.id), check_id: extra.check_id ?? null, payment_id: extra.payment_id ?? null, tipo, puntos, saldo, nota: extra.nota ?? null, hecho_en: ts, created_by: actor, updated_by: actor, created_at: ts, updated_at: ts });
  return (await data.update("rest_customer", { id: String(c.id) }, { puntos: saldo, ...(puntos > 0 && tipo === "ganar" ? { puntos_ganados_total: Number(c.puntos_ganados_total ?? 0) + puntos } : {}), updated_by: actor, updated_at: ts })) ?? c;
}

/** Liga un cliente frecuente a la cuenta (por id o teléfono); sus datos fiscales se copian solo si la cuenta no tiene cliente fiscal. */
export async function ligar_cliente(data: KirletDataClient, actor: string | null, check_id: string, ref: { customer_id?: string; telefono?: string } | null) {
  const check = await data.findOne("rest_check", { id: check_id });
  if (!check) throw rule_error("cuenta_no_encontrada", "La cuenta no existe", 404);
  if (check.estado_cuenta === "cancelada" || check.estado_cuenta === "unida") throw rule_error("cuenta_cerrada", "La cuenta no admite cliente");
  if (check.estado_cuenta === "pagada") throw rule_error("cuenta_cerrada", "La cuenta ya está pagada");
  if (ref === null) {
    await data.update("rest_check", { id: check_id }, { customer_id: null, updated_by: actor, updated_at: now_iso() });
    return { cliente: null };
  }
  let c: DomainRow | undefined;
  if (ref.customer_id) c = await get_cliente(data, ref.customer_id);
  else if (ref.telefono) c = (await data.findMany("rest_customer", { where: { telefono: norm_tel(ref.telefono) }, limit: 1 }))[0];
  if (!c) throw rule_error("cliente_no_encontrado", "No hay un cliente con esos datos", 404);
  const patch: Record<string, unknown> = { customer_id: String(c.id), updated_by: actor, updated_at: now_iso() };
  const cur = (check.cliente ?? null) as Record<string, unknown> | null;
  if (!cur && c.fiscal && typeof c.fiscal === "object") patch.cliente = c.fiscal;
  await data.update("rest_check", { id: check_id }, patch);
  await audit(data, { check_id, accion: "lealtad", usuario: actor, despues: { cliente: c.id, nombre: c.name } });
  return { cliente: c };
}

async function ajustes_lealtad(data: KirletDataClient, branch_id: string) {
  const s = await effective_settings(data, branch_id);
  return { activa: s.lealtad_activa === true, pesos_por_punto: Number(s.lealtad_pesos_por_punto), valor_punto_cents: Number(s.lealtad_valor_punto_cents), canje_minimo: Number(s.lealtad_canje_minimo) };
}

/** Puntos que ganaría una venta (sin contar lo pagado con puntos). */
export function puntos_de(venta_cents: number, pesos_por_punto: number, multiplicador: number): number {
  return Math.floor((venta_cents / (pesos_por_punto * 100)) * multiplicador);
}

/** Al quedar pagada la cuenta: suma puntos, visita y gasto. Una sola vez por cuenta. */
export async function acreditar_cuenta(data: KirletDataClient, actor: string | null, check_id: string) {
  const check = await data.findOne("rest_check", { id: check_id });
  if (!check?.customer_id) return null;
  const a = await ajustes_lealtad(data, String(check.branch_id ?? ""));
  if (!a.activa) return null;
  const done = (await data.findMany("rest_loyalty_move", { where: { check_id, tipo: "ganar" }, limit: 1 }))[0];
  if (done) return null;
  const c = await get_cliente(data, String(check.customer_id));
  const pays = (await data.findMany("rest_payment", { where: { check_id }, limit: 5000 })).filter((p) => (p.estado ?? "valida") === "valida");
  const base = pays.filter((p) => p.forma !== "puntos").reduce((s, p) => s + Number(p.monto_cents), 0);
  const total = pays.reduce((s, p) => s + Number(p.monto_cents), 0);
  const nivel = nivel_de(Number(c.gasto_total_cents ?? 0));
  const puntos = puntos_de(base, a.pesos_por_punto, nivel.multiplicador);
  let upd = await move(data, actor, c, "ganar", puntos, { check_id, nota: `Cuenta ${String(check.folio)} · nivel ${nivel.nombre}` });
  const gasto = Number(c.gasto_total_cents ?? 0) + total;
  upd = (await data.update("rest_customer", { id: String(c.id) }, { visitas: Number(c.visitas ?? 0) + 1, gasto_total_cents: gasto, nivel: nivel_de(gasto).clave, ultima_visita: now_iso(), updated_at: now_iso() })) ?? upd;
  await audit(data, { check_id, accion: "lealtad", usuario: actor, despues: { cliente: c.id, puntos_ganados: puntos, saldo: upd.puntos } });
  return { puntos_ganados: puntos, saldo: Number(upd.puntos), nivel: String(upd.nivel) };
}

/** Valida los pagos con puntos antes de guardarlos; devuelve cuántos puntos pide cada pago. */
export async function validar_canje(data: KirletDataClient, check: DomainRow, montos_cents: number[]): Promise<number[]> {
  if (montos_cents.length === 0) return [];
  const a = await ajustes_lealtad(data, String(check.branch_id ?? ""));
  if (!a.activa) throw rule_error("lealtad_desactivada", "El programa de lealtad está desactivado en los ajustes");
  if (!check.customer_id) throw rule_error("cliente_lealtad_requerido", "Liga un cliente frecuente a la cuenta para pagar con puntos", 400);
  const c = await get_cliente(data, String(check.customer_id));
  const puntos = montos_cents.map((m) => Math.ceil(m / a.valor_punto_cents));
  const suma = puntos.reduce((s, p) => s + p, 0);
  if (suma > Number(c.puntos)) throw rule_error("puntos_insuficientes", `El cliente tiene ${c.puntos} puntos y el pago pide ${suma}`);
  if (suma < a.canje_minimo) throw rule_error("canje_minimo", `El canje mínimo es de ${a.canje_minimo} puntos`);
  return puntos;
}

export async function aplicar_canje(data: KirletDataClient, actor: string | null, check: DomainRow, payment: DomainRow, puntos: number) {
  const c = await get_cliente(data, String(check.customer_id));
  const upd = await move(data, actor, c, "canjear", -puntos, { check_id: String(check.id), payment_id: String(payment.id), nota: `Pago con puntos · cuenta ${String(check.folio)}` });
  await audit(data, { check_id: String(check.id), accion: "lealtad", usuario: actor, despues: { cliente: c.id, puntos_canjeados: puntos, saldo: upd.puntos } });
}

export async function devolver_canje(data: KirletDataClient, actor: string | null, payment: DomainRow) {
  const puntos = Number(payment.puntos_usados ?? 0);
  if (puntos <= 0) return;
  const check = await data.findOne("rest_check", { id: String(payment.check_id) });
  if (!check?.customer_id) return;
  const c = await data.findOne("rest_customer", { id: String(check.customer_id) });
  if (!c) return;
  await move(data, actor, c, "reversa", puntos, { check_id: String(check.id), payment_id: String(payment.id), nota: "Pago con puntos anulado" });
}

export async function ajustar_puntos(data: KirletDataClient, actor: string | null, customer_id: string, puntos: number, nota: string) {
  if (!Number.isInteger(puntos) || puntos === 0) throw rule_error("puntos_invalidos", "Los puntos son un entero distinto de 0", 400);
  if (!nota?.trim()) throw rule_error("motivo_requerido", "El ajuste de puntos necesita motivo", 400);
  const c = await get_cliente(data, customer_id);
  return move(data, actor, c, "ajuste", puntos, { nota: nota.trim() });
}

export async function estado_cliente(data: KirletDataClient, id: string) {
  const c = await get_cliente(data, id);
  const a = await ajustes_lealtad(data, "");
  const movs = (await data.findMany("rest_loyalty_move", { where: { customer_id: id }, limit: 500 })).sort((x, y) => String(y.hecho_en).localeCompare(String(x.hecho_en)));
  const nivel = nivel_de(Number(c.gasto_total_cents ?? 0));
  const sig = [...NIVELES].reverse().find((n) => n.gasto_min_cents > Number(c.gasto_total_cents ?? 0));
  return {
    cliente: c,
    nivel: nivel.nombre,
    multiplicador: nivel.multiplicador,
    siguiente_nivel: sig ? { nombre: sig.nombre, falta_cents: sig.gasto_min_cents - Number(c.gasto_total_cents ?? 0) } : null,
    valor_puntos_cents: Number(c.puntos) * a.valor_punto_cents,
    movimientos: movs,
  };
}

/** Clientes frecuentes: ordenados por visitas y gasto. */
export async function frecuentes(data: KirletDataClient, minimo_visitas = 2, limite = 50) {
  const rows = (await data.findMany("rest_customer", { limit: 10000 })).filter((c) => c.is_active !== false && Number(c.visitas ?? 0) >= minimo_visitas);
  return rows.sort((a, b) => Number(b.visitas) - Number(a.visitas) || Number(b.gasto_total_cents) - Number(a.gasto_total_cents)).slice(0, limite);
}
