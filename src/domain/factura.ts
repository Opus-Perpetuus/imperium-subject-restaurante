import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { call_subject, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { audit } from "./audit.ts";
import { get_check } from "./checks.ts";
import { pagar, resumen, type PagoInput } from "./cobro.ts";
import { rule_error } from "./errors.ts";
import { effective_settings } from "./settings.ts";

/**
 * Cliente opcional y solicitud de CFDI 4.0 (#497). No hay otro módulo de facturación: se crea un
 * `cfdi-document` en `subject-facturacion-electronica`, que timbra con el PAC (núcleo `pac.ts`).
 */

export const FACTURACION = "subject-facturacion-electronica";
const RFC = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;
const CP = /^\d{5}$/;
const FORMA_SAT: Record<string, string> = { efectivo: "01", tarjeta: "04", transferencia: "03", puntos: "99" };

export type Cliente = { rfc: string; razon_social: string; regimen_fiscal: string; codigo_postal: string; uso_cfdi?: string; email?: string; contact_id?: string | null };
export type InvoiceSink = (doc: Record<string, unknown>) => Promise<{ id: string; estado?: string }>;

const default_sink: InvoiceSink = async (doc) => {
  const out = await call_subject<{ data?: { id?: string; status?: string }; id?: string }>(FACTURACION, "POST /cfdi-document", { body: doc });
  const row = (out.data ?? out) as { id?: string; status?: string };
  return { id: String(row.id ?? ""), estado: row.status ?? "borrador" };
};
let sink: InvoiceSink = default_sink;
export function set_invoice_sink(fn: InvoiceSink | null): void {
  sink = fn ?? default_sink;
}

export function validar_cliente(c: Partial<Cliente> | null | undefined): Cliente {
  if (!c) throw rule_error("cliente_requerido", "Faltan los datos fiscales del cliente", 400);
  const rfc = String(c.rfc ?? "").trim().toUpperCase();
  if (!RFC.test(rfc)) throw rule_error("rfc_invalido", "RFC con formato inválido", 400);
  const razon = String(c.razon_social ?? "").trim().toUpperCase();
  if (!razon) throw rule_error("razon_social_requerida", "La razón social es obligatoria (CFDI 4.0, tal como en la constancia)", 400);
  const regimen = String(c.regimen_fiscal ?? "").trim();
  if (!/^\d{3}$/.test(regimen)) throw rule_error("regimen_invalido", "El régimen fiscal es la clave SAT de 3 dígitos", 400);
  const cp = String(c.codigo_postal ?? "").trim();
  if (!CP.test(cp)) throw rule_error("codigo_postal_invalido", "El código postal fiscal son 5 dígitos", 400);
  const email = c.email ? String(c.email).trim() : undefined;
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw rule_error("email_invalido", "Correo inválido", 400);
  return { rfc, razon_social: razon, regimen_fiscal: regimen, codigo_postal: cp, uso_cfdi: String(c.uso_cfdi ?? "G03").trim().toUpperCase(), ...(email ? { email } : {}), contact_id: c.contact_id ?? null };
}

export async function asignar_cliente(data: KirletDataClient, actor: string | null, check_id: string, input: Partial<Cliente> | null) {
  const check = await get_check(data, check_id);
  const s = await effective_settings(data, String(check.branch_id ?? ""));
  if (s.cliente_factura !== true) throw rule_error("cliente_desactivado", "El cliente para factura está desactivado en los ajustes");
  if (check.estado_cuenta === "cancelada" || check.estado_cuenta === "unida") throw rule_error("cuenta_cerrada", "La cuenta no admite cliente");
  const prev = (check.cliente ?? null) as Record<string, unknown> | null;
  if (prev?.factura) throw rule_error("ya_facturada", "La cuenta ya tiene factura solicitada; el cliente no cambia");
  const cliente = input === null ? null : validar_cliente(input);
  const next = cliente ? { ...cliente, ...(prev?.factura ? { factura: prev.factura } : {}) } : null;
  const row = (await data.update("rest_check", { id: check_id }, { cliente: next, contact_id: cliente?.contact_id ?? null, updated_by: actor, updated_at: now_iso() })) ?? check;
  await audit(data, { check_id, accion: "modificar", usuario: actor, antes: { cliente: prev ? { rfc: prev.rfc } : null }, despues: { cliente: cliente ? { rfc: cliente.rfc } : null } });
  return row;
}

export async function solicitar_factura(data: KirletDataClient, actor: string | null, check_id: string) {
  const r = await resumen(data, check_id);
  const check = r.check;
  if (check.estado_cuenta !== "pagada") throw rule_error("cuenta_no_pagada", "Solo se factura una cuenta pagada");
  const cliente = (check.cliente ?? null) as (Cliente & { factura?: unknown }) | null;
  if (!cliente?.rfc) throw rule_error("cliente_requerido", "La cuenta no tiene cliente para facturar", 400);
  if (cliente.factura) throw rule_error("ya_facturada", "La cuenta ya tiene factura solicitada");
  const total = r.subtotal_cents; // la propina no se factura (no es parte de la venta)
  const formas = [...new Set(r.pagos.map((p) => FORMA_SAT[String(p.forma)] ?? "99"))];
  const doc = {
    name: `Restaurante ${String(check.folio)}`,
    status: "borrador",
    flow_direction: "emitida",
    source_type: "restaurante",
    source_id: String(check.id),
    receptor_rfc: cliente.rfc,
    receptor_nombre: cliente.razon_social,
    contacto: cliente.contact_id ?? null,
    total: total / 100,
    payload: {
      version: "4.0",
      tipo_comprobante: "I",
      metodo_pago: "PUE",
      forma_pago: formas.length === 1 ? formas[0] : "99",
      moneda: "MXN",
      uso_cfdi: cliente.uso_cfdi ?? "G03",
      receptor: { rfc: cliente.rfc, nombre: cliente.razon_social, regimen_fiscal: cliente.regimen_fiscal, codigo_postal: cliente.codigo_postal, email: cliente.email ?? null },
      conceptos: r.lines.map((l: DomainRow) => ({ descripcion: String(l.product_name ?? l.product_id), cantidad: Number(l.cantidad), valor_unitario: Number(l.precio_cents) / 100, importe: Math.round(Number(l.cantidad) * Number(l.precio_cents)) / 100 })),
      propina_no_facturada: r.propina_cents / 100,
    },
  };
  let res: { id: string; estado?: string };
  try {
    res = await sink(doc);
  } catch (e) {
    throw rule_error("facturacion_no_disponible", `No se pudo enviar a facturación: ${e instanceof Error ? e.message : String(e)}`, 502);
  }
  const factura = { document_id: res.id, estado: res.estado ?? "borrador", solicitada_en: now_iso(), solicitada_por: actor };
  await data.update("rest_check", { id: check_id }, { cliente: { ...cliente, factura }, updated_by: actor, updated_at: now_iso() });
  await audit(data, { check_id, accion: "facturar", usuario: actor, despues: { documento_cfdi: res.id, rfc: cliente.rfc, total_cents: total } });
  return { factura, documento: doc };
}

// ── CFDI en un clic (fase 2, #499) ─────────────────────────────────────────────

export type StatusSource = (document_id: string) => Promise<{ estado?: string; uuid?: string | null } | null>;
const default_status: StatusSource = async (id) => {
  const out = await call_subject<{ data?: { status?: string; uuid?: string | null }; status?: string; uuid?: string | null }>(FACTURACION, `GET /cfdi-document/${id}`, {});
  const row = (out.data ?? out) as { status?: string; uuid?: string | null };
  return { estado: row.status, uuid: row.uuid ?? null };
};
let status_source: StatusSource = default_status;
export function set_invoice_status_source(fn: StatusSource | null): void {
  status_source = fn ?? default_status;
}

export type FacturaUnClic = { cliente?: Partial<Cliente> | null; customer_id?: string; guardar_en_cliente?: boolean };

/**
 * Un clic: toma los datos fiscales de lo que se mande, de la cuenta o del cliente frecuente ligado, y
 * crea el CFDI 4.0 en la facturación existente. Si ya estaba solicitada devuelve la misma (no duplica).
 */
export async function facturar_un_clic(data: KirletDataClient, actor: string | null, check_id: string, input: FacturaUnClic = {}) {
  const check = await get_check(data, check_id);
  if (check.estado_cuenta !== "pagada") throw rule_error("cuenta_no_pagada", "Solo se factura una cuenta pagada");
  const prev = (check.cliente ?? null) as (Cliente & { factura?: { document_id?: string; estado?: string } }) | null;
  if (prev?.factura) return { ya_solicitada: true, factura: prev.factura };
  let fuente: Partial<Cliente> | null = input.cliente ?? (prev?.rfc ? prev : null);
  const cid = input.customer_id ?? (check.customer_id ? String(check.customer_id) : "");
  let customer: DomainRow | null = null;
  if (cid) customer = await data.findOne("rest_customer", { id: cid });
  if (!fuente && customer?.fiscal && typeof customer.fiscal === "object") fuente = customer.fiscal as Partial<Cliente>;
  if (!fuente) throw rule_error("cliente_requerido", "No hay datos fiscales: manda el cliente (RFC, razón social, régimen, CP) o liga un cliente con datos fiscales", 400);
  const cliente = validar_cliente(fuente);
  await data.update("rest_check", { id: check_id }, { cliente: { ...cliente, contact_id: cliente.contact_id ?? null }, contact_id: cliente.contact_id ?? null, updated_by: actor, updated_at: now_iso() });
  if (input.guardar_en_cliente && customer) {
    await data.update("rest_customer", { id: String(customer.id) }, { fiscal: cliente, updated_by: actor, updated_at: now_iso() });
  }
  const out = await solicitar_factura(data, actor, check_id);
  return { ya_solicitada: false, factura: out.factura };
}

/** Consulta en Facturación el estado del CFDI de la cuenta (borrador, timbrado, cancelado…) y lo guarda en la cuenta. */
export async function estado_factura(data: KirletDataClient, check_id: string) {
  const check = await get_check(data, check_id);
  const cliente = (check.cliente ?? null) as (Cliente & { factura?: { document_id?: string; estado?: string; uuid?: string | null } }) | null;
  const f = cliente?.factura;
  if (!f?.document_id) return { facturada: false, factura: null };
  let remoto: Awaited<ReturnType<StatusSource>> = null;
  try {
    remoto = await status_source(f.document_id);
  } catch (e) {
    return { facturada: true, factura: f, consulta_error: e instanceof Error ? e.message : String(e) };
  }
  if (remoto && (remoto.estado !== f.estado || (remoto.uuid ?? null) !== (f.uuid ?? null))) {
    const factura = { ...f, estado: remoto.estado ?? f.estado, uuid: remoto.uuid ?? f.uuid ?? null, actualizada_en: now_iso() };
    await data.update("rest_check", { id: check_id }, { cliente: { ...cliente, factura }, updated_at: now_iso() });
    return { facturada: true, factura };
  }
  return { facturada: true, factura: f };
}

/** Cobrar y facturar con un solo clic: registra los pagos y, si la cuenta queda pagada, solicita el CFDI. */
export async function cobrar_y_facturar(data: KirletDataClient, actor: string | null, check_id: string, pagos: PagoInput[], fiscal: FacturaUnClic = {}) {
  const cobro = await pagar(data, actor, check_id, pagos);
  if (!cobro.cerrada) return { ...cobro, factura: null, factura_pendiente: "La cuenta aún tiene saldo; factura cuando quede pagada" };
  try {
    const f = await facturar_un_clic(data, actor, check_id, fiscal);
    return { ...cobro, factura: f.factura, ya_solicitada: f.ya_solicitada };
  } catch (e) {
    // El cobro ya quedó hecho; la factura se reintenta con POST /rest-cobro/:id/factura-un-clic.
    return { ...cobro, factura: null, factura_error: e instanceof Error ? e.message : String(e) };
  }
}
