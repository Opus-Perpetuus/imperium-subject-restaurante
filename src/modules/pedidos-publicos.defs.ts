import { define_module, define_routes, type DomainRow, type KirletCtx, type NoxUiNode } from "@opus-perpetuus/imperium-core-kit";
import { authenticate_api_key, create_api_key, rate_limit, read_api_key } from "../domain/api-keys.ts";
import { sha256_hex } from "../domain/crypto.ts";
import { rule_error } from "../domain/errors.ts";
import { load_menu } from "../domain/menu.ts";
import { touch_menu } from "../domain/comanda.ts";
import { menu_cards, menu_tabs, tabs } from "../ui/nodes.ts";
import {
  accept_public_order,
  body_from_form,
  create_public_order,
  inbox,
  public_status,
  reject_public_order,
  set_delivery_state,
  type PublicOrderBody,
} from "../domain/public-orders.ts";
import { issue_qr_token, verify_qr_token } from "../domain/qr.ts";
import { effective_settings } from "../domain/settings.ts";
import { register_webhook, attempt_delivery } from "../domain/webhooks.ts";
import { rest_api_key_tables, rest_public_order_tables, rest_qr_tables, rest_webhook_tables } from "../tables.ts";
import { API, SLUG, SUBJECT_ID, crud_module, opt } from "./helpers.kit.ts";
import { integration_public_routes } from "./fase3.defs.ts";


