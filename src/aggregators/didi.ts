import { createHash } from "node:crypto";
import { safe_equal } from "../domain/crypto.ts";
import { cents, num, str, type AggregatorAdapter, type NormalizedOrder } from "./contract.ts";

/**
 * DiDi Food (plataforma abierta, developer.didi-food.com). El portal exige autorización y credenciales de
 * socio para ver la API completa; este adaptador sigue el protocolo público de la familia DiDi Food/99Food:
 * cabecera `didi-header-sign` = MD5(cuerpo_crudo + APP_SECRET), eventos `{app_id, app_shop_id, type, data}`.
 * TODO VALIDAR en el sandbox con las credenciales de Alba: nombres de campos del pedido (`data.order_info`…),
 * tipo de evento de pedido nuevo (`orderNew`) y las URL para aceptar/rechazar/marcar listo (por eso `push_status`
 * solo actúa si se configuran API_BASE y APP_ID, y las rutas se pueden cambiar con ACCEPT_PATH/REJECT_PATH/READY_PATH).
 *
 * Variables (prefijo RESTAURANTE_DIDI): APP_SECRET (obligatoria); opcionales: APP_ID, API_BASE, ACCEPT_PATH, REJECT_PATH, READY_PATH.
 */
const md5 = (s: string) => createHash("md5").update(s).digest("hex");

export const didi: AggregatorAdapter = {
  name: "didi",
  label: "DiDi Food",
  env: { required: ["APP_SECRET"], optional: ["APP_ID", "API_BASE", "ACCEPT_PATH", "REJECT_PATH", "READY_PATH"] },

  verify_webhook(req, creds) {
    const sig = req.headers["didi-header-sign"];
    return typeof sig === "string" && safe_equal(sig.toLowerCase(), md5(req.body + creds.APP_SECRET!));
  },

  async parse_order(payload) {
    const p = payload as Record<string, any> | null;
    if (!p || !/^order.?(new|create)/i.test(str(p.type))) return null;
    const d = p.data ?? {};
    const info = d.order_info ?? d;
    const items = Array.isArray(d.order_items ?? d.items) ? (d.order_items ?? d.items) : [];
    const recv = d.receive_address ?? d.customer ?? {};
    if (!info.order_id || items.length === 0) return null;
    const out: NormalizedOrder = {
      external_id: str(info.order_id),
      store_id: str(p.app_shop_id) || undefined,
      cliente: { nombre: str(recv.name ?? recv.first_name) || "Cliente DiDi Food", telefono: str(recv.phone ?? recv.phone_number) || undefined },
      items: items.map((i: Record<string, unknown>) => ({ external_id: str(i.app_item_id ?? i.sku ?? i.id), nombre: str(i.name), cantidad: num(i.amount ?? i.quantity) ?? 1, notas: str(i.remark) || undefined, precio_cents: cents(i.price) })),
      total_cents: cents(info.order_price ?? info.total),
      notas: str(info.remark) || undefined,
    };
    return out;
  },

  async push_status(evento, ref, { creds, fetch }) {
    if (!creds.API_BASE || !creds.APP_ID || evento === "entregado") return "omitido";
    const path = evento === "aceptado" ? (creds.ACCEPT_PATH ?? "/order/confirm") : evento === "rechazado" ? (creds.REJECT_PATH ?? "/order/cancel") : (creds.READY_PATH ?? "/order/ready");
    const body = JSON.stringify({ app_id: creds.APP_ID, order_id: ref.external_id, reason: ref.motivo });
    const res = await fetch(`${creds.API_BASE.replace(/\/+$/, "")}${path}`, { method: "POST", headers: { "content-type": "application/json", "didi-header-sign": md5(body + creds.APP_SECRET!) }, body });
    if (res.status < 200 || res.status >= 300) throw new Error(`DiDi Food respondió ${res.status}`);
    return "enviado";
  },
};
