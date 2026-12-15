import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { audit } from "./audit.ts";
import { rule_error } from "./errors.ts";

/** Corte de caja diario contra fondo inicial (#497 req. 10). Conteo por denominación en pesos. */

export const DENOMINACIONES = ["1000", "500", "200", "100", "50", "20", "10", "5", "2", "1", "0.5"] as const;
const T_SESSION = "rest_cash_session";
const T_MOV = "rest_cash_movement";

/** `{ "500": 2, "20": 3 }` → centavos. Rechaza denominaciones o cantidades inválidas. */
export function count_cents(conteo: unknown): number {
  if (conteo === null || conteo === undefined) return 0;
  if (typeof conteo !== "object" || Array.isArray(conteo)) throw rule_error("conteo_invalido", "El conteo es un objeto denominación → cantidad", 400);
  let total = 0;
  for (const [den, qty] of Object.entries(conteo as Record<string, unknown>)) {
    if (!(DENOMINACIONES as readonly string[]).includes(den)) throw rule_error("conteo_invalido", `Denominación «${den}» no válida`, 400);
    if (typeof qty !== "number" || !Number.isInteger(qty) || qty < 0) throw rule_error("conteo_invalido", `Cantidad inválida en «${den}»`, 400);
    total += Math.round(Number(den) * 100) * qty;
  }
  return total;
}

export async function sesion_abierta(data: KirletDataClient, branch_id = ""): Promise<DomainRow | null> {
  const rows = await data.findMany(T_SESSION, { where: { estado: "abierta" }, limit: 50 });
  return rows.find((r) => String(r.branch_id ?? "") === branch_id) ?? null;
}

async function next_folio(data: KirletDataClient, branch_id: string): Promise<string> {
  const rows = await data.findMany(T_SESSION, { limit: 100000 });
  let max = 0;
  for (const r of rows) if (String(r.branch_id ?? "") === branch_id) max = Math.max(max, Number(String(r.folio).replace(/\D/g, "")) || 0);
  return `C-${String(max + 1).padStart(4, "0")}`;
}

export type AbrirInput = { branch_id?: string; fondo_inicial_cents?: number; conteo?: Record<string, number>; pos_session_id?: string | null };

export async function abrir_caja(data: KirletDataClient, actor: string | null, input: AbrirInput) {
  const branch = input.branch_id ?? "";
  if (await sesion_abierta(data, branch)) throw rule_error("caja_abierta", "Ya hay una caja abierta en esta sucursal");
  const contado = input.conteo ? count_cents(input.conteo) : 0;
  const fondo = input.fondo_inicial_cents ?? contado;
  if (!Number.isInteger(fondo) || fondo < 0) throw rule_error("fondo_invalido", "El fondo inicial debe ser un entero de centavos", 400);
  if (input.conteo && input.fondo_inicial_cents !== undefined && contado !== fondo) throw rule_error("fondo_no_cuadra", `El conteo (${contado}) no coincide con el fondo (${fondo})`, 400);
  const ts = now_iso();
  const row = await data.insert(T_SESSION, {
    id: new_id("rcas"),
    branch_id: branch,
    folio: await next_folio(data, branch),
    estado: "abierta",
    fondo_inicial_cents: fondo,
    conteo_apertura: input.conteo ?? null,
    pos_session_id: input.pos_session_id ?? null,
    abierta_en: ts,
    abierta_por: actor,
    created_by: actor,
    created_at: ts,
    updated_at: ts,
  });
  await audit(data, { accion: "estado", usuario: actor, motivo: `Apertura de caja ${row.folio}`, despues: { caja: row.id, fondo_inicial_cents: fondo } });
  return row;
}

export async function movimiento_caja(data: KirletDataClient, actor: string | null, input: { branch_id?: string; tipo: string; monto_cents: number; concepto: string }) {
  const s = await sesion_abierta(data, input.branch_id ?? "");
  if (!s) throw rule_error("caja_cerrada", "Abre la caja antes de registrar movimientos");
  if (input.tipo !== "entrada" && input.tipo !== "salida") throw rule_error("tipo_invalido", "El movimiento es entrada o salida", 400);
  if (!Number.isInteger(input.monto_cents) || input.monto_cents <= 0) throw rule_error("monto_invalido", "El monto debe ser un entero de centavos mayor a 0", 400);
  if (!input.concepto?.trim()) throw rule_error("concepto_requerido", "Indica el concepto del movimiento", 400);
  if (input.tipo === "salida") {
    const e = await esperado(data, s);
    if (input.monto_cents > e.esperado_efectivo_cents) throw rule_error("saldo_insuficiente", "La salida es mayor que el efectivo esperado en caja");
  }
  const ts = now_iso();
  const row = await data.insert(T_MOV, { id: new_id("rcmv"), session_id: String(s.id), tipo: input.tipo, monto_cents: input.monto_cents, concepto: input.concepto.trim(), usuario: actor, hecho_en: ts, created_by: actor, created_at: ts, updated_at: ts });
  await audit(data, { accion: "estado", usuario: actor, motivo: `Caja ${s.folio}: ${input.tipo} ${input.concepto.trim()}`, despues: { movimiento: row.id, monto_cents: input.monto_cents } });
  return row;
}

