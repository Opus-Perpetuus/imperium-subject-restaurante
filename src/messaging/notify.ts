import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { CANALES_AGREGADOR } from "../domain/constants.ts";
import { effective_settings } from "../domain/settings.ts";
import { get_messaging_provider } from "./provider.ts";
import { order_status_text } from "./text.ts";

/** Avisos al cliente cuando cambia su pedido (WhatsApp) y al agregador (Rappi/Uber Eats/DiDi). Nunca rompe el flujo del restaurante. */

export type OrderEvent = "aceptado" | "rechazado" | "estado";

function log(msg: string, extra: Record<string, unknown>): void {
  console.error(JSON.stringify({ msg, service: "subject-restaurante", ...extra }));
}

export async function notify_order(data: KirletDataClient, order: DomainRow, evento: OrderEvent, motivo?: string): Promise<void> {
  try {
    if (order.canal === "whatsapp") {
      const to = String((order.contacto as { telefono?: string } | null)?.telefono ?? "");
      if (!to) return;
      const s = await effective_settings(data, String(order.branch_id ?? ""));
      const provider = get_messaging_provider(String(s.whatsapp_proveedor));
      if (!provider) return;
      const folio = String(order.folio);
      if (evento === "rechazado") await provider.send_text(to, order_status_text(folio, "rechazado", motivo ?? String(order.motivo_rechazo ?? "")));
      else await provider.send_order_status(to, folio, evento === "aceptado" ? "aceptado" : String(order.estado_entrega ?? "recibido"));
      return;
    }
    if ((CANALES_AGREGADOR as readonly string[]).includes(String(order.canal))) {
      const { sync_aggregator_status } = await import("../aggregators/service.ts");
      await sync_aggregator_status(data, order, evento, motivo);
    }
  } catch (e) {
    log("notify_order_failed", { folio: order.folio, canal: order.canal, error: e instanceof Error ? e.message : String(e) });
  }
}
