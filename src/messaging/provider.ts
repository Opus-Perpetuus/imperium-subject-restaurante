import { hmac_hex, safe_equal } from "../domain/crypto.ts";

/**
 * Contrato `MessagingProvider` (plan §16): WhatsApp con proveedor intercambiable.
 * Los endpoints públicos de pedidos NO dependen de él (reciben pedidos neutros con `canal`).
 * En esta entrega solo existe el contrato, un adaptador falso y las pruebas de contrato;
 * los adaptadores reales `meta_cloud` y `hub_propio` son trabajo futuro.
 *
 * Riesgo: las sesiones no oficiales (hub propio / Baileys / whatsapp-web) pueden violar los
 * términos de WhatsApp y llevar al bloqueo temporal o permanente del número. Por eso
 * `meta_cloud` (API Cloud oficial, webhooks firmados) es la opción recomendada por defecto.
 */

export const PROVEEDORES = ["ninguno", "meta_cloud", "hub_propio"] as const;
export type ProveedorWhatsapp = (typeof PROVEEDORES)[number];

export type IncomingMessage = {
  from: string;
  text: string;
  timestamp: string;
  provider_id: string;
};

export type WebhookRequestLike = {
  headers: Record<string, string | undefined>;
  body: string;
};

export interface MessagingProvider {
  readonly name: ProveedorWhatsapp | "fake";
  send_text(to: string, text: string): Promise<{ provider_id: string }>;
  send_menu_link(to: string, url: string): Promise<{ provider_id: string }>;
  send_order_status(to: string, folio: string, estado: string): Promise<{ provider_id: string }>;
  /** Normaliza el payload crudo del proveedor; `null` si no es un mensaje de texto entrante. */
  parse_incoming(payload: unknown): IncomingMessage | null;
  /** `true` solo si la petición viene firmada correctamente por el proveedor. */
  verify_webhook(req: WebhookRequestLike): boolean;
}

export class ProviderNotImplementedError extends Error {
  constructor(public proveedor: string) {
    super(`El proveedor de WhatsApp «${proveedor}» aún no tiene adaptador (solo contrato y adaptador falso).`);
  }
}

/** Adaptador falso de pruebas: guarda lo que «envía» y firma con HMAC-SHA256 en `x-fake-signature`. */
export class FakeMessagingProvider implements MessagingProvider {
  readonly name = "fake" as const;
  readonly sent: Array<{ kind: string; to: string; text: string; provider_id: string }> = [];
  private n = 0;

  constructor(private secret = "fake-secret") {}

  private push(kind: string, to: string, text: string): { provider_id: string } {
    if (!to) throw new Error("falta el destinatario");
    const provider_id = `fake-${++this.n}`;
    this.sent.push({ kind, to, text, provider_id });
    return { provider_id };
  }

  async send_text(to: string, text: string) {
    return this.push("text", to, text);
  }
  async send_menu_link(to: string, url: string) {
    return this.push("menu_link", to, url);
  }
  async send_order_status(to: string, folio: string, estado: string) {
    return this.push("order_status", to, `${folio}:${estado}`);
  }

  parse_incoming(payload: unknown): IncomingMessage | null {
    const p = payload as { from?: unknown; text?: unknown; timestamp?: unknown; id?: unknown } | null;
    if (!p || typeof p.from !== "string" || typeof p.text !== "string" || typeof p.id !== "string") return null;
    return { from: p.from, text: p.text, timestamp: typeof p.timestamp === "string" ? p.timestamp : new Date(0).toISOString(), provider_id: p.id };
  }

  sign(body: string): string {
    return hmac_hex(this.secret, body);
  }

  verify_webhook(req: WebhookRequestLike): boolean {
    const sig = req.headers["x-fake-signature"];
    return typeof sig === "string" && safe_equal(sig, this.sign(req.body));
  }
}

let override: MessagingProvider | null = null;
/** Pruebas: fija el adaptador devuelto por `get_messaging_provider`. */
export function set_messaging_provider(p: MessagingProvider | null): void {
  override = p;
}

/** Elige el adaptador según el ajuste `whatsapp_proveedor`. `ninguno` → `null`. */
export function get_messaging_provider(proveedor: string): MessagingProvider | null {
  if (override) return override;
  if (proveedor === "ninguno") return null;
  if (proveedor === "meta_cloud" || proveedor === "hub_propio") throw new ProviderNotImplementedError(proveedor);
  throw new Error(`Proveedor de WhatsApp desconocido: ${proveedor}`);
}
