import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { audit } from "./audit.ts";
import {
  add_draft_line,
  confirm_check,
  discard_drafts,
  get_check,
  is_open,
  open_check,
  recompute_check,
  set_account_state,
} from "./checks.ts";
import { CANALES, CANALES_AGREGADOR, ESTADOS_ENTREGA, type Canal } from "./constants.ts";
import { random_token, sha256_hex } from "./crypto.ts";
import { rule_error } from "./errors.ts";
import { load_menu, station_for, type MenuItem } from "./menu.ts";
import { verify_qr_token, type QrPayload } from "./qr.ts";
import { effective_settings, type Settings } from "./settings.ts";
import { emit_event } from "./webhooks.ts";
import { notify_order } from "../messaging/notify.ts";

/** Pedidos por QR, autoservicio, para llevar y a domicilio (plan §15). */

export const PUBLIC_ACTOR = "publico";
export const SYSTEM_ACTOR = "sistema";

export type PublicOrderBody = {
  tipo?: string;
  canal?: string;
  qr_token?: string;
  sucursal?: string;
  items?: Array<{ producto_id?: string; cantidad?: number; notas?: string; modificadores?: Array<{ nombre?: string; precio_cents?: number }> }>;
  cliente?: { nombre?: string; telefono?: string; email?: string };
  direccion?: { calle?: string; numero?: string; colonia?: string; ciudad?: string; cp?: string; referencias?: string };
  notas?: string;
};

const MAX_ITEMS = 50;