/** Efectivo esperado = fondo + cobros en efectivo (neto de cambio, con propina) + entradas − salidas. */
export async function esperado(data: KirletDataClient, s: DomainRow) {
  const pays = (await data.findMany("rest_payment", { where: { pos_session_id: String(s.id) }, limit: 100000 })).filter((p) => (p.estado ?? "valida") === "valida");
  const movs = await data.findMany(T_MOV, { where: { session_id: String(s.id) }, limit: 100000 });
  const por_forma: Record<string, { ventas_cents: number; propinas_cents: number; pagos: number }> = {};
  for (const p of pays) {
    const f = (por_forma[String(p.forma)] ??= { ventas_cents: 0, propinas_cents: 0, pagos: 0 });
    f.ventas_cents += Number(p.monto_cents);
    f.propinas_cents += Number(p.propina_cents ?? 0);
    f.pagos += 1;
  }
  const ef = por_forma.efectivo;
  const cobros_efectivo = ef ? ef.ventas_cents + ef.propinas_cents : 0;
  const entradas = movs.filter((m) => m.tipo === "entrada").reduce((a, m) => a + Number(m.monto_cents), 0);
  const salidas = movs.filter((m) => m.tipo === "salida").reduce((a, m) => a + Number(m.monto_cents), 0);
  const fondo = Number(s.fondo_inicial_cents ?? 0);
  return {
    fondo_inicial_cents: fondo,
    cobros_efectivo_cents: cobros_efectivo,
    entradas_cents: entradas,
    salidas_cents: salidas,
    esperado_efectivo_cents: fondo + cobros_efectivo + entradas - salidas,
    por_forma,
    ventas_cents: Object.values(por_forma).reduce((a, f) => a + f.ventas_cents, 0),
    propinas_cents: Object.values(por_forma).reduce((a, f) => a + f.propinas_cents, 0),
    movimientos: movs,
  };
}

export async function caja_actual(data: KirletDataClient, branch_id = "") {
  const s = await sesion_abierta(data, branch_id);
  if (!s) return null;
  return { sesion: s, ...(await esperado(data, s)) };
}

export async function cerrar_caja(data: KirletDataClient, actor: string | null, input: { branch_id?: string; conteo: Record<string, number>; notas?: string }) {
  const s = await sesion_abierta(data, input.branch_id ?? "");
  if (!s) throw rule_error("caja_cerrada", "No hay una caja abierta");
  if (!input.conteo) throw rule_error("conteo_requerido", "El corte pide el conteo por denominación", 400);
  const contado = count_cents(input.conteo);
  const e = await esperado(data, s);
  const diferencia = contado - e.esperado_efectivo_cents;
  const pendientes = (await data.findMany("rest_check", { where: { estado_cuenta: "por_cobrar" }, limit: 5000 })).filter((c) => String(c.branch_id ?? "") === String(s.branch_id ?? "")).length;
  const ts = now_iso();
  const resumen = { ...e, movimientos: undefined, cuentas_por_cobrar: pendientes };
  const row =
    (await data.update(T_SESSION, { id: String(s.id) }, {
      estado: "cerrada",
      cerrada_en: ts,
      cerrada_por: actor,
      conteo_cierre: input.conteo,
      esperado_efectivo_cents: e.esperado_efectivo_cents,
      contado_cents: contado,
      diferencia_cents: diferencia,
      resumen,
      notas: input.notas ?? null,
      updated_by: actor,
      updated_at: ts,
    })) ?? s;
  await audit(data, { accion: "estado", usuario: actor, motivo: `Corte de caja ${s.folio}`, despues: { caja: s.id, esperado_cents: e.esperado_efectivo_cents, contado_cents: contado, diferencia_cents: diferencia } });
  return { sesion: row, ...e, contado_cents: contado, diferencia_cents: diferencia, cuentas_por_cobrar: pendientes };
}
