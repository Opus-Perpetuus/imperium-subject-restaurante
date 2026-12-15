import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { audit } from "./audit.ts";
import { active_waiters, get_check } from "./checks.ts";
import { preview_order, print_order, type KitchenOrder } from "./comanda.ts";
import { rule_error } from "./errors.ts";
import { is_perfil, PERFILES_INFO, Ticket, type PerfilImpresora } from "./escpos.ts";
import { effective_settings } from "./settings.ts";

/** Plantillas de impresión (plan §7): cuatro documentos, cada uno con su plantilla ESC/POS. */
export const DOCUMENTOS = ["orden_cocina", "precuenta", "ticket_venta", "comprobante"] as const;
export type Documento = (typeof DOCUMENTOS)[number];

export type Cfdi = { uuid: string; rfc_emisor?: string; rfc_receptor?: string; nombre_receptor?: string; fecha?: string; total?: number; sello_cfdi?: string; sello_sat?: string; qr_url?: string; uso_cfdi?: string };

export type Rendered = {
  documento: Documento;
  check_id: string;
  perfil: PerfilImpresora;
  columnas: number;
  reimpresion: boolean;
  texto: string;
  bytes_base64: string;
  bytes: number;
};

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const qty = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))));
const fecha = (iso?: string) => {
  const d = new Date(iso ?? Date.now());
  const z = (n: number) => String(n).padStart(2, "0");
  // Hora de México (UTC-6, sin horario de verano desde 2022).
  const m = new Date(d.getTime() - 6 * 3600_000);
  return `${z(m.getUTCDate())}/${z(m.getUTCMonth() + 1)}/${m.getUTCFullYear()} ${z(m.getUTCHours())}:${z(m.getUTCMinutes())}`;
};

type Config = { perfil: PerfilImpresora; columnas: number; negocio: string; pie: string; cajon: boolean };

/** Perfil y ancho: los de la estación si los tiene; si no, los del negocio/sucursal. */
export async function printer_config(data: KirletDataClient, branch_id: string, station_id: string | null, over: { perfil?: unknown; columnas?: unknown } = {}): Promise<Config> {
  const s = await effective_settings(data, branch_id);
  const st = station_id ? await data.findOne("rest_station", { id: station_id }) : null;
  const pick = [over.perfil, st?.printer_perfil, s.impresora_perfil].find(is_perfil) as PerfilImpresora | undefined;
  const cols = [over.columnas, st?.printer_columnas, s.impresora_columnas].map(Number).find((n) => Number.isInteger(n) && n >= 24 && n <= 64) ?? 42;
  return { perfil: pick ?? "generico", columnas: cols, negocio: String(s.negocio_nombre ?? ""), pie: String(s.ticket_pie ?? ""), cajon: s.abrir_cajon_al_cobrar === true };
}

function header(t: Ticket, cfg: Config, titulo: string, o: { folio: string; mesa?: string | null; tipo: string; meseros?: string; reimpresion?: boolean; hora?: string }) {
  t.align("center");
  if (cfg.negocio) t.bold().size(2, 2).wrap(cfg.negocio).size(1).bold(false);
  t.bold().line(titulo + (o.reimpresion ? " (REIMPRESIÓN)" : "")).bold(false);
  t.align("left").rule();
  t.pair(`Cuenta ${o.folio}`, fecha(o.hora));
  t.line(o.mesa ? `Mesa ${o.mesa}` : o.tipo.replace(/_/g, " "));
  if (o.meseros) t.wrap(`Atiende: ${o.meseros}`);
  t.rule();
}

/** Orden de cocina por estación: sin precios, con marcas NUEVO / CAMBIO / CANCELADO. */
export function kitchen_ticket(o: KitchenOrder, cfg: Config): Ticket {
  const t = new Ticket(cfg.columnas, cfg.perfil);
  t.align("center").bold().size(2, 2).line(o.estacion.toUpperCase()).size(1).bold(false);
  header(t, { ...cfg, negocio: "" }, "ORDEN DE COCINA", { folio: o.folio, mesa: o.mesa, tipo: o.tipo, meseros: o.meseros, reimpresion: o.reimpresion });
  for (const l of o.lineas) {
    if (l.marca) t.bold().line(`*** ${l.marca} ***`).bold(false);
    const cantidad = l.cantidad_anterior !== null ? `${qty(l.cantidad_anterior)}→${qty(l.cantidad)}` : qty(l.cantidad);
    t.bold().size(1, 2).wrap(`${cantidad} x ${l.producto}`).size(1).bold(false);
    if (l.comensal) t.line(`  Comensal ${l.comensal}`);
    if (l.modificadores) t.wrap(`+ ${l.modificadores}`, 2);
    if (l.notas) t.wrap(`* ${l.notas}`, 2);
    t.line();
  }
  t.rule().line(`Impreso ${fecha()}`).cut();
  return t;
}

