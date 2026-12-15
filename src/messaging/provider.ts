import { hmac_hex, safe_equal } from "../domain/crypto.ts";
import { MetaCloudProvider } from "./meta-cloud.ts";
import { HubProvider } from "./hub.ts";

/**
 * Contrato `MessagingProvider` (plan §16): WhatsApp con proveedor intercambiable.
 * Los endpoints públicos de pedidos NO dependen de él (reciben pedidos neutros con `canal`).
 * Adaptadores: `meta_cloud` (API Cloud de Meta), `hub_propio` (hub HTTP propio) y uno falso para pruebas.
 * Ninguno trae credenciales: se leen del entorno.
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
  /** Si el proveedor agrupa varios mensajes en una petición (Meta lo hace), todos; si no, se usa `parse_incoming`. */
  parse_incoming_all?(payload: unknown): IncomingMessage[];
}

export { order_status_text } from "./text.ts";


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

/** Faltan variables de entorno del proveedor (nunca se guardan claves en el código ni en la base). */
export class ProviderNotConfiguredError extends Error {
  constructor(
    public proveedor: string,
    public faltantes: string[],
  ) {
    super(`El proveedor de WhatsApp «${proveedor}» no está configurado; faltan las variables de entorno: ${faltantes.join(", ")}`);
  }
}

export type EnvLike = Record<string, string | undefined>;

/**
 * Elige el adaptador según el ajuste `whatsapp_proveedor`. `ninguno` → `null`.
 * Los adaptadores reales leen sus credenciales del entorno (`RESTAURANTE_WA_*`); sin ellas lanzan
 * `ProviderNotConfiguredError`.
 */
export function get_messaging_provider(proveedor: string, env: EnvLike = process.env): MessagingProvider | null {
  if (override) return override;
  if (proveedor === "ninguno") return null;
  if (proveedor === "meta_cloud") return MetaCloudProvider.from_env(env);
  if (proveedor === "hub_propio") return HubProvider.from_env(env);
  throw new Error(`Proveedor de WhatsApp desconocido: ${proveedor}`);
}