/** Quién llama: una llave de API o, sin llave, el QR (el cuerpo/consulta trae el token). */
function client_ip(req: Request): string {
  return (req.headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || "desconocida";
}

async function throttle(ctx: KirletCtx, scope: string, per_minute: number): Promise<Response | null> {
  const r = rate_limit(scope, per_minute);
  if (r.ok) return null;
  const res = ctx.fail("limite_excedido", "Demasiadas peticiones; intenta en un momento", 429, { retry_after_s: r.retry_after_s });
  res.headers.set("retry-after", String(r.retry_after_s));
  return res;
}

async function body_of(ctx: KirletCtx): Promise<PublicOrderBody> {
  const type = ctx.req.headers.get("content-type") ?? "";
  if (type.includes("application/x-www-form-urlencoded") || type.includes("multipart/form-data")) {
    const form = await ctx.req.formData();
    return body_from_form(Object.fromEntries([...form.entries()].map(([k, v]) => [k, typeof v === "string" ? v : ""])));
  }
  let parsed: PublicOrderBody;
  try {
    parsed = await ctx.body<PublicOrderBody>();
  } catch {
    throw rule_error("cuerpo_invalido", "El cuerpo no es JSON válido", 400);
  }
  // El form del menú QR (`restaurante-menu-form`) manda `t` y `qty_<producto>`, y el
  // front lo envía como JSON, no form-urlencoded: sin esto respondía 401 qr_requerido (#499).
  return is_menu_form_json(parsed) ? body_from_form(parsed as Record<string, unknown>) : parsed;
}

/** Cuerpo JSON con la forma del form HTML (`t`, `qty_*`) y no la de la API (`qr_token`, `items`). */
function is_menu_form_json(body: unknown): boolean {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const b = body as Record<string, unknown>;
  if (b.qr_token !== undefined || b.items !== undefined) return false;
  return b.t !== undefined || Object.keys(b).some((k) => k.startsWith("qty_"));
}

function group_menu(items: Awaited<ReturnType<typeof load_menu>>) {
  const groups = new Map<string, typeof items>();
  for (const i of items) groups.set(i.category, [...(groups.get(i.category) ?? []), i]);
  return [...groups.entries()].map(([categoria, platillos]) => ({
    categoria,
    platillos: platillos.map((p) => ({ id: p.id, nombre: p.name, descripcion: p.description, precio_cents: p.price_cents, imagen: p.image })),
  }));
}

/** Escapa texto para HTML (nombres de platillos, mesa, mensajes). */
function esc(v: unknown): string {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Solo fotos http(s) o rutas del mismo sitio; nada de `javascript:` ni `data:`. */
function foto_segura(v: unknown): string {
  const u = String(v ?? "").trim();
  return /^https?:\/\//i.test(u) || (u.startsWith("/") && !u.startsWith("//")) ? u : "";
}

function html_page(title: string, body: string, status = 200): Response {
  const doc = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:0 auto;padding:1rem}h1{font-size:1.4rem}fieldset{border:0;padding:0;margin:0 0 1rem}label{display:block;margin:.5rem 0}input,textarea{width:100%;box-sizing:border-box;padding:.4rem;font-size:1rem}input[type=number]{width:5rem}button{padding:.7rem 1.2rem;font-size:1rem}.alerta{background:#fff3cd;padding:.8rem;border-radius:.4rem}small{color:#555}.cats{display:flex;flex-wrap:wrap;gap:.4rem;margin:.5rem 0 1rem}.cats a{padding:.3rem .7rem;border:1px solid #ccc;border-radius:1rem;text-decoration:none;color:inherit}details{border:1px solid #e3e3e3;border-radius:.5rem;margin:0 0 .7rem;padding:.3rem .7rem}summary{font-weight:600;font-size:1.1rem;padding:.4rem 0;cursor:pointer}.restaurante-menu-qr-platillo{display:flex;align-items:center;gap:.6rem}.restaurante-menu-qr-platillo img{width:64px;height:64px;object-fit:cover;border-radius:.4rem;flex:none}.restaurante-menu-qr-platillo span{flex:1}</style></head><body>${body}</body></html>`;
  return new Response(doc, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

/**
 * Menú QR en HTML simple (sin lanzador ni sesión): el cliente abre el enlace del QR en el navegador
 * y el form hace POST form-urlencoded a `pedidos` (relativo: misma base pública que esta ruta).
 */
async function menu_qr_html(ctx: KirletCtx): Promise<Response> {
  const token = ctx.query.get("t") ?? "";
  const limited = await throttle(ctx, `anon:${sha256_hex(token).slice(0, 16)}`, 60);
  if (limited) return limited;
  let qr: Awaited<ReturnType<typeof verify_qr_token>>;
  try {
    qr = await verify_qr_token(ctx.data, token);
  } catch {
    return html_page("Menú", `<h1>Menú</h1><p class="alerta" id="restaurante-menu-qr-error">Este código QR no es válido o ya no está vigente. Pide ayuda al personal.</p>`, 401);
  }
  const s = await effective_settings(ctx.data, qr.b);
  const enabled = qr.k === "mesa" ? s.qr_mesa_activo : qr.k === "autoservicio" ? s.autoservicio_activo : qr.k === "para_llevar" ? s.para_llevar_activo : s.domicilio_activo;
  if (enabled !== true) return html_page("Menú", `<h1>Menú</h1><p class="alerta" id="restaurante-menu-qr-error">Los pedidos por este medio no están disponibles por ahora.</p>`, 403);
  const table = qr.t ? await ctx.data.findOne("rest_table", { id: qr.t }) : null;
  const subtitle = table ? `Mesa ${table.name}` : qr.k === "delivery" ? "Pedido a domicilio" : "Pedido para llevar";
  const parts: string[] = [`<input type="hidden" name="t" value="${esc(token)}">`];
  // UX v2 (#512): categorías plegables (la primera abierta) con índice arriba y foto de cada platillo.
  const grupos = group_menu(await load_menu(qr.b, ctx.data));
  if (grupos.length > 1) parts.push(`<nav class="cats" id="restaurante-menu-qr-categorias">${grupos.map((g, i) => `<a href="#cat-${i}">${esc(g.categoria)}</a>`).join("")}</nav>`);
  grupos.forEach((g, i) => {
    parts.push(`<details id="cat-${i}" class="restaurante-menu-qr-categoria"${i === 0 ? " open" : ""}><summary>${esc(g.categoria)} <small>(${g.platillos.length})</small></summary>`);
    for (const p of g.platillos) {
      const foto = foto_segura(p.imagen);
      parts.push(`<label class="restaurante-menu-qr-platillo">${foto ? `<img src="${esc(foto)}" alt="" loading="lazy">` : ""}<span><b>${esc(p.nombre)}</b> · $${(p.precio_cents / 100).toFixed(2)}${p.descripcion ? `<br><small>${esc(p.descripcion)}</small>` : ""}</span><input type="number" name="qty_${esc(p.id)}" min="0" max="99" value="0" aria-label="Cantidad de ${esc(p.nombre)}"></label>`);
    }
    parts.push(`</details>`);
  });
  const req = qr.k === "delivery" ? " required" : "";
  parts.push(`<label>Tu nombre<input name="nombre" maxlength="120"></label>`);
  parts.push(`<label>Teléfono<input name="telefono" type="tel" maxlength="40"${req}></label>`);
  if (qr.k === "delivery") {
    parts.push(`<label>Calle y número<input name="calle" required></label><label>Colonia<input name="colonia" required></label><label>Referencias<input name="referencias"></label>`);
  }
  parts.push(`<label>Notas para la cocina<textarea name="notas" rows="2"></textarea></label>`);
  parts.push(`<button type="submit" id="restaurante-menu-qr-enviar">Enviar pedido</button>`);
  return html_page("Menú", `<h1>Menú</h1><p>${esc(subtitle)}</p><form id="restaurante-menu-qr-form" method="post" action="pedidos?respuesta=html">${parts.join("")}</form>`);
}

/** Respuesta en HTML al form del menú QR (`?respuesta=html`). */
function pedido_html(status: number, body: Record<string, unknown>): Response {
  if (status >= 400) {
    return html_page("Pedido no enviado", `<h1>No se pudo enviar el pedido</h1><p class="alerta" id="restaurante-menu-qr-error">${esc(body.message ?? body.error ?? "Error")}</p><p><a href="javascript:history.back()">Volver al menú</a></p>`, status);
  }
  return html_page("Pedido enviado", `<h1>¡Pedido enviado!</h1><p id="restaurante-menu-qr-ok">Folio <strong>${esc(body.folio)}</strong>. El personal lo revisa en un momento.</p>`, status);
}

const public_routes = [...integration_public_routes, ...define_routes({
  // Menú público: con llave de API (scope menu:read) o con el token de un QR vigente.
  "GET /public/menu": {
    public_access: "anonymous",
    handler: async (ctx) => {
      const raw = read_api_key(ctx.req);
      let branch = "";
      if (raw) {
        const auth = await authenticate_api_key(ctx.data, raw, "menu:read");
        const s = await effective_settings(ctx.data, auth.branch_id);
        if (s.api_publica_activa !== true) throw rule_error("api_apagada", "La API pública de pedidos no está activada", 403);
        const limited = await throttle(ctx, `key:${auth.key.id}`, Number(s.api_limite_por_minuto));
        if (limited) return limited;
        branch = auth.branch_id || ctx.query.get("sucursal") || "";
      } else {
        const qr = await verify_qr_token(ctx.data, ctx.query.get("t") ?? "");
        const limited = await throttle(ctx, `anon:${sha256_hex(ctx.query.get("t") ?? "").slice(0, 16)}`, 60);
        if (limited) return limited;
        branch = qr.b;
      }
      return { data: { sucursal: branch, categorias: group_menu(await load_menu(branch, ctx.data)) } };
    },
  },
  // Menú QR en HTML para el navegador (sin sesión); el form hace POST a /public/pedidos.
  "GET /public/menu-qr": {
    public_access: "anonymous",
    handler: (ctx) => menu_qr_html(ctx),
  },
  // Crear pedido (idempotente con `Idempotency-Key`).
  "POST /public/pedidos": {
    public_access: "anonymous",
    handler: async (ctx) => {
      const raw = read_api_key(ctx.req);
      const idem = ctx.req.headers.get("idempotency-key");
      let api_key_id: string | null = null;
      let api_branch: string | null = null;
      if (raw) {
        const auth = await authenticate_api_key(ctx.data, raw, "pedidos:create");
        api_key_id = String(auth.key.id);
        api_branch = auth.branch_id;
        const s = await effective_settings(ctx.data, auth.branch_id);
        const limited = await throttle(ctx, `key:${api_key_id}`, Number(s.api_limite_por_minuto));
        if (limited) return limited;
      } else {
        const limited = await throttle(ctx, `anon-ip:${client_ip(ctx.req)}`, 30);
        if (limited) return limited;
      }
      if (ctx.query.get("respuesta") === "html") {
        // Form del menú QR en HTML (`GET /public/menu-qr`): mismas reglas, respuesta legible.
        try {
          const out = await create_public_order(ctx.data, { body: await body_of(ctx), api_key_id, api_branch, idempotency_key: idem });
          return pedido_html(out.status, out.body as Record<string, unknown>);
        } catch (e) {
          const err = e as { status?: number; code?: string; message?: string };
          if (typeof err.status !== "number") throw e;
          return pedido_html(err.status, { error: err.code, message: err.message });
        }
      }
      const body = await body_of(ctx);
      const out = await create_public_order(ctx.data, { body, api_key_id, api_branch, idempotency_key: idem });
      return new Response(JSON.stringify({ data: out.body }), { status: out.status, headers: { "content-type": "application/json; charset=utf-8" } });
    },
  },
  // Estado de un pedido: llave de API (los suyos) o `?t=` token de seguimiento.
  "GET /public/pedidos/:folio": {
    public_access: "anonymous",
    handler: async (ctx) => {
      const raw = read_api_key(ctx.req);
      let api_key_id: string | null = null;
      if (raw) {
        const auth = await authenticate_api_key(ctx.data, raw, "pedidos:read");
        api_key_id = String(auth.key.id);
        const s = await effective_settings(ctx.data, auth.branch_id);
        const limited = await throttle(ctx, `key:${api_key_id}`, Number(s.api_limite_por_minuto));
        if (limited) return limited;
      } else {
        const limited = await throttle(ctx, `anon-ip:${client_ip(ctx.req)}`, 60);
        if (limited) return limited;
      }
      return { data: await public_status(ctx.data, ctx.params.folio!, { api_key_id, tracking_token: ctx.query.get("t") }) };
    },
  },
  // Registrar la URL de aviso (eventos firmados con HMAC); el secreto se muestra una sola vez.
  "POST /public/webhooks": {
    public_access: "anonymous",
    handler: async (ctx) => {
      const auth = await authenticate_api_key(ctx.data, read_api_key(ctx.req), "webhooks:write");
      const b = await ctx.body<{ url?: string; eventos?: string[] }>();
      const { row, secret } = await register_webhook(ctx.data, `api:${auth.key.name}`, {
        url: String(b.url ?? ""),
        eventos: b.eventos,
        branch_id: auth.branch_id,
        api_key_id: String(auth.key.id),
      });
      return ctx.created({ id: row.id, url: row.url, eventos: row.eventos, secret, aviso: "Guarda el secreto: no se vuelve a mostrar." });
    },
  },
})];

/** Página pública del menú (QR de la mesa): platillos con cantidad y datos de contacto. */
export const MENU_PAGE = {
  id: "restaurante.menu-publico",
  path: "menu-publico",
  public_access: "anonymous" as const,
  public_segment: "menu",
  public_label: "Menú",
  build: async ({ url, data }: { url: URL | null; data: import("@opus-perpetuus/imperium-core-kit").KirletDataClient }) => {
    const token = url?.searchParams.get("t") ?? "";
    const alert = (text: string): NoxUiNode => ({ component: "nox.alert", props: { tone: "warning", text }, text }) as NoxUiNode;
    let children: NoxUiNode[];
    let subtitle = "";
    try {
      const qr = await verify_qr_token(data, token);
      const s = await effective_settings(data, qr.b);
      const enabled = qr.k === "mesa" ? s.qr_mesa_activo : qr.k === "autoservicio" ? s.autoservicio_activo : qr.k === "para_llevar" ? s.para_llevar_activo : s.domicilio_activo;
      if (enabled !== true) {
        children = [alert("Los pedidos por este medio no están disponibles por ahora.")];
      } else {
        const table = qr.t ? await data.findOne("rest_table", { id: qr.t }) : null;
        subtitle = table ? `Mesa ${table.name}` : qr.k === "delivery" ? "Pedido a domicilio" : "Pedido para llevar";
        const menu = await load_menu(qr.b, data);
        // UX v2 (#512): pestaña «Menú» con tarjetas con foto por categoría (solo mirar) y pestaña «Pedir»
        // con el form de cantidades; así ninguna de las dos es una pantalla larguísima.
        const base = `/tienda-restaurante/menu?t=${encodeURIComponent(token)}`;
        const tab = url?.searchParams.get("tab") === "pedir" ? "pedir" : "menu";
        const nav = tabs("Menú", [
          { id: "menu", label: "Menú", href: base, active: tab === "menu" },
          { id: "pedir", label: "Pedir", href: `${base}&tab=pedir`, active: tab === "pedir" },
        ], "restaurante-menu-pestanas");
        if (tab === "menu") {
          const cats = await touch_menu(qr.b, data);
          const activa = cats.find((c) => c.nombre === url?.searchParams.get("cat"))?.nombre ?? cats[0]?.nombre ?? "";
          children = [
            nav,
            ...(cats.length > 1 ? [menu_tabs(cats, activa, (c) => `${base}&cat=${encodeURIComponent(c)}`)] : []),
            menu_cards(cats.find((c) => c.nombre === activa)?.platillos ?? [], { anchor: "restaurante-menu-qr-tarjetas", categoria: (p) => p.category }),
            { component: "nox.button", props: { text: "Hacer mi pedido", href: `${base}&tab=pedir`, variant: "primary", anchor: "restaurante-menu-ir-pedir" }, text: "Hacer mi pedido" } as NoxUiNode,
          ];
          return { id: "restaurante.menu-publico", owner: SUBJECT_ID, title: "Menú", page: { component: "nox.page", props: { title: "Menú", subtitle }, children } };
        }
        const fields: NoxUiNode[] = [{ component: "nox.input-hidden", props: { name: "t", value: token } } as NoxUiNode];
        for (const g of group_menu(menu)) {
          fields.push({ component: "nox.markdown-view", props: { content: `### ${g.categoria}` } } as NoxUiNode);
          for (const p of g.platillos) {
            fields.push({
              component: "nox.input-number",
              props: { name: `qty_${p.id}`, label: `${p.nombre} · $${(p.precio_cents / 100).toFixed(2)}`, help: p.descripcion || undefined, min: 0, max: 99, value: 0, anchor: "restaurante-menu-platillo" },
            } as NoxUiNode);
          }
        }
        fields.push({ component: "nox.input-text", props: { name: "nombre", label: "Tu nombre", anchor: "field-nombre" } } as NoxUiNode);
        fields.push({ component: "nox.input-text", props: { name: "telefono", label: "Teléfono", type: "tel", anchor: "field-telefono", required: qr.k === "delivery" } } as NoxUiNode);
        if (qr.k === "delivery") {
          fields.push({ component: "nox.input-text", props: { name: "calle", label: "Calle y número", required: true, anchor: "field-calle" } } as NoxUiNode);
          fields.push({ component: "nox.input-text", props: { name: "colonia", label: "Colonia", required: true, anchor: "field-colonia" } } as NoxUiNode);
          fields.push({ component: "nox.input-text", props: { name: "referencias", label: "Referencias", anchor: "field-referencias" } } as NoxUiNode);
        }
        fields.push({ component: "nox.input-textarea", props: { name: "notas", label: "Notas para la cocina", anchor: "field-notas" } } as NoxUiNode);
        fields.push({ component: "nox.button", props: { text: "Enviar pedido", anchor: "restaurante-menu-enviar" }, text: "Enviar pedido" } as NoxUiNode);
        children = [nav, { component: "nox.form", props: { method: "POST", action: "api://public/pedidos", anchor: "restaurante-menu-form" }, children: fields } as NoxUiNode];
      }
    } catch {
      children = [alert("Este código QR no es válido o ya no está vigente. Pide ayuda al personal.")];
    }
    return {
      id: "restaurante.menu-publico",
      owner: SUBJECT_ID,
      title: "Menú",
      page: { component: "nox.page", props: { title: "Menú", subtitle }, children },
    };
  },
};

export const public_module = define_module({
  resource: "public",
  labels: { singular: "Pedido público", plural: "Pedidos públicos (API y QR)", read: "Ver pedidos públicos", write: "Editar pedidos públicos" },
  routes: public_routes,
  tables: [],
  pages: [MENU_PAGE],
  menu: [],
});

// ── Bandeja de pedidos entrantes (personal) ────────────────────────────────────

const REVISION_TONE: Record<string, string> = { pendiente: "warning", aceptado: "success", rechazado: "danger" };

function decorate_order(r: DomainRow): DomainRow {
  return {
    ...r,
    revision_tone: REVISION_TONE[String(r.revision)] ?? "neutral",
    contacto_nombre: (r.contacto as { nombre?: string } | null)?.nombre ?? "",
    contacto_telefono: (r.contacto as { telefono?: string } | null)?.telefono ?? "",
    total: Number(r.total_cents ?? 0) / 100,
  };
}

const inbox_routes = define_routes({
  "GET /rest-public-order": async (ctx) => {
    const lq = ctx.list_query();
    const rows = await inbox(ctx.data, { branch_id: ctx.query.get("branch_id") ?? undefined, revision: ctx.query.get("revision") ?? undefined });
    const needle = lq.q?.toLowerCase();
    const filtered = needle ? rows.filter((r) => `${r.folio} ${JSON.stringify(r.contacto ?? {})}`.toLowerCase().includes(needle)) : rows;
    const page = filtered.slice(lq.skip, lq.skip + lq.take).map(decorate_order);
    return { data: page, total: filtered.length, total_elementos: filtered.length, pendientes: rows.filter((r) => r.revision === "pendiente").length };
  },
  "GET /rest-public-order/:id": async (ctx) => {
    const row = await ctx.data.findOne("rest_public_order", { id: ctx.params.id! });
    if (!row) return ctx.not_found();
    const lines = row.check_id ? await ctx.data.findMany("rest_check_line", { where: { check_id: String(row.check_id), public_order_id: String(row.id) }, limit: 200 }) : [];
    return { data: { ...decorate_order(row), lineas: lines } };
  },
  "POST /rest-public-order/:id/accept": async (ctx) => ({ data: decorate_order(await accept_public_order(ctx.data, ctx.actor ?? "personal", ctx.params.id!)) }),
  "POST /rest-public-order/:id/reject": async (ctx) => {
    const b = await ctx.body<{ motivo?: string }>();
    return { data: decorate_order(await reject_public_order(ctx.data, ctx.actor ?? "personal", ctx.params.id!, String(b.motivo ?? ""))) };
  },
  "POST /rest-public-order/:id/delivery": async (ctx) => {
    const b = await ctx.body<{ estado?: string }>();
    return { data: decorate_order(await set_delivery_state(ctx.data, ctx.actor ?? "personal", ctx.params.id!, String(b.estado ?? ""))) };
  },
});

export const inbox_module = crud_module({
  resource: "rest-public-order",
  table: rest_public_order_tables[0]!,
  singular: "Pedido entrante",
  plural: "Pedidos entrantes",
  subtitle: "QR, autoservicio, para llevar, domicilio y API: se revisan y se aceptan o rechazan",
  id_prefix: "rpor",
  crud: false,
  list_only: true,
  routes: inbox_routes,
  columns: [
    { key: "folio", label: "Folio", sortable: true, priority: 1 },
    { key: "revision", label: "Revisión", cell: "badge", badgeToneKey: "revision_tone", priority: 1 },
    { key: "tipo", label: "Tipo", priority: 1 },
    { key: "canal", label: "Canal", priority: 2 },
    { key: "contacto_nombre", label: "Cliente", priority: 2 },
    { key: "total", label: "Total", priority: 2 },
    { key: "estado_entrega", label: "Entrega", priority: 3 },
    { key: "created_at", label: "Recibido", sortable: true, priority: 3 },
  ],
  form: [],
  header_actions: {
    detail: [
      { id: "accept", label: "Aceptar y confirmar", variant: "primary", invoke: { method: "POST", action: `${API}/rest-public-order/:id/accept` }, refresh: "record", anchor: "restaurante-pedido-aceptar" },
      { id: "reject", label: "Rechazar", variant: "danger", confirm: "¿Rechazar este pedido?", invoke: { method: "POST", action: `${API}/rest-public-order/:id/reject` }, refresh: "record", anchor: "restaurante-pedido-rechazar" },
    ],
  },
});

// ── QR, llaves y webhooks (personal) ───────────────────────────────────────────

const qr_routes = define_routes({
  "GET /rest-qr-token": async (ctx) => {
    const rows = (await ctx.data.findMany("rest_qr_token", { orderBy: { created_at: "desc" }, limit: 500 })).map((r) => ({ ...r, token_hash: undefined }));
    return { data: rows, total_elementos: rows.length };
  },
  "POST /rest-qr-token/issue": async (ctx) => {
    const b = await ctx.body<{ branch_id?: string; table_id?: string; kind?: never; label?: string }>();
    const { token, row } = await issue_qr_token(ctx.data, ctx.actor, b);
    const base = (ctx.req.headers.get("origin") ?? "").replace(/\/$/, "");
    return ctx.created({ id: row.id, token, url: `${base}/tienda-restaurante/menu?t=${encodeURIComponent(token)}`, aviso: "El token solo se muestra ahora." });
  },
  "POST /rest-qr-token/:id/revoke": async (ctx) => {
    const row = await ctx.data.update("rest_qr_token", { id: ctx.params.id! }, { is_active: false, updated_by: ctx.actor, updated_at: new Date().toISOString() });
    return row ? { data: { ...row, token_hash: undefined } } : ctx.not_found();
  },
});

export const qr_module = crud_module({
  resource: "rest-qr-token",
  table: rest_qr_tables[0]!,
  singular: "Código QR",
  plural: "Códigos QR",
  subtitle: "Un QR por mesa (o de autoservicio / para llevar / domicilio); se puede revocar",
  id_prefix: "rqrt",
  crud: false,
  list_only: true,
  routes: qr_routes,
  columns: [
    { key: "label", label: "Etiqueta", priority: 1 },
    { key: "tipo", label: "Tipo", priority: 1 },
    { key: "table_id", label: "Mesa", priority: 2 },
    { key: "is_active", label: "Vigente", priority: 2 },
    { key: "created_at", label: "Creado", sortable: true, priority: 3 },
  ],
  form: [],
  header_actions: {
    detail: [{ id: "revoke", label: "Revocar", variant: "danger", confirm: "¿Revocar este QR?", invoke: { method: "POST", action: `${API}/rest-qr-token/:id/revoke` }, refresh: "record", anchor: "restaurante-qr-revocar" }],
  },
});

const key_routes = define_routes({
  "GET /rest-api-key": async (ctx) => {
    const rows = (await ctx.data.findMany("rest_api_key", { orderBy: { created_at: "desc" }, limit: 500 })).map((r) => ({ ...r, key_hash: undefined }));
    return { data: rows, total_elementos: rows.length };
  },
  "POST /rest-api-key/issue": async (ctx) => {
    const b = await ctx.body<{ name?: string; branch_id?: string; scopes?: string[] }>();
    const { key, row } = await create_api_key(ctx.data, ctx.actor, { name: String(b.name ?? ""), branch_id: b.branch_id, scopes: b.scopes });
    return ctx.created({ id: row.id, key, key_prefix: row.key_prefix, scopes: row.scopes, aviso: "Guarda la llave: no se vuelve a mostrar." });
  },
  "POST /rest-api-key/:id/revoke": async (ctx) => {
    const ts = new Date().toISOString();
    const row = await ctx.data.update("rest_api_key", { id: ctx.params.id! }, { is_active: false, revoked_at: ts, updated_by: ctx.actor, updated_at: ts });
    return row ? { data: { ...row, key_hash: undefined } } : ctx.not_found();
  },
});

export const api_key_module = crud_module({
  resource: "rest-api-key",
  table: rest_api_key_tables[0]!,
  tables: rest_api_key_tables,
  singular: "Llave de API",
  plural: "Llaves de API",
  subtitle: "Para conectar WhatsApp, sitio web u otras apps con la API pública de pedidos",
  id_prefix: "rkey",
  crud: false,
  list_only: true,
  routes: key_routes,
  columns: [
    { key: "name", label: "Nombre", sortable: true, priority: 1 },
    { key: "key_prefix", label: "Prefijo", priority: 2 },
    { key: "is_active", label: "Vigente", priority: 1 },
    { key: "last_used_at", label: "Último uso", priority: 3 },
  ],
  form: [],
  header_actions: {
    detail: [{ id: "revoke", label: "Revocar", variant: "danger", confirm: "¿Revocar esta llave?", invoke: { method: "POST", action: `${API}/rest-api-key/:id/revoke` }, refresh: "record", anchor: "restaurante-llave-revocar" }],
  },
});

const webhook_routes = define_routes({
  "GET /rest-webhook": async (ctx) => {
    const rows = (await ctx.data.findMany("rest_webhook", { orderBy: { created_at: "desc" }, limit: 500 })).map((r) => ({ ...r, secret: undefined }));
    return { data: rows, total_elementos: rows.length };
  },
  "GET /rest-webhook/deliveries": async (ctx) => {
    const lq = ctx.list_query();
    const where: Record<string, string> = {};
    const estado = ctx.query.get("estado");
    if (estado) where.estado = estado;
    const rows = await ctx.data.findMany("rest_webhook_delivery", { where, orderBy: { created_at: "desc" }, limit: lq.take, offset: lq.skip });
    return { data: rows, total_elementos: await ctx.data.count("rest_webhook_delivery", where) };
  },
  "POST /rest-webhook/register": async (ctx) => {
    const b = await ctx.body<{ url?: string; eventos?: string[]; branch_id?: string }>();
    const { row, secret } = await register_webhook(ctx.data, ctx.actor, { url: String(b.url ?? ""), eventos: b.eventos, branch_id: b.branch_id });
    return ctx.created({ id: row.id, url: row.url, eventos: row.eventos, secret, aviso: "Guarda el secreto: no se vuelve a mostrar." });
  },
  "POST /rest-webhook/deliveries/:id/retry": async (ctx) => ({ data: await attempt_delivery(ctx.data, ctx.params.id!) }),
  "POST /rest-webhook/:id/revoke": async (ctx) => {
    const row = await ctx.data.update("rest_webhook", { id: ctx.params.id! }, { is_active: false, updated_by: ctx.actor, updated_at: new Date().toISOString() });
    return row ? { data: { ...row, secret: undefined } } : ctx.not_found();
  },
});

export const webhook_module = crud_module({
  resource: "rest-webhook",
  table: rest_webhook_tables[0]!,
  tables: rest_webhook_tables,
  singular: "Webhook",
  plural: "Webhooks",
  subtitle: "Avisos firmados (HMAC) cuando cambia el estado de un pedido",
  id_prefix: "rwhk",
  crud: false,
  list_only: true,
  routes: webhook_routes,
  columns: [
    { key: "url", label: "URL", priority: 1 },
    { key: "is_active", label: "Activo", priority: 1 },
    { key: "created_at", label: "Creado", sortable: true, priority: 3 },
  ],
  form: [],
  header_actions: {
    detail: [{ id: "revoke", label: "Desactivar", variant: "danger", confirm: "¿Desactivar este webhook?", invoke: { method: "POST", action: `${API}/rest-webhook/:id/revoke` }, refresh: "record", anchor: "restaurante-webhook-desactivar" }],
  },
});

void opt;
void SLUG;