type Money = { lineas: DomainRow[]; pagos: DomainRow[]; mesa: string | null; meseros: string };

async function money_view(data: KirletDataClient, check: DomainRow): Promise<Money> {
  const id = String(check.id);
  const lineas = (await data.findMany("rest_check_line", { where: { check_id: id }, limit: 5000 })).filter((l) => l.estado_linea !== "borrador" && l.estado_linea !== "cancelado");
  const mods = await data.findMany("rest_line_modifier", { limit: 20000 });
  const withMods = lineas.map((l) => ({ ...l, _mods: mods.filter((m) => m.line_id === l.id) }));
  const pagos = await data.findMany("rest_payment", { where: { check_id: id }, limit: 500 });
  const table = check.table_id ? await data.findOne("rest_table", { id: String(check.table_id) }) : null;
  const meseros = (await active_waiters(data, id)).map((w) => String(w.employee_name || w.employee_id)).join(", ");
  return { lineas: withMods as DomainRow[], pagos, mesa: table ? String(table.name) : null, meseros };
}

function consumo(t: Ticket, lineas: DomainRow[]) {
  for (const l of lineas) {
    const mods = (l._mods as DomainRow[]) ?? [];
    const extra = mods.reduce((s, m) => s + Number(m.precio_cents ?? 0), 0);
    const importe = Math.round(Number(l.cantidad) * (Number(l.precio_cents) + extra));
    t.pair(`${qty(Number(l.cantidad))} ${String(l.product_name ?? l.product_id)}`, money(importe));
    for (const m of mods) t.line(`   + ${m.nombre}${Number(m.precio_cents) ? ` (${money(Number(m.precio_cents))})` : ""}`);
    if (l.notas) t.line(`   * ${l.notas}`);
  }
}

export function total_of(lineas: DomainRow[]): number {
  return lineas.reduce((s, l) => {
    const extra = ((l._mods as DomainRow[]) ?? []).reduce((a, m) => a + Number(m.precio_cents ?? 0), 0);
    return s + Math.round(Number(l.cantidad) * (Number(l.precio_cents) + extra));
  }, 0);
}

export async function precuenta_ticket(data: KirletDataClient, check: DomainRow, cfg: Config, reimpresion: boolean): Promise<Ticket> {
  const v = await money_view(data, check);
  const s = await effective_settings(data, String(check.branch_id ?? ""));
  const t = new Ticket(cfg.columnas, cfg.perfil);
  header(t, cfg, "PRECUENTA", { folio: String(check.folio), mesa: v.mesa, tipo: String(check.tipo), meseros: v.meseros, reimpresion });
  consumo(t, v.lineas);
  const subtotal = total_of(v.lineas);
  t.rule().bold().pair("SUBTOTAL", money(subtotal)).bold(false);
  if (s.propinas_activas === true) {
    t.line().line("Propina sugerida:");
    for (const p of (s.propinas_sugeridas as number[]) ?? []) t.pair(`  ${p}%`, money(Math.round((subtotal * p) / 100)));
  }
  t.line().align("center").bold().line("NO ES COMPROBANTE DE PAGO").bold(false).cut();
  return t;
}

export async function ticket_venta(data: KirletDataClient, check: DomainRow, cfg: Config, reimpresion: boolean): Promise<Ticket> {
  const v = await money_view(data, check);
  const t = new Ticket(cfg.columnas, cfg.perfil);
  if (cfg.cajon) t.drawer();
  header(t, cfg, "TICKET DE VENTA", { folio: String(check.folio), mesa: v.mesa, tipo: String(check.tipo), meseros: v.meseros, reimpresion, hora: String(check.cerrada_en ?? "") || undefined });
  consumo(t, v.lineas);
  const subtotal = total_of(v.lineas);
  const propina = v.pagos.reduce((s, p) => s + Number(p.propina_cents ?? 0), 0) || Number(check.propina_cents ?? 0);
  t.rule().pair("Subtotal", money(subtotal));
  if (propina) t.pair("Propina", money(propina));
  t.bold().size(1, 2).pair("TOTAL", money(subtotal + propina)).size(1).bold(false).rule();
  let pagado = 0;
  for (const p of v.pagos) {
    t.pair(String(p.forma), money(Number(p.monto_cents)));
    pagado += Number(p.monto_cents);
  }
  if (v.pagos.length && pagado > subtotal + propina) t.pair("Cambio", money(pagado - subtotal - propina));
  if (cfg.pie) t.line().align("center").wrap(cfg.pie);
  t.cut();
  return t;
}

