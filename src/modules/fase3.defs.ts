import { define_module, define_routes, type KirletCtx } from "@opus-perpetuus/imperium-core-kit";
import { AGREGADORES, env_prefix } from "../aggregators/contract.ts";
import { handle_aggregator_webhook, integration_status, reprocess_order, resend_status } from "../aggregators/service.ts";
import { rate_limit } from "../domain/api-keys.ts";
import { rule_error } from "../domain/errors.ts";
import { effective_settings } from "../domain/settings.ts";
import { ProviderNotConfiguredError, get_messaging_provider } from "../messaging/provider.ts";
import { MetaCloudProvider } from "../messaging/meta-cloud.ts";
import { receive_whatsapp } from "../messaging/webhook.ts";
import { rest_aggregator_tables, rest_wa_tables } from "../tables.integraciones.ts";
import { SUBJECT_ID } from "./helpers.kit.ts";

/** Fase 3 de #497: bot de WhatsApp (MessagingProvider) y conectores de agregadores. */

function headers_of(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  req.headers.forEach((v, k) => {
    out[k.toLowerCase()] = v;
  });
  return out;
}

function ip_of(req: Request): string {
  return (req.headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || "desconocida";
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}

const MAX_BODY = 1_000_000;

async function read_body(req: Request): Promise<string | null> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY) return null;
  const text = await req.text();
  return text.length > MAX_BODY ? null : text;
}

