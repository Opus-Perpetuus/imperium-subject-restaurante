import { hmac_hex, safe_equal } from "../domain/crypto.ts";
import type { HttpFetch } from "./meta-cloud.ts";
import type { IncomingMessage, MessagingProvider, WebhookRequestLike } from "./provider.ts";
import { ProviderNotConfiguredError } from "./provider.ts";
import { order_status_text } from "./text.ts";

/**
 * Adaptador de un hub propio de WhatsApp (sesión vinculada tipo Baileys/whatsapp-web) por HTTP.
 * Contrato que debe cumplir el hub:
 *   POST {URL}/send  {to, text}  con `Authorization: Bearer <TOKEN>` → 2xx {id}
 *   Webhook hacia /public/whatsapp/webhook con {id, from, text, timestamp} y cabecera
 *   `x-hub-signature` = HMAC-SHA256 hex del cuerpo con el secreto compartido.
 * Variables de entorno (sin claves en el código):
 *   RESTAURANTE_WA_HUB_URL, RESTAURANTE_WA_HUB_TOKEN, RESTAURANTE_WA_HUB_SECRET
 * Riesgo: las sesiones no oficiales pueden violar los términos de WhatsApp y bloquear el número.
 */

export type HubConfig = { url: string; token: string; secret: string; fetch?: HttpFetch };
const digits = (to: string) => String(to ?? "").replace(/\D/g, "");

export class HubProvider implements MessagingProvider {
  readonly name = "hub_propio" as const;
  constructor(private cfg: HubConfig) {}

  static from_env(env: Record<string, string | undefined>, fetcher?: HttpFetch): HubProvider {
    const names = ["RESTAURANTE_WA_HUB_URL", "RESTAURANTE_WA_HUB_TOKEN", "RESTAURANTE_WA_HUB_SECRET"] as const;
    const missing = names.filter((n) => !env[n]?.trim());
    if (missing.length) throw new ProviderNotConfiguredError("hub_propio", [...missing]);
    return new HubProvider({ url: env[names[0]]!.trim().replace(/\/+$/, ""), token: env[names[1]]!.trim(), secret: env[names[2]]!.trim(), fetch: fetcher });
  }

  private async send(to: string, text: string): Promise<{ provider_id: string }> {
    const num = digits(to);
    if (!num) throw new Error("falta el destinatario");
    const f: HttpFetch = this.cfg.fetch ?? ((u, i) => fetch(u, i));
    const res = await f(`${this.cfg.url}/send`, { method: "POST", headers: { authorization: `Bearer ${this.cfg.token}`, "content-type": "application/json" }, body: JSON.stringify({ to: num, text: String(text).slice(0, 4096) }) });
    const raw = await res.text();
    if (res.status < 200 || res.status >= 300) throw new Error(`El hub respondió ${res.status}: ${raw.slice(0, 200)}`);
    let id = "";
    try {
      id = String((JSON.parse(raw) as { id?: string }).id ?? "");
    } catch {
      /* sin JSON */
    }
    if (!id) throw new Error("El hub no devolvió el id del mensaje");
    return { provider_id: id };
  }

  send_text(to: string, text: string) {
    return this.send(to, text);
  }
  send_menu_link(to: string, url: string) {
    return this.send(to, `Este es nuestro menú: ${url}`);
  }
  send_order_status(to: string, folio: string, estado: string) {
    return this.send(to, order_status_text(folio, estado));
  }

  parse_incoming(payload: unknown): IncomingMessage | null {
    const p = payload as { id?: unknown; from?: unknown; text?: unknown; timestamp?: unknown } | null;
    if (!p || typeof p.id !== "string" || typeof p.from !== "string" || typeof p.text !== "string") return null;
    const t = typeof p.timestamp === "string" ? p.timestamp : typeof p.timestamp === "number" ? new Date(p.timestamp * 1000).toISOString() : new Date(0).toISOString();
    return { from: p.from, text: p.text, timestamp: t, provider_id: p.id };
  }

  verify_webhook(req: WebhookRequestLike): boolean {
    const sig = req.headers["x-hub-signature"];
    return typeof sig === "string" && safe_equal(sig.toLowerCase(), hmac_hex(this.cfg.secret, req.body));
  }

  sign(body: string): string {
    return hmac_hex(this.cfg.secret, body);
  }
}
