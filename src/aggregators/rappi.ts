import { hmac_hex, safe_equal } from "../domain/crypto.ts";
import { cents, num, str, token_request, type AggregatorAdapter, type NormalizedOrder } from "./contract.ts";

/**
 * Rappi (Partners API). Firma: cabecera `Rappi-Signature: t=<ts>,sign=<hmac>` con
 * HMAC-SHA256(secreto_del_webhook, "<ts>.<cuerpo>") — documentado en dev-portal.rappi.com/webhook-events.
 * Pedido nuevo: evento NEW_ORDER (`order_detail`, `customer`, `store`). Los avisos anticipados
 * (NEW_ORDER_SCHEDULED, traen `action`) y otros eventos se ignoran.
 * Estados: PUT take/{minutos}, PUT reject, POST ready-for-pickup (documentados en managing-user-orders).
 * POR VALIDAR en sandbox con las cuentas de Alba: nombre de la cabecera de autorización y URL de autenticación.
 *
 * Variables (prefijo RESTAURANTE_RAPPI): WEBHOOK_SECRET (obligatoria); para avisar estados:
 * CLIENT_ID, CLIENT_SECRET, API_BASE (dominio de tu país), AUTH_URL, AUDIENCE y AUTH_HEADER (por defecto x-authorization).
 */
export const rappi: AggregatorAdapter = {
  name: "rappi",
  label: "Rappi",
  env: { required: ["WEBHOOK_SECRET"], optional: ["CLIENT_ID", "CLIENT_SECRET", "API_BASE", "AUTH_URL", "AUDIENCE", "AUTH_HEADER"] },

  verify_webhook(req, creds) {
    const header = req.headers["rappi-signature"];
    if (typeof header !== "string") return false;
    const parts = Object.fromEntries(header.split(",").map((p) => [p.slice(0, p.indexOf("=")).trim(), p.slice(p.indexOf("=") + 1).trim()]));
    if (!parts.t || !parts.sign) return false;
    const ts = Number(parts.t);
    // Si el sello parece una fecha (segundos o milisegundos), se rechazan repeticiones viejas.
    const secs = ts > 1e12 ? ts / 1000 : ts;
    if (secs > 1e9 && Math.abs(Date.now() / 1000 - secs) > 900) return false;
    return safe_equal(parts.sign.toLowerCase(), hmac_hex(creds.WEBHOOK_SECRET!, `${parts.t}.${req.body}`));
  },

  async parse_order(payload) {
    const p = payload as Record<string, any> | null;
    const d = p?.order_detail;
    if (!d || p?.action || !Array.isArray(d.items) || !d.order_id) return null;
    const c = p?.customer ?? {};
    const out: NormalizedOrder = {
      external_id: str(d.order_id),
      store_id: str(p?.store?.external_id ?? p?.store?.internal_id) || undefined,
      cliente: { nombre: [c.first_name, c.last_name].filter(Boolean).join(" ").trim() || "Cliente Rappi", telefono: str(c.phone_number) || undefined },
      items: d.items.map((i: Record<string, unknown>) => ({ external_id: str(i.sku || i.id), nombre: str(i.name), cantidad: num(i.quantity) ?? 1, notas: str(i.comments) || undefined, precio_cents: cents(i.unit_price_with_discount ?? i.price) })),
      total_cents: cents(d.totals?.total_order),
      notas: str(d.comments) || undefined,
    };
    return out;
  },

  async push_status(evento, ref, { creds, fetch }) {
    const { CLIENT_ID, CLIENT_SECRET, API_BASE, AUTH_URL } = creds;
    if (!CLIENT_ID || !CLIENT_SECRET || !API_BASE || !AUTH_URL || evento === "entregado") return "omitido";
    const token = await token_request(fetch, AUTH_URL, { client_id: CLIENT_ID, client_secret: CLIENT_SECRET, audience: creds.AUDIENCE ?? "", grant_type: "client_credentials" }, false);
    const base = `${API_BASE.replace(/\/+$/, "")}/api/v2/restaurants-integrations-public-api/orders/${encodeURIComponent(ref.external_id)}`;
    const headers = { [(creds.AUTH_HEADER ?? "x-authorization").toLowerCase()]: `Bearer ${token}`, "content-type": "application/json" };
    const call =
      evento === "aceptado"
        ? { url: `${base}/take/${Math.max(1, Math.round(ref.prep_minutes ?? 20))}`, method: "PUT" }
        : evento === "rechazado"
          ? { url: `${base}/reject`, method: "PUT", body: JSON.stringify({ reason: ref.motivo || "Pedido rechazado por el restaurante" }) }
          : { url: `${base}/ready-for-pickup`, method: "POST" };
    const res = await fetch(call.url, { method: call.method, headers, body: (call as { body?: string }).body });
    if (res.status < 200 || res.status >= 300) throw new Error(`Rappi respondió ${res.status}`);
    return "enviado";
  },
};
