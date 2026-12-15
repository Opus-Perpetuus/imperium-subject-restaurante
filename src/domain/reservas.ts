import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { audit } from "./audit.ts";
import { open_check } from "./checks.ts";
import { CUENTA_ABIERTA } from "./constants.ts";
import { rule_error } from "./errors.ts";
import { effective_settings } from "./settings.ts";

/** Reservas con lista de espera (fase 2, #499). Una reserva ocupa una mesa durante `duracion_min`; sin mesa libre entra a la lista de espera. */

export const ESTADOS_RESERVA = ["pendiente", "confirmada", "espera", "sentada", "cancelada", "no_llego"] as const;
const ACTIVAS = ["pendiente", "confirmada", "sentada"];
const T = "rest_reservation";

export type ReservaInput = {
  branch_id?: string;
  name?: string;
  telefono?: string;
  personas?: number;
  /** ISO. Sin fecha = llegada sin reserva (ahora). */
  fecha_hora?: string;
  duracion_min?: number;
  customer_id?: string;
  origen?: string;
  notas?: string;
  /** `false`: si no hay mesa responde 409 en vez de formarlo en la lista de espera. */
  lista_espera?: boolean;
};

const ms = (iso: string) => new Date(iso).getTime();
const overlap = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;

async function settings_of(data: KirletDataClient, branch_id: string) {
  const s = await effective_settings(data, branch_id);
  return { activa: s.reservas_activas === true, duracion: Number(s.reservas_duracion_min), tolerancia: Number(s.reservas_tolerancia_min) };
}

async function next_folio(data: KirletDataClient, branch_id: string): Promise<string> {
  const rows = await data.findMany(T, { where: { branch_id }, limit: 100000 });
  const max = rows.reduce((m, r) => Math.max(m, Number(String(r.folio).replace(/\D/g, "")) || 0), 0);
  return `RV-${String(max + 1).padStart(4, "0")}`;
}

/** Mesas aptas y libres para `personas` entre `ini` y `fin`, de menor a mayor capacidad. Ignora la reserva `excepto`. */
export async function mesas_libres(data: KirletDataClient, branch_id: string, personas: number, ini: number, dur_min: number, excepto?: string): Promise<DomainRow[]> {
  const fin = ini + dur_min * 60_000;
  const tables = (await data.findMany("rest_table", { limit: 5000 })).filter((t) => t.is_active !== false && Number(t.capacity) >= personas && (!branch_id || !t.branch_id || String(t.branch_id) === branch_id));
  const res = (await data.findMany(T, { limit: 100000 })).filter((r) => ACTIVAS.includes(String(r.estado)) && r.table_id && String(r.id) !== excepto);
  const now = Date.now();
  const abiertas = new Set((await data.findMany("rest_check", { where: { estado_cuenta: { in: [...CUENTA_ABIERTA] } }, limit: 5000 })).map((c) => String(c.table_id ?? "")));
  const libres = tables.filter((t) => {
    if (res.some((r) => String(r.table_id) === String(t.id) && overlap(ini, fin, ms(String(r.fecha_hora)), ms(String(r.fecha_hora)) + Number(r.duracion_min ?? 90) * 60_000))) return false;
    // Una mesa con cuenta abierta se considera ocupada si la reserva empieza durante su turno típico.
    if (abiertas.has(String(t.id)) && ini < now + dur_min * 60_000) return false;
    return true;
  });
  return libres.sort((a, b) => Number(a.capacity) - Number(b.capacity) || String(a.name).localeCompare(String(b.name)));
}