/** Representación impresa del CFDI 4.0 (los datos salen de la facturación existente de Imperium). */
export function comprobante_ticket(check: DomainRow, cfg: Config, cfdi: Cfdi, reimpresion: boolean): Ticket {
  const t = new Ticket(cfg.columnas, cfg.perfil);
  header(t, cfg, "COMPROBANTE FISCAL (CFDI 4.0)", { folio: String(check.folio), tipo: String(check.tipo), reimpresion });
  t.line("UUID:").wrap(cfdi.uuid);
  if (cfdi.fecha) t.pair("Fecha", cfdi.fecha);
  if (cfdi.rfc_emisor) t.pair("RFC emisor", cfdi.rfc_emisor);
  if (cfdi.rfc_receptor) t.pair("RFC receptor", cfdi.rfc_receptor);
  if (cfdi.nombre_receptor) t.wrap(`Receptor: ${cfdi.nombre_receptor}`);
  if (cfdi.uso_cfdi) t.pair("Uso CFDI", cfdi.uso_cfdi);
  if (cfdi.total !== undefined) t.bold().pair("TOTAL", money(Math.round(cfdi.total * 100))).bold(false);
  if (cfdi.sello_cfdi) t.rule().line("Sello digital del CFDI:").wrap(cfdi.sello_cfdi.slice(0, 120));
  if (cfdi.sello_sat) t.line("Sello del SAT:").wrap(cfdi.sello_sat.slice(0, 120));
  if (cfdi.qr_url) t.line().align("center").qr(cfdi.qr_url, 5).align("left");
  t.line().align("center").line("Este documento es una representación impresa de un CFDI").cut();
  return t;
}

function out(documento: Documento, check_id: string, cfg: Config, t: Ticket, reimpresion: boolean): Rendered {
  const bytes = t.to_bytes();
  return { documento, check_id, perfil: cfg.perfil, columnas: cfg.columnas, reimpresion, texto: t.to_text(), bytes_base64: Buffer.from(bytes).toString("base64"), bytes: bytes.length };
}

async function was_printed(data: KirletDataClient, check_id: string, documento: Documento): Promise<boolean> {
  return (await data.findMany("rest_print_log", { where: { check_id, documento }, limit: 1 })).length > 0;
}

export type RenderInput = { documento: Documento; station_id?: string | null; perfil?: unknown; columnas?: unknown; cfdi?: Cfdi | null };

/** `registrar` = imprimir de verdad: renglón en `rest_print_log` y en la bitácora (la vista previa no escribe). */
export async function render_document(data: KirletDataClient, actor: string | null, check_id: string, input: RenderInput, registrar: boolean): Promise<Rendered> {
  if (!(DOCUMENTOS as readonly string[]).includes(input.documento)) throw rule_error("documento_invalido", `Documento desconocido: ${input.documento}`, 400);
  const check = await get_check(data, check_id);
  const station = input.station_id || null;
  const cfg = await printer_config(data, String(check.branch_id ?? ""), station, input);
  if (input.documento === "orden_cocina") {
    const order = registrar ? await print_order(data, actor, check_id, station) : await preview_order(data, check_id, station);
    if (!order.lineas.length) throw rule_error("nada_que_imprimir", "No hay platillos confirmados para esta estación");
    return out("orden_cocina", check_id, cfg, kitchen_ticket(order, cfg), order.reimpresion);
  }
  const reimpresion = await was_printed(data, check_id, input.documento);
  let t: Ticket;
  if (input.documento === "precuenta") t = await precuenta_ticket(data, check, cfg, reimpresion);
  else if (input.documento === "ticket_venta") {
    if (check.estado_cuenta !== "pagada") throw rule_error("cuenta_sin_cobrar", "El ticket de venta se imprime con la cuenta pagada", 409);
    t = await ticket_venta(data, check, cfg, reimpresion);
  } else {
    if (!input.cfdi?.uuid) throw rule_error("sin_cfdi", "Falta el CFDI (uuid) para imprimir el comprobante", 400);
    t = comprobante_ticket(check, cfg, input.cfdi, reimpresion);
  }
  if (registrar) {
    const ts = now_iso();
    await data.insert("rest_print_log", {
      id: new_id("rprt"),
      check_id,
      documento: input.documento,
      station_id: null,
      usuario: actor,
      reimpresion,
      snapshot: { perfil: cfg.perfil, columnas: cfg.columnas, ...(input.cfdi ? { uuid: input.cfdi.uuid } : {}) },
      impreso_en: ts,
      created_by: actor,
      updated_by: actor,
      created_at: ts,
      updated_at: ts,
    });
    await audit(data, { check_id, accion: input.documento === "precuenta" ? "precuenta" : "imprimir", usuario: actor, despues: { documento: input.documento, reimpresion } });
  }
  return out(input.documento, check_id, cfg, t, reimpresion);
}

export function printer_profiles() {
  return (Object.keys(PERFILES_INFO) as PerfilImpresora[]).map((id) => ({ id, ...PERFILES_INFO[id] }));
}
