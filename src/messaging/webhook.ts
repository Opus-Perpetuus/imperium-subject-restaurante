import type { KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { effective_settings } from "../domain/settings.ts";
import { handle_incoming } from "./bot.ts";
import { ProviderNotConfiguredError, get_messaging_provider, type IncomingMessage } from "./provider.ts";

/** Recepción del webhook de WhatsApp: firma, deduplicación y bot. Devuelve la respuesta HTTP. */

export type WebhookResult = { status: number; body: Record<string, unknown> };

function log(msg: string, extra: Record<string, unknown>): void {
  console.error(JSON.stringify({ msg, service: "subject-restaurante", ...extra }));
}

export async function receive_whatsapp(
  data: KirletDataClient,
  req: { headers: Record<string, string | undefined>; body: string; branch_id: string; menu_url?: string },
): Promise<WebhookResult> {
  const s = await effective_settings(data, req.branch_id);
  if (s.whatsapp_bot_activo !== true) return { status: 403, body: { error: "bot_apagado", message: "El bot de WhatsApp no está activado" } };
  let provider;
  try {
    provider = get_messaging_provider(String(s.whatsapp_proveedor));
  } catch (e) {
    if (e instanceof ProviderNotConfiguredError) return { status: 503, body: { error: "proveedor_sin_configurar", message: e.message, faltantes: e.faltantes } };
    throw e;
  }
  if (!provider) return { status: 403, body: { error: "sin_proveedor", message: "No hay proveedor de WhatsApp elegido" } };
  // Sin firma válida no se procesa nada (ni se revela si el bot existe más allá de lo anterior).
  if (!provider.verify_webhook({ headers: req.headers, body: req.body })) return { status: 401, body: { error: "firma_invalida", message: "Firma inválida" } };
  let payload: unknown;
  try {
    payload = JSON.parse(req.body);
  } catch {
    return { status: 400, body: { error: "cuerpo_invalido", message: "El cuerpo no es JSON" } };
  }
  const msgs: IncomingMessage[] = provider.parse_incoming_all ? provider.parse_incoming_all(payload) : [provider.parse_incoming(payload)].filter((m): m is IncomingMessage => m !== null);
  let procesados = 0;
  let duplicados = 0;
  for (const m of msgs) {
    const phone = m.from.replace(/\D/g, "");
    // Se registra primero: si el proveedor reintenta, el mensaje no se procesa dos veces (el carrito no se duplica).
    const seen = await data.findOne("rest_wa_message", { proveedor: provider.name, provider_id: m.provider_id, direccion: "entrada" });
    if (seen) {
      duplicados++;
      continue;
    }
    const ts = now_iso();
    try {
      await data.insert("rest_wa_message", { id: new_id("rwam"), branch_id: req.branch_id, telefono: phone, direccion: "entrada", texto: m.text.slice(0, 1000), provider_id: m.provider_id, proveedor: provider.name, created_at: ts, updated_at: ts });
    } catch {
      duplicados++;
      continue;
    }
    try {
      await handle_incoming(data, provider, m, { branch_id: req.branch_id, menu_url: req.menu_url });
      procesados++;
    } catch (e) {
      log("whatsapp_bot_failed", { provider_id: m.provider_id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { status: 200, body: { ok: true, procesados, duplicados } };
}