export async function crear_reserva(data: KirletDataClient, actor: string | null, input: ReservaInput) {
  const branch_id = input.branch_id ?? "";
  const s = await settings_of(data, branch_id);
  if (!s.activa) throw rule_error("reservas_desactivadas", "Las reservas están desactivadas en los ajustes");
  const name = String(input.name ?? "").trim();
  if (!name) throw rule_error("nombre_requerido", "El nombre de quien reserva es obligatorio", 400);
  const personas = input.personas ?? 2;
  if (!Number.isInteger(personas) || personas < 1 || personas > 100) throw rule_error("personas_invalidas", "Personas: entero de 1 a 100", 400);
  const walkin = !input.fecha_hora;
  const ts = now_iso();
  const fecha = input.fecha_hora ?? ts;
  if (Number.isNaN(ms(fecha))) throw rule_error("fecha_invalida", "Fecha y hora inválidas (usa ISO 8601)", 400);
  if (!walkin && ms(fecha) < Date.now() - s.tolerancia * 60_000) throw rule_error("fecha_pasada", "La reserva no puede ser en el pasado", 400);
  const dur = input.duracion_min ?? s.duracion;
  if (!Number.isInteger(dur) || dur < 15 || dur > 480) throw rule_error("duracion_invalida", "Duración de 15 a 480 minutos", 400);
  const libres = await mesas_libres(data, branch_id, personas, ms(fecha), dur);
  const mesa = libres[0] ?? null;
  if (!mesa && input.lista_espera === false) throw rule_error("sin_mesa", "No hay mesa libre para esa hora", 409);
  const todas = (await data.findMany("rest_table", { limit: 5000 })).filter((t) => t.is_active !== false && Number(t.capacity) >= personas);
  if (todas.length === 0) throw rule_error("sin_mesa_capacidad", `Ninguna mesa alcanza para ${personas} personas`, 422);
  let orden = 0;
  if (!mesa) {
    const cola = (await data.findMany(T, { where: { estado: "espera" }, limit: 100000 })).filter((r) => String(r.branch_id ?? "") === branch_id);
    orden = cola.reduce((m, r) => Math.max(m, Number(r.orden_espera ?? 0)), 0) + 1;
  }
  const row = await data.insert(T, {
    id: new_id("rrsv"),
    branch_id,
    folio: await next_folio(data, branch_id),
    name,
    telefono: input.telefono?.replace(/\D/g, "") || null,
    personas,
    fecha_hora: new Date(fecha).toISOString(),
    duracion_min: dur,
    estado: mesa ? (walkin ? "confirmada" : "pendiente") : "espera",
    table_id: mesa ? String(mesa.id) : null,
    customer_id: input.customer_id ?? null,
    origen: input.origen ?? (walkin ? "sin_reserva" : "telefono"),
    orden_espera: orden,
    avisada_en: null,
    check_id: null,
    motivo_cancelacion: null,
    notas: input.notas ?? null,
    created_by: actor,
    updated_by: actor,
    created_at: ts,
    updated_at: ts,
  });
  await audit(data, { accion: "reserva", usuario: actor, motivo: `${String(row.folio)} ${name} ×${personas}`, despues: { reserva: row.id, estado: row.estado, mesa: row.table_id } });
  return { ...row, posicion_espera: mesa ? null : orden, mesa_nombre: mesa ? String(mesa.name) : null };
}

async function get(data: KirletDataClient, id: string): Promise<DomainRow> {
  const r = await data.findOne(T, { id });
  if (!r) throw rule_error("reserva_no_encontrada", "La reserva no existe", 404);
  return r;
}

/** Pasa a mesa a quien espera cuando se libera lugar. Devuelve a quienes hay que avisar. */
export async function promover_espera(data: KirletDataClient, actor: string | null, branch_id: string) {
  const cola = (await data.findMany(T, { where: { estado: "espera" }, limit: 100000 })).filter((r) => String(r.branch_id ?? "") === branch_id).sort((a, b) => Number(a.orden_espera) - Number(b.orden_espera));
  const avisar: DomainRow[] = [];
  for (const r of cola) {
    const ini = Math.max(ms(String(r.fecha_hora)), Date.now());
    const mesa = (await mesas_libres(data, branch_id, Number(r.personas), ini, Number(r.duracion_min ?? 90), String(r.id)))[0];
    if (!mesa) continue;
    const ts = now_iso();
    const upd = (await data.update(T, { id: String(r.id) }, { estado: "confirmada", table_id: String(mesa.id), fecha_hora: new Date(ini).toISOString(), orden_espera: 0, avisada_en: ts, updated_by: actor, updated_at: ts })) ?? r;
    await audit(data, { accion: "reserva", usuario: actor, motivo: `${String(r.folio)} pasa de la lista de espera a la mesa ${String(mesa.name)}`, despues: { reserva: r.id, mesa: mesa.id } });
    avisar.push({ ...upd, mesa_nombre: String(mesa.name) });
  }
  // Reordena la cola que queda (1, 2, 3…).
  const resto = (await data.findMany(T, { where: { estado: "espera" }, limit: 100000 })).filter((r) => String(r.branch_id ?? "") === branch_id).sort((a, b) => Number(a.orden_espera) - Number(b.orden_espera));
  for (const [i, r] of resto.entries()) if (Number(r.orden_espera) !== i + 1) await data.update(T, { id: String(r.id) }, { orden_espera: i + 1, updated_at: now_iso() });
  return avisar;
}

export async function confirmar_reserva(data: KirletDataClient, actor: string | null, id: string) {
  const r = await get(data, id);
  if (r.estado !== "pendiente") throw rule_error("estado_invalido", `Solo se confirma una reserva pendiente (está ${String(r.estado)})`);
  return (await data.update(T, { id }, { estado: "confirmada", updated_by: actor, updated_at: now_iso() })) ?? r;
}