function text(v: unknown, max: number, field: string, required = false): string {
  const s = typeof v === "string" ? v.trim() : v === undefined || v === null ? "" : String(v).trim();
  if (required && !s) throw rule_error("dato_requerido", `Falta ${field}`, 422);
  if (s.length > max) throw rule_error("dato_largo", `${field} pasa de ${max} caracteres`, 422);
  // Sin caracteres de control: el texto se imprime en comandas y se manda en webhooks.
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

/** Cuerpo de un formulario HTML (`qty_<producto>` + campos planos) → cuerpo JSON de la API. */
export function body_from_form(form: Record<string, unknown>): PublicOrderBody {
  const items: NonNullable<PublicOrderBody["items"]> = [];
  for (const [k, v] of Object.entries(form)) {
    const m = k.match(/^qty_(.+)$/);
    const n = Number(v);
    if (m && Number.isFinite(n) && n > 0) items.push({ producto_id: m[1]!, cantidad: n });
  }
  return {
    qr_token: String(form.t ?? form.qr_token ?? ""),
    items,
    cliente: { nombre: String(form.nombre ?? ""), telefono: String(form.telefono ?? "") },
    direccion: form.calle
      ? { calle: String(form.calle), numero: String(form.numero ?? ""), colonia: String(form.colonia ?? ""), ciudad: String(form.ciudad ?? ""), cp: String(form.cp ?? ""), referencias: String(form.referencias ?? "") }
      : undefined,
    notas: String(form.notas ?? ""),
  };
}

type Resolved = {
  tipo: "mesa" | "para_llevar" | "delivery";
  canal: Canal;
  branch_id: string;
  table_id: string | null;
  qr: (QrPayload & { row: DomainRow }) | null;
};

function flag_for(settings: Settings, tipo: Resolved["tipo"], canal: Canal): boolean {
  if (canal === "autoservicio") return settings.autoservicio_activo === true;
  if (tipo === "mesa") return settings.qr_mesa_activo === true;
  if (tipo === "para_llevar") return settings.para_llevar_activo === true;
  return settings.domicilio_activo === true;
}

/** Los pedidos de agregadores llegan por su cuenta activa, no por los modos del restaurante. */
function internal_mode_ok(internal: boolean, canal: Canal): boolean {
  return internal && (CANALES_AGREGADOR as readonly string[]).includes(canal);
}

async function resolve_request(
  data: KirletDataClient,
  body: PublicOrderBody,
  api_branch: string | null,
  internal = false,
): Promise<{ resolved: Resolved; settings: Settings }> {
  let qr: Resolved["qr"] = null;
  if (body.qr_token) qr = await verify_qr_token(data, String(body.qr_token));
  if (api_branch === null && !qr) throw rule_error("qr_requerido", "Se necesita el código QR del restaurante", 401);
  const branch_id = qr ? qr.b : (api_branch ?? "") || text(body.sucursal, 80, "sucursal");
  const settings = await effective_settings(data, branch_id);
  if (api_branch !== null && !internal && settings.api_publica_activa !== true) {
    throw rule_error("api_apagada", "La API pública de pedidos no está activada", 403);
  }
  let tipo: Resolved["tipo"];
  let canal: Canal;
  let table_id: string | null = null;
  if (qr) {
    if (qr.k === "mesa") {
      tipo = "mesa";
      table_id = qr.t;
      canal = "qr";
    } else if (qr.k === "autoservicio") {
      tipo = "para_llevar";
      canal = "autoservicio";
    } else {
      tipo = qr.k;
      canal = "qr";
    }
  } else {
    const t = String(body.tipo ?? "");
    if (t !== "para_llevar" && t !== "delivery") {
      throw rule_error("tipo_invalido", "Con llave de API el tipo es para_llevar o delivery (mesa solo con el QR de la mesa)", 422);
    }
    tipo = t;
    const pedido = String(body.canal);
    const known = (CANALES as readonly string[]).includes(pedido);
    const reservado = pedido === "qr" || pedido === "autoservicio" || (CANALES_AGREGADOR as readonly string[]).includes(pedido);
    // Los conectores internos (bot de WhatsApp, agregadores) fijan su canal; la API pública no puede hacerse pasar por ellos.
    canal = (internal ? known && pedido !== "qr" && pedido !== "autoservicio" : known && !reservado) ? (pedido as Canal) : "api";
  }
  if (!internal_mode_ok(internal, canal) && !flag_for(settings, tipo, canal)) {
    throw rule_error("modo_apagado", "Este tipo de pedido no está activado en el negocio", 403);
  }
  return { resolved: { tipo, canal, branch_id, table_id, qr }, settings };
}

function validate_body(body: PublicOrderBody, tipo: Resolved["tipo"]) {
  if (!body || typeof body !== "object") throw rule_error("cuerpo_invalido", "Cuerpo inválido", 400);
  const items = body.items;
  if (!Array.isArray(items) || items.length === 0) throw rule_error("sin_items", "El pedido necesita al menos un platillo", 422);
  if (items.length > MAX_ITEMS) throw rule_error("demasiados_items", `Máximo ${MAX_ITEMS} platillos por pedido`, 422);
  const clean = items.map((it, i) => {
    const qty = Number(it?.cantidad);
    if (!Number.isInteger(qty) || qty < 1 || qty > 99) throw rule_error("cantidad_invalida", `Platillo ${i + 1}: la cantidad es un entero de 1 a 99`, 422);
    const id = text(it?.producto_id, 120, `producto del platillo ${i + 1}`, true);
    const mods = Array.isArray(it?.modificadores) ? it.modificadores.slice(0, 20) : [];
    return {
      producto_id: id,
      cantidad: qty,
      notas: text(it?.notas, 300, "notas"),
      modificadores: mods.map((m) => ({ nombre: text(m?.nombre, 80, "modificador", true), precio_cents: 0 })),
    };
  });
  const nombre = text(body.cliente?.nombre, 120, "nombre", tipo === "delivery");
  const telefono = text(body.cliente?.telefono, 20, "teléfono", tipo === "delivery");
  if (telefono && !/^[+\d][\d\s()-]{6,18}$/.test(telefono)) throw rule_error("telefono_invalido", "Teléfono inválido", 422);
  const cliente = { nombre, telefono, email: text(body.cliente?.email, 120, "correo") };
  let direccion: DomainRow | null = null;
  if (tipo === "delivery") {
    direccion = {
      calle: text(body.direccion?.calle, 150, "calle", true),
      numero: text(body.direccion?.numero, 20, "número"),
      colonia: text(body.direccion?.colonia, 100, "colonia", true),
      ciudad: text(body.direccion?.ciudad, 100, "ciudad"),
      cp: text(body.direccion?.cp, 10, "código postal"),
      referencias: text(body.direccion?.referencias, 300, "referencias"),
    };
  }
  return { items: clean, cliente, direccion, notas: text(body.notas, 500, "notas") };
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

export type CreateResult = { status: number; body: Record<string, unknown> };

export async function create_public_order(
  data: KirletDataClient,
  input: { body: PublicOrderBody; api_key_id: string | null; api_branch: string | null; idempotency_key?: string | null; internal?: boolean },
): Promise<CreateResult> {
  const { resolved, settings } = await resolve_request(data, input.body, input.api_branch, input.internal === true);
  const clean = validate_body(input.body, resolved.tipo);
  const scope = input.api_key_id ?? (input.internal ? `interno:${resolved.canal}` : `qr:${sha256_hex(String(input.body.qr_token ?? "")).slice(0, 24)}`);
  const idem = input.idempotency_key?.trim() || null;
  if (idem && idem.length > 128) throw rule_error("idempotencia_invalida", "Idempotency-Key pasa de 128 caracteres", 400);
  const request_hash = sha256_hex(canonical({ ...clean, tipo: resolved.tipo, canal: resolved.canal, branch: resolved.branch_id, mesa: resolved.table_id }));
  if (idem) {
    const prev = await data.findOne("rest_idempotency", { api_key_id: scope, idem_key: idem });
    if (prev) {
      if (prev.request_hash !== request_hash) {
        throw rule_error("idempotencia_conflicto", "Esa Idempotency-Key ya se usó con otro pedido", 422);
      }
      return { status: 200, body: { ...(prev.response as Record<string, unknown>), idempotente: true } };
    }
  }

  const menu = await load_menu(resolved.branch_id, data);
  const by_id = new Map<string, MenuItem>(menu.map((m) => [m.id, m]));
  for (const it of clean.items) {
    if (!by_id.has(it.producto_id)) throw rule_error("producto_no_disponible", `El producto ${it.producto_id} no está disponible`, 422);
  }

  let check: DomainRow | null = null;
  if (resolved.tipo === "mesa") {
    const open = await data.findMany("rest_check", { where: { table_id: resolved.table_id!, estado_cuenta: { in: ["ocupada", "por_cobrar"] } }, limit: 1 });
    if (open[0]) {
      if (open[0].estado_cuenta === "por_cobrar") throw rule_error("cuenta_por_cobrar", "La cuenta de la mesa ya está en cobro; pida ayuda al mesero", 409);
      check = open[0];
    }
  }
  const ts = now_iso();
  const seguimiento = random_token(18);
  const folio = `P${random_token(6).replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 7).padEnd(7, "0")}`;
  const order = await data.insert("rest_public_order", {
    id: new_id("rpor"),
    branch_id: resolved.branch_id,
    folio,
    canal: resolved.canal,
    tipo: resolved.tipo,
    table_id: resolved.table_id,
    contacto: clean.cliente,
    direccion: clean.direccion,
    notas: clean.notas || null,
    revision: "pendiente",
    api_key_id: input.api_key_id,
    seguimiento_hash: sha256_hex(seguimiento),
    total_cents: 0,
    estado_entrega: resolved.tipo === "mesa" ? null : "recibido",
    created_by: PUBLIC_ACTOR,
    created_at: ts,
    updated_at: ts,
  });
  if (!check) {
    check = await open_check(data, PUBLIC_ACTOR, {
      branch_id: resolved.branch_id,
      tipo: resolved.tipo,
      table_id: resolved.table_id,
      comensales: 1,
      canal: resolved.canal,
      public_order_id: String(order.id),
      cliente: clean.cliente.nombre || clean.cliente.telefono ? { ...clean.cliente, direccion: clean.direccion } : null,
      estado_entrega: resolved.tipo === "mesa" ? null : "recibido",
    });
  }
  let total = 0;
  for (const it of clean.items) {
    const m = by_id.get(it.producto_id)!;
    const line = await add_draft_line(data, PUBLIC_ACTOR, String(check.id), {
      product_id: m.id,
      product_name: m.name,
      cantidad: it.cantidad,
      precio_cents: m.price_cents,
      notas: it.notas,
      station_id: await station_for(data, resolved.branch_id, m),
      modifiers: it.modificadores,
      origen: resolved.canal,
      public_order_id: String(order.id),
    });
    total += Math.round(Number(line.cantidad) * Number(line.precio_cents));
  }
  const saved = (await data.update("rest_public_order", { id: String(order.id) }, { check_id: check.id, total_cents: total, updated_at: now_iso() })) ?? order;
  await audit(data, { check_id: String(check.id), accion: "pedido_publico", usuario: PUBLIC_ACTOR, despues: { folio, canal: resolved.canal, tipo: resolved.tipo, lineas: clean.items.length, total_cents: total } });

  let revision = "pendiente";
  const auto = settings.qr_autoconfirmar === true && (resolved.canal === "qr" || resolved.canal === "autoservicio");
  if (auto) {
    await accept_public_order(data, SYSTEM_ACTOR, String(order.id));
    revision = "aceptado";
  }
  await emit_event(data, resolved.branch_id, "pedido.creado", { ...saved, revision, total_cents: total });

  const response = {
    folio,
    token_seguimiento: seguimiento,
    revision,
    tipo: resolved.tipo,
    canal: resolved.canal,
    mesa_id: resolved.table_id,
    total_cents: total,
    cuenta_folio: check.folio,
    mensaje:
      revision === "aceptado"
        ? "Tu pedido fue recibido y confirmado."
        : "Tu pedido fue recibido; el personal lo revisará y lo confirmará en un momento.",
    idempotente: false,
  };
  if (idem) {
    await data.insert("rest_idempotency", {
      id: new_id("ridm"),
      api_key_id: scope,
      idem_key: idem,
      request_hash,
      status: 201,
      response,
      public_order_id: String(order.id),
      created_at: ts,
      updated_at: ts,
    });
  }
  return { status: 201, body: response };
}

export async function find_by_folio(data: KirletDataClient, folio: string): Promise<DomainRow> {
  const order = await data.findOne("rest_public_order", { folio: String(folio).toUpperCase() });
  if (!order) throw rule_error("pedido_no_encontrado", "No encontramos ese pedido", 404);
  return order;
}

/** Estado público de un pedido: con llave de la API o con el token de seguimiento que recibió quien lo hizo. */
export async function public_status(
  data: KirletDataClient,
  folio: string,
  auth: { api_key_id: string | null; tracking_token: string | null },
): Promise<Record<string, unknown>> {
  const order = await find_by_folio(data, folio);
  const by_key = auth.api_key_id && order.api_key_id === auth.api_key_id;
  const by_token = auth.tracking_token && order.seguimiento_hash === sha256_hex(auth.tracking_token);
  if (!by_key && !by_token) throw rule_error("pedido_no_encontrado", "No encontramos ese pedido", 404);
  const check = order.check_id ? await get_check(data, String(order.check_id)) : null;
  const lines = order.check_id ? await data.findMany("rest_check_line", { where: { check_id: String(order.check_id), public_order_id: String(order.id) }, limit: 200 }) : [];
  return {
    folio: order.folio,
    tipo: order.tipo,
    canal: order.canal,
    revision: order.revision,
    motivo_rechazo: order.revision === "rechazado" ? order.motivo_rechazo : null,
    estado_cuenta: check?.estado_cuenta ?? null,
    estado_servicio: check?.estado_servicio ?? null,
    estado_entrega: order.estado_entrega ?? null,
    total_cents: order.total_cents,
    creado_en: order.created_at,
    lineas: lines.map((l) => ({ producto: l.product_name, cantidad: l.cantidad, estado: l.estado_linea })),
  };
}

export async function accept_public_order(data: KirletDataClient, actor: string, id: string): Promise<DomainRow> {
  const order = await data.findOne("rest_public_order", { id });
  if (!order) throw rule_error("pedido_no_encontrado", "No encontramos ese pedido", 404);
  if (order.revision !== "pendiente") throw rule_error("pedido_ya_revisado", `El pedido ya está ${order.revision}`);
  const check = await get_check(data, String(order.check_id));
  if (!is_open(check)) throw rule_error("cuenta_cerrada", "La cuenta del pedido ya no está abierta");
  await confirm_check(data, actor, String(check.id), { public_order_id: String(order.id) });
  const ts = now_iso();
  const saved = (await data.update("rest_public_order", { id }, { revision: "aceptado", revisado_por: actor, revisado_en: ts, updated_at: ts })) ?? order;
  await audit(data, { check_id: String(check.id), accion: "aceptar_pedido", usuario: actor, despues: { folio: order.folio } });
  await emit_event(data, String(order.branch_id ?? ""), "pedido.aceptado", saved);
  await notify_order(data, saved, "aceptado");
  return saved;
}

export async function reject_public_order(data: KirletDataClient, actor: string, id: string, motivo: string): Promise<DomainRow> {
  if (!motivo?.trim()) throw rule_error("motivo_requerido", "Rechazar un pedido requiere motivo", 400);
  const order = await data.findOne("rest_public_order", { id });
  if (!order) throw rule_error("pedido_no_encontrado", "No encontramos ese pedido", 404);
  if (order.revision !== "pendiente") throw rule_error("pedido_ya_revisado", `El pedido ya está ${order.revision}`);
  const check = await get_check(data, String(order.check_id));
  await discard_drafts(data, actor, String(check.id), String(order.id), motivo.trim());
  const left = (await data.findMany("rest_check_line", { where: { check_id: String(check.id) }, limit: 5000 })).filter((l) => l.estado_linea !== "cancelado");
  if (left.length === 0 && is_open(check)) await set_account_state(data, actor, String(check.id), "cancelada", `Pedido ${order.folio} rechazado: ${motivo.trim()}`);
  else await recompute_check(data, String(check.id));
  const ts = now_iso();
  const saved =
    (await data.update("rest_public_order", { id }, { revision: "rechazado", motivo_rechazo: motivo.trim(), revisado_por: actor, revisado_en: ts, updated_at: ts })) ?? order;
  await audit(data, { check_id: String(check.id), accion: "rechazar_pedido", usuario: actor, motivo: motivo.trim(), despues: { folio: order.folio } });
  await emit_event(data, String(order.branch_id ?? ""), "pedido.rechazado", saved, { motivo: motivo.trim() });
  await notify_order(data, saved, "rechazado", motivo.trim());
  return saved;
}

const DELIVERY_ORDER_FULL = ["recibido", "en_preparacion", "listo", "en_camino", "entregado"];
const DELIVERY_ORDER_TAKEAWAY = ["recibido", "en_preparacion", "listo", "entregado"];

/** Estado de entrega (recibido → … → entregado); solo hacia adelante y solo tras aceptar. */
export async function set_delivery_state(data: KirletDataClient, actor: string, id: string, estado: string): Promise<DomainRow> {
  if (!(ESTADOS_ENTREGA as readonly string[]).includes(estado)) throw rule_error("estado_invalido", `Estado de entrega inválido: ${estado}`, 400);
  const order = await data.findOne("rest_public_order", { id });
  if (!order) throw rule_error("pedido_no_encontrado", "No encontramos ese pedido", 404);
  if (order.tipo === "mesa") throw rule_error("sin_entrega", "Los pedidos de mesa no llevan estado de entrega");
  if (order.revision !== "aceptado") throw rule_error("pedido_sin_aceptar", "Primero se acepta el pedido");
  const seq = order.tipo === "delivery" ? DELIVERY_ORDER_FULL : DELIVERY_ORDER_TAKEAWAY;
  const from = seq.indexOf(String(order.estado_entrega ?? "recibido"));
  const to = seq.indexOf(estado);
  if (to < 0 || to <= from) throw rule_error("transicion_invalida", `No se puede pasar de ${order.estado_entrega} a ${estado}`);
  const ts = now_iso();
  const saved = (await data.update("rest_public_order", { id }, { estado_entrega: estado, updated_by: actor, updated_at: ts })) ?? order;
  if (order.check_id) {
    await data.update("rest_check", { id: String(order.check_id) }, { estado_entrega: estado, updated_at: ts });
    await audit(data, { check_id: String(order.check_id), accion: "entrega", usuario: actor, antes: { estado_entrega: order.estado_entrega }, despues: { estado_entrega: estado } });
  }
  await emit_event(data, String(order.branch_id ?? ""), "pedido.estado", saved);
  await notify_order(data, saved, "estado");
  return saved;
}

/** Bandeja de pedidos entrantes: los pendientes primero, más viejos arriba. */
export async function inbox(data: KirletDataClient, opts: { branch_id?: string; revision?: string } = {}): Promise<DomainRow[]> {
  const where: Record<string, string> = {};
  if (opts.revision) where.revision = opts.revision;
  if (opts.branch_id) where.branch_id = opts.branch_id;
  const rows = await data.findMany("rest_public_order", { where, limit: 1000 });
  const rank = (r: DomainRow) => (r.revision === "pendiente" ? 0 : 1);
  return rows.sort((a, b) => rank(a) - rank(b) || String(a.created_at).localeCompare(String(b.created_at)));
}