/** Rutas públicas (sin sesión): se mezclan en el módulo `public`; la firma del proveedor es la autenticación. */
export const integration_public_routes = define_routes({
  // Apretón de manos de Meta: devuelve hub.challenge si el token de verificación coincide.
  "GET /public/whatsapp/webhook": {
    public_access: "anonymous",
    handler: async (ctx: KirletCtx) => {
      const branch = ctx.query.get("sucursal") ?? "";
      const s = await effective_settings(ctx.data, branch);
      if (s.whatsapp_bot_activo !== true || s.whatsapp_proveedor !== "meta_cloud") return json(403, { error: "bot_apagado", message: "El bot de WhatsApp no está activado con Meta" });
      let provider;
      try {
        provider = get_messaging_provider("meta_cloud");
      } catch (e) {
        if (e instanceof ProviderNotConfiguredError) return json(503, { error: "proveedor_sin_configurar", message: e.message, faltantes: e.faltantes });
        throw e;
      }
      const challenge = provider instanceof MetaCloudProvider ? provider.verify_challenge({ mode: ctx.query.get("hub.mode"), token: ctx.query.get("hub.verify_token"), challenge: ctx.query.get("hub.challenge") }) : null;
      if (challenge === null) return json(403, { error: "verificacion_invalida", message: "Token de verificación inválido" });
      return new Response(challenge, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
    },
  },
  "POST /public/whatsapp/webhook": {
    public_access: "anonymous",
    handler: async (ctx: KirletCtx) => {
      const limited = rate_limit(`wa:${ip_of(ctx.req)}`, 600);
      if (!limited.ok) return json(429, { error: "limite_excedido", message: "Demasiadas peticiones" });
      const body = await read_body(ctx.req);
      if (body === null) return json(413, { error: "cuerpo_grande", message: "Cuerpo demasiado grande" });
      const out = await receive_whatsapp(ctx.data, { headers: headers_of(ctx.req), body, branch_id: ctx.query.get("sucursal") ?? "" });
      return json(out.status, out.body);
    },
  },
  "POST /public/agregadores/:proveedor/webhook": {
    public_access: "anonymous",
    handler: async (ctx: KirletCtx) => {
      const limited = rate_limit(`agg:${ctx.params.proveedor}:${ip_of(ctx.req)}`, 600);
      if (!limited.ok) return json(429, { error: "limite_excedido", message: "Demasiadas peticiones" });
      const body = await read_body(ctx.req);
      if (body === null) return json(413, { error: "cuerpo_grande", message: "Cuerpo demasiado grande" });
      const out = await handle_aggregator_webhook(ctx.data, ctx.params.proveedor!, { headers: headers_of(ctx.req), body, cuenta: ctx.query.get("cuenta") });
      return json(out.status, out.body);
    },
  },
});

// ── Bot de WhatsApp: conversaciones para el personal ───────────────────────────
const wa_routes = define_routes({
  "GET /rest-whatsapp/sesiones": async (ctx) => {
    const base = await ctx.data.findMany("rest_wa_session", { orderBy: { updated_at: "desc" }, limit: 500 });
    const rows = base.map((r) => ({ ...r, lineas: Array.isArray(r.carrito) ? r.carrito.length : 0 }));
    return { data: rows, total_elementos: rows.length, esperando_persona: base.filter((r) => r.paso === "humano").length };
  },
  "GET /rest-whatsapp/mensajes": async (ctx) => {
    const tel = (ctx.query.get("telefono") ?? "").replace(/\D/g, "");
    const rows = (await ctx.data.findMany("rest_wa_message", { where: tel ? { telefono: tel } : {}, orderBy: { created_at: "desc" }, limit: 500 })).reverse();
    return { data: rows, total_elementos: rows.length };
  },
  "POST /rest-whatsapp/sesiones/:id/reanudar": async (ctx) => {
    const row = await ctx.data.findOne("rest_wa_session", { id: ctx.params.id! });
    if (!row) throw rule_error("sesion_no_encontrada", "La conversación no existe", 404);
    return { data: await ctx.data.update("rest_wa_session", { id: ctx.params.id! }, { paso: "inicio", updated_at: new Date().toISOString() }) };
  },
  "GET /rest-whatsapp/estado": async (ctx) => {
    const s = await effective_settings(ctx.data, ctx.query.get("branch_id") ?? "");
    const proveedor = String(s.whatsapp_proveedor);
    let configurado = proveedor === "ninguno" ? null : true;
    let faltantes: string[] = [];
    try {
      get_messaging_provider(proveedor);
    } catch (e) {
      if (e instanceof ProviderNotConfiguredError) {
        configurado = false;
        faltantes = e.faltantes;
      } else throw e;
    }
    return { data: { bot_activo: s.whatsapp_bot_activo === true, proveedor, configurado, faltantes, url_webhook: `/api/p/m/${SUBJECT_ID}/public/whatsapp/webhook` } };
  },
});

export const whatsapp_module = define_module({
  resource: "rest-whatsapp",
  labels: { singular: "Conversación de WhatsApp", plural: "Bot de WhatsApp", read: "Ver conversaciones del bot", write: "Atender conversaciones del bot" },
  routes: wa_routes,
  tables: rest_wa_tables,
  pages: [],
  menu: [],
});

// ── Agregadores ────────────────────────────────────────────────────────────────
type AccountBody = { id?: string; branch_id?: string; proveedor?: string; nombre?: string; store_id?: string; is_active?: boolean; sincronizar_estado?: boolean; opciones?: { autoaceptar?: boolean; prep_minutes?: number; env_prefix?: string } };

const agg_routes = define_routes({
  "GET /rest-agregador/estado": async (ctx) => {
    const accounts = await ctx.data.findMany("rest_aggregator_account", { limit: 200 });
    return { data: integration_status(accounts) };
  },
  "GET /rest-agregador/cuentas": async (ctx) => {
    const rows = (await ctx.data.findMany("rest_aggregator_account", { orderBy: { created_at: "asc" }, limit: 200 })).map((r) => ({ ...r, url_webhook: `/api/p/m/${SUBJECT_ID}/public/agregadores/${r.proveedor}/webhook?cuenta=${r.id}` }));
    return { data: rows, total_elementos: rows.length };
  },
  // Crear o actualizar una cuenta; el cliente solo guarda datos no secretos (las claves van en el entorno).
  "PUT /rest-agregador/cuentas": async (ctx) => {
    const b = await ctx.body<AccountBody>();
    if (!(AGREGADORES as readonly string[]).includes(String(b.proveedor))) throw rule_error("proveedor_invalido", `Proveedor inválido; usa: ${AGREGADORES.join(", ")}`, 400);
    if (!b.nombre?.trim()) throw rule_error("nombre_requerido", "La cuenta necesita un nombre", 400);
    if (b.opciones?.env_prefix !== undefined) env_prefix(b.proveedor as never, b.opciones);
    if (b.opciones?.prep_minutes !== undefined && !(Number(b.opciones.prep_minutes) > 0 && Number(b.opciones.prep_minutes) <= 240)) throw rule_error("prep_invalido", "Los minutos de preparación van de 1 a 240", 400);
    const ts = new Date().toISOString();
    const fields = { branch_id: b.branch_id ?? "", proveedor: b.proveedor, nombre: b.nombre.trim(), store_id: b.store_id ?? null, is_active: b.is_active === true, sincronizar_estado: b.sincronizar_estado !== false, opciones: b.opciones ?? {}, updated_by: ctx.actor, updated_at: ts };
    const existing = b.id ? await ctx.data.findOne("rest_aggregator_account", { id: b.id }) : await ctx.data.findOne("rest_aggregator_account", { branch_id: b.branch_id ?? "", proveedor: String(b.proveedor), nombre: b.nombre.trim() });
    if (existing) return { data: await ctx.data.update("rest_aggregator_account", { id: String(existing.id) }, fields) };
    return ctx.created(await ctx.data.insert("rest_aggregator_account", { id: `ragc_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`, ...fields, created_by: ctx.actor, created_at: ts }));
  },
  "GET /rest-agregador/cuentas/:id/mapa": async (ctx) => {
    const rows = await ctx.data.findMany("rest_aggregator_item_map", { where: { account_id: ctx.params.id! }, limit: 5000 });
    return { data: rows, total_elementos: rows.length };
  },
  "PUT /rest-agregador/cuentas/:id/mapa": async (ctx) => {
    const account = await ctx.data.findOne("rest_aggregator_account", { id: ctx.params.id! });
    if (!account) throw rule_error("cuenta_no_encontrada", "La cuenta no existe", 404);
    const b = await ctx.body<{ items?: Array<{ external_id?: string; product_id?: string; external_name?: string }> }>();
    if (!Array.isArray(b.items) || b.items.length === 0) throw rule_error("sin_items", "Manda al menos un platillo para relacionar", 400);
    const ts = new Date().toISOString();
    const out = [];
    for (const i of b.items) {
      if (!i.external_id || !i.product_id) throw rule_error("mapa_invalido", "Cada renglón necesita external_id y product_id", 400);
      const cur = await ctx.data.findOne("rest_aggregator_item_map", { account_id: ctx.params.id!, external_id: i.external_id });
      out.push(cur ? await ctx.data.update("rest_aggregator_item_map", { id: String(cur.id) }, { product_id: i.product_id, external_name: i.external_name ?? cur.external_name ?? null, updated_by: ctx.actor, updated_at: ts }) : await ctx.data.insert("rest_aggregator_item_map", { id: `ragm_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`, account_id: ctx.params.id!, external_id: i.external_id, product_id: i.product_id, external_name: i.external_name ?? null, created_by: ctx.actor, updated_by: ctx.actor, created_at: ts, updated_at: ts }));
    }
    return { data: out };
  },
  "GET /rest-agregador/pedidos": async (ctx) => {
    const estado = ctx.query.get("estado");
    const rows = (await ctx.data.findMany("rest_aggregator_order", { orderBy: { created_at: "desc" }, limit: 500 })).filter((r) => !estado || r.estado === estado);
    return { data: rows, total_elementos: rows.length };
  },
  "POST /rest-agregador/pedidos/:id/reprocesar": async (ctx) => {
    const out = await reprocess_order(ctx.data, ctx.params.id!);
    return { data: out.body };
  },
  "POST /rest-agregador/pedidos/:id/reenviar-estado": async (ctx) => ({ data: await resend_status(ctx.data, ctx.params.id!) }),
});

export const aggregator_module = define_module({
  resource: "rest-agregador",
  labels: { singular: "Agregador", plural: "Agregadores (Rappi, Uber Eats, DiDi Food)", read: "Ver cuentas y pedidos de agregadores", write: "Configurar agregadores" },
  routes: agg_routes,
  tables: rest_aggregator_tables,
  pages: [],
  menu: [],
});