export async function cancelar_reserva(data: KirletDataClient, actor: string | null, id: string, motivo: string, como: "cancelada" | "no_llego" = "cancelada") {
  const r = await get(data, id);
  if (!["pendiente", "confirmada", "espera"].includes(String(r.estado))) throw rule_error("estado_invalido", `No se puede cancelar una reserva ${String(r.estado)}`);
  if (como === "cancelada" && !motivo?.trim()) throw rule_error("motivo_requerido", "Cancelar requiere motivo", 400);
  const upd = (await data.update(T, { id }, { estado: como, motivo_cancelacion: motivo?.trim() || (como === "no_llego" ? "No llegó" : null), table_id: null, orden_espera: 0, updated_by: actor, updated_at: now_iso() })) ?? r;
  await audit(data, { accion: "reserva", usuario: actor, motivo: `${String(r.folio)} ${como}`, antes: { estado: r.estado }, despues: { estado: como } });
  const avisar = await promover_espera(data, actor, String(r.branch_id ?? ""));
  return { reserva: upd, promovidas: avisar };
}

/** Marca como «no llegó» las reservas confirmadas/pendientes que pasaron la tolerancia, y mueve la lista de espera. */
export async function barrer_no_llegadas(data: KirletDataClient, actor: string | null, ahora = Date.now()) {
  const rows = (await data.findMany(T, { limit: 100000 })).filter((r) => (r.estado === "pendiente" || r.estado === "confirmada") && r.table_id);
  const out: DomainRow[] = [];
  for (const r of rows) {
    const s = await settings_of(data, String(r.branch_id ?? ""));
    if (ahora > ms(String(r.fecha_hora)) + s.tolerancia * 60_000) out.push((await cancelar_reserva(data, actor, String(r.id), "Pasó la tolerancia de llegada", "no_llego")).reserva);
  }
  return out;
}

/** Sienta a los invitados: abre la cuenta en su mesa y liga la reserva. */
export async function sentar_reserva(data: KirletDataClient, actor: string | null, id: string, waiters: Array<{ employee_id: string; employee_name?: string }> = []) {
  const r = await get(data, id);
  if (r.estado !== "pendiente" && r.estado !== "confirmada") throw rule_error("estado_invalido", `No se puede sentar una reserva ${String(r.estado)}${r.estado === "espera" ? " (sigue en la lista de espera)" : ""}`);
  if (!r.table_id) throw rule_error("sin_mesa", "La reserva no tiene mesa asignada");
  const cliente = r.customer_id ? await data.findOne("rest_customer", { id: String(r.customer_id) }) : null;
  const check = await open_check(data, actor, { branch_id: String(r.branch_id ?? ""), tipo: "mesa", table_id: String(r.table_id), comensales: Number(r.personas), waiters, canal: "reserva", cliente: cliente?.fiscal && typeof cliente.fiscal === "object" ? (cliente.fiscal as Record<string, unknown>) : null });
  if (r.customer_id) await data.update("rest_check", { id: String(check.id) }, { customer_id: String(r.customer_id) });
  const upd = (await data.update(T, { id }, { estado: "sentada", check_id: String(check.id), updated_by: actor, updated_at: now_iso() })) ?? r;
  await audit(data, { check_id: String(check.id), accion: "reserva", usuario: actor, motivo: `Reserva ${String(r.folio)} sentada`, despues: { reserva: id, mesa: r.table_id } });
  return { reserva: upd, cuenta: check };
}

/** Lista de espera con posición y tiempo estimado (según cuántas mesas aptas hay y la duración típica). */
export async function lista_espera(data: KirletDataClient, branch_id: string) {
  const s = await settings_of(data, branch_id);
  const cola = (await data.findMany(T, { where: { estado: "espera" }, limit: 100000 })).filter((r) => String(r.branch_id ?? "") === branch_id).sort((a, b) => Number(a.orden_espera) - Number(b.orden_espera));
  const mesas = (await data.findMany("rest_table", { limit: 5000 })).filter((t) => t.is_active !== false);
  return cola.map((r, i) => {
    const aptas = Math.max(1, mesas.filter((t) => Number(t.capacity) >= Number(r.personas)).length);
    return { ...r, posicion: i + 1, espera_estimada_min: Math.ceil(((i + 1) * s.duracion) / aptas / 2) };
  });
}

export async function agenda(data: KirletDataClient, branch_id: string, dia: string) {
  const tz = "America/Mexico_City";
  const rows = (await data.findMany(T, { limit: 100000 })).filter((r) => String(r.branch_id ?? "") === branch_id && r.estado !== "espera");
  const local = (iso: string) => new Intl.DateTimeFormat("sv-SE", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
  return rows.filter((r) => local(String(r.fecha_hora)).slice(0, 10) === dia).map((r) => ({ ...r, hora_local: local(String(r.fecha_hora)).slice(11) })).sort((a, b) => String(a.fecha_hora).localeCompare(String(b.fecha_hora)));
}
