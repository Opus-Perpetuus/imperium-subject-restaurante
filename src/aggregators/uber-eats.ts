import { hmac_hex, safe_equal } from "../domain/crypto.ts";
import { cents, num, str, token_request, type AggregatorAdapter, type NormalizedOrder } from "./contract.ts";

/**
 * Uber Eats (Marketplace). Firma: `X-Uber-Signature` = HMAC-SHA256 hex del cuerpo con el client secret.
 * El webhook `orders.notification` solo trae `resource_href`/`resource_id`: el detalle se pide con GET
 * (OAuth client_credentials, scope eats.order). Hay que aceptar o negar en 11.5 min o se cancela:
 * POST /v1/eats/orders/{id}/accept_pos_order o deny_pos_order (documentado en developer.uber.com).
 * POR VALIDAR en sandbox: forma exacta de `carts[].items[]` (se lee external_data/id, title, quantity).
 *
 * Variables (prefijo RESTAURANTE_UBER_EATS): CLIENT_ID y CLIENT_SECRET (obligatorias); API_BASE y AUTH_URL opcionales.
 */
const API = "https://api.uber.com";
const AUTH = "https://auth.uber.com/oauth/v2/token";

async function token(creds: Record<string, string>, fetch: Parameters<typeof token_request>[0]): Promise<string> {
  return token_request(fetch, creds.AUTH_URL ?? AUTH, { client_id: creds.CLIENT_ID!, client_secret: creds.CLIENT_SECRET!, grant_type: "client_credentials", scope: "eats.order" }, true);
}

export const uber_eats: AggregatorAdapter = {
  name: "uber_eats",
  label: "Uber Eats",
  env: { required: ["CLIENT_ID", "CLIENT_SECRET"], optional: ["API_BASE", "AUTH_URL"] },

  verify_webhook(req, creds) {
    const sig = req.headers["x-uber-signature"];
    return typeof sig === "string" && safe_equal(sig.toLowerCase(), hmac_hex(creds.CLIENT_SECRET!, req.body));
  },

  async parse_order(payload, { creds, fetch }) {
    const p = payload as Record<string, any> | null;
    if (p?.event_type !== "orders.notification" || !p?.meta?.resource_id) return null;
    const base = (creds.API_BASE ?? API).replace(/\/+$/, "");
    const id = str(p.meta.resource_id);
    // Solo se sigue el href si apunta a Uber (no se confía en una URL arbitraria del cuerpo).
    const href = typeof p.resource_href === "string" && /^https:\/\/([a-z0-9-]+\.)*uber\.com\//i.test(p.resource_href) ? p.resource_href : `${base}/v1/eats/orders/${encodeURIComponent(id)}`;
    const tk = await token(creds, fetch);
    const res = await fetch(`${href}${href.includes("?") ? "&" : "?"}expand=carts`, { method: "GET", headers: { authorization: `Bearer ${tk}`, accept: "application/json" } });
    const text = await res.text();
    if (res.status < 200 || res.status >= 300) throw new Error(`Uber Eats respondió ${res.status} al pedir el pedido`);
    const o = (JSON.parse(text) as { order?: Record<string, any> }).order ?? (JSON.parse(text) as Record<string, any>);
    const items = (Array.isArray(o.carts) ? o.carts : []).flatMap((c: Record<string, any>) => (Array.isArray(c.items) ? c.items : []));
    const eater = o.eater ?? {};
    const out: NormalizedOrder = {
      external_id: str(o.id ?? id),
      store_id: str(o.store?.id) || undefined,
      cliente: { nombre: [eater.first_name, eater.last_name].filter(Boolean).join(" ").trim() || "Cliente Uber Eats", telefono: str(eater.phone ?? eater.phone_number) || undefined },
      items: items.map((i: Record<string, any>) => ({
        external_id: str(i.external_data || i.id),
        nombre: str(i.title ?? i.name),
        cantidad: num(i.quantity) ?? 1,
        notas: str(i.special_instructions ?? i.customer_request?.special_instructions) || undefined,
        precio_cents: cents(i.price?.unit_price?.amount_e5 !== undefined ? Number(i.price.unit_price.amount_e5) / 1e5 : undefined),
      })),
      notas: str(o.special_instructions) || undefined,
    };
    return out.items.length ? out : null;
  },

  async push_status(evento, ref, { creds, fetch }) {
    if (evento !== "aceptado" && evento !== "rechazado") return "omitido";
    const tk = await token(creds, fetch);
    const base = (creds.API_BASE ?? API).replace(/\/+$/, "");
    const path = evento === "aceptado" ? "accept_pos_order" : "deny_pos_order";
    const body = evento === "aceptado" ? { reason: "Aceptado por el restaurante", ...(ref.prep_minutes ? { pickup_time: Math.floor(Date.now() / 1000) + Math.round(ref.prep_minutes) * 60 } : {}) } : { reason: { explanation: ref.motivo || "Pedido rechazado por el restaurante", code: "OTHER" } };
    const res = await fetch(`${base}/v1/eats/orders/${encodeURIComponent(ref.external_id)}/${path}`, { method: "POST", headers: { authorization: `Bearer ${tk}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    if (res.status < 200 || res.status >= 300) throw new Error(`Uber Eats respondió ${res.status}`);
    return "enviado";
  },
};
