import { hmac_hex, safe_equal } from "../domain/crypto.ts";
import type { IncomingMessage, MessagingProvider, WebhookRequestLike } from "./provider.ts";
import { ProviderNotConfiguredError } from "./provider.ts";
import { order_status_text } from "./text.ts";

/**
 * Adaptador de la API Cloud de WhatsApp (Meta). Sin credenciales en el código:
 *   RESTAURANTE_WA_META_TOKEN       token de acceso permanente (usuario del sistema)
 *   RESTAURANTE_WA_META_PHONE_ID    ID del número de teléfono
 *   RESTAURANTE_WA_META_APP_SECRET  secreto de la app (firma X-Hub-Signature-256 de los webhooks)
 *   RESTAURANTE_WA_META_VERIFY_TOKEN  texto que tú eliges para el apretón de manos del webhook
 *   RESTAURANTE_WA_META_API_VERSION (opcional, por defecto v21.0)
 * Nota: Meta solo permite texto libre dentro de las 24 h siguientes al último mensaje del cliente;
 * fuera de esa ventana hacen falta plantillas aprobadas (no incluidas aquí).
 */

export type HttpFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; text(): Promise<string> }>;

export type MetaConfig = { token: string; phone_id: string; app_secret: string; verify_token: string; api_version?: string; base_url?: string; fetch?: HttpFetch };

const digits = (to: string) => String(to ?? "").replace(/\D/g, "");

export class MetaCloudProvider implements MessagingProvider {
  readonly name = "meta_cloud" as const;
  constructor(private cfg: MetaConfig) {}

  static from_env(env: Record<string, string | undefined>, fetcher?: HttpFetch): MetaCloudProvider {
    const names = { token: "RESTAURANTE_WA_META_TOKEN", phone_id: "RESTAURANTE_WA_META_PHONE_ID", app_secret: "RESTAURANTE_WA_META_APP_SECRET", verify_token: "RESTAURANTE_WA_META_VERIFY_TOKEN" } as const;
    const missing = Object.values(names).filter((n) => !env[n]?.trim());
    if (missing.length) throw new ProviderNotConfiguredError("meta_cloud", missing);
    return new MetaCloudProvider({
      token: env[names.token]!.trim(),
      phone_id: env[names.phone_id]!.trim(),
      app_secret: env[names.app_secret]!.trim(),
      verify_token: env[names.verify_token]!.trim(),
      api_version: env.RESTAURANTE_WA_META_API_VERSION?.trim() || undefined,
      fetch: fetcher,
    });
  }

  private async post(to: string, body: Record<string, unknown>): Promise<{ provider_id: string }> {
    const num = digits(to);
    if (!num) throw new Error("falta el destinatario");
    const url = `${this.cfg.base_url ?? "https://graph.facebook.com"}/${this.cfg.api_version ?? "v21.0"}/${encodeURIComponent(this.cfg.phone_id)}/messages`;
    const f: HttpFetch = this.cfg.fetch ?? ((u, i) => fetch(u, i));
    const res = await f(url, {
      method: "POST",
      headers: { authorization: `Bearer ${this.cfg.token}`, "content-type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: num, ...body }),
    });
    const text = await res.text();
    if (res.status < 200 || res.status >= 300) throw new Error(`Meta respondió ${res.status}: ${text.slice(0, 200)}`);
    let id = "";
    try {
      id = String((JSON.parse(text) as { messages?: Array<{ id?: string }> }).messages?.[0]?.id ?? "");
    } catch {
      /* respuesta no JSON */
    }
    if (!id) throw new Error("Meta no devolvió el id del mensaje");
    return { provider_id: id };
  }

  send_text(to: string, text: string) {
    return this.post(to, { type: "text", text: { preview_url: false, body: String(text).slice(0, 4096) } });
  }
  send_menu_link(to: string, url: string) {
    return this.post(to, { type: "text", text: { preview_url: true, body: `Este es nuestro menú: ${url}` } });
  }
  send_order_status(to: string, folio: string, estado: string) {
    return this.post(to, { type: "text", text: { preview_url: false, body: order_status_text(folio, estado) } });
  }

  parse_incoming_all(payload: unknown): IncomingMessage[] {
    const out: IncomingMessage[] = [];
    const entries = (payload as { entry?: unknown })?.entry;
    if (!Array.isArray(entries)) return out;
    for (const e of entries) {
      for (const ch of Array.isArray(e?.changes) ? e.changes : []) {
        const v = ch?.value;
        for (const m of Array.isArray(v?.messages) ? v.messages : []) {
          let text: string | null = null;
          if (m?.type === "text" && typeof m.text?.body === "string") text = m.text.body;
          else if (m?.type === "interactive") text = m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? null;
          else if (m?.type === "button" && typeof m.button?.text === "string") text = m.button.text;
          if (typeof m?.id !== "string" || typeof m?.from !== "string" || text === null) continue;
          const secs = Number(m.timestamp);
          out.push({ from: m.from, text, timestamp: Number.isFinite(secs) ? new Date(secs * 1000).toISOString() : new Date(0).toISOString(), provider_id: m.id });
        }
      }
    }
    return out;
  }

  parse_incoming(payload: unknown): IncomingMessage | null {
    return this.parse_incoming_all(payload)[0] ?? null;
  }

  verify_webhook(req: WebhookRequestLike): boolean {
    const header = req.headers["x-hub-signature-256"];
    if (typeof header !== "string" || !header.startsWith("sha256=")) return false;
    return safe_equal(header.slice(7).toLowerCase(), hmac_hex(this.cfg.app_secret, req.body));
  }

  /** Apretón de manos inicial de Meta (GET con hub.mode/hub.verify_token/hub.challenge). */
  verify_challenge(q: { mode?: string | null; token?: string | null; challenge?: string | null }): string | null {
    if (q.mode === "subscribe" && q.token && safe_equal(q.token, this.cfg.verify_token) && q.challenge) return q.challenge;
    return null;
  }

  /** Solo pruebas: firma de ejemplo para un cuerpo. */
  sign(body: string): string {
    return `sha256=${hmac_hex(this.cfg.app_secret, body)}`;
  }
}
