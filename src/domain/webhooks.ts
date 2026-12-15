import { lookup } from "node:dns/promises";
import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { EVENTOS_WEBHOOK, type EventoWebhook } from "./constants.ts";
import { random_token, sign_webhook } from "./crypto.ts";
import { rule_error } from "./errors.ts";
import { effective_settings } from "./settings.ts";

const PRIVATE_V4 = [/^0\./, /^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./];

export function is_private_address(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h === "metadata.google.internal") return true;
  if (h === "::1" || h === "::" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80")) return h.includes(":");
  if (h.startsWith("::ffff:")) return is_private_address(h.slice(7));
  return PRIVATE_V4.some((re) => re.test(h));
}

/** Solo https hacia hosts públicos (anti-SSRF); `allow_private` es para pruebas locales. */
export function validate_webhook_url(raw: string, allow_private: boolean): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw rule_error("url_invalida", "La URL del webhook no es válida", 400);
  }
  if (url.protocol !== "https:" && !(allow_private && url.protocol === "http:")) {
    throw rule_error("url_invalida", "El webhook debe usar https", 400);
  }
  if (url.username || url.password) throw rule_error("url_invalida", "La URL no puede traer usuario ni contraseña", 400);
  if (!allow_private && is_private_address(url.hostname)) {
    throw rule_error("url_privada", "El webhook no puede apuntar a una red privada", 400);
  }
  return url;
}

export async function register_webhook(
  data: KirletDataClient,
  actor: string | null,
  input: { url: string; eventos?: string[]; branch_id?: string; api_key_id?: string | null },
): Promise<{ row: DomainRow; secret: string }> {
  const settings = await effective_settings(data, input.branch_id ?? "");
  validate_webhook_url(input.url, settings.webhooks_permitir_privados === true);
  const eventos = input.eventos?.length ? input.eventos : [...EVENTOS_WEBHOOK];
  for (const e of eventos) if (!(EVENTOS_WEBHOOK as readonly string[]).includes(e)) throw rule_error("evento_invalido", `Evento inválido: ${e}`, 400);
  const secret = `whsec_${random_token(24)}`;
  const ts = now_iso();
  const row = await data.insert("rest_webhook", {
    id: new_id("rwhk"),
    branch_id: input.branch_id ?? "",
    api_key_id: input.api_key_id ?? null,
    url: input.url,
    secret,
    eventos,
    is_active: true,
    created_by: actor,
    updated_by: actor,
    created_at: ts,
    updated_at: ts,
  });
  return { row, secret };
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ status: number }>;

const BACKOFF_MIN = [1, 5, 30, 120, 720];
export const MAX_ATTEMPTS = BACKOFF_MIN.length + 1;

let fetch_impl: FetchLike = (url, init) => fetch(url, init);
export function set_webhook_fetch(fn: FetchLike | null): void {
  fetch_impl = fn ?? ((url, init) => fetch(url, init));
}

/** Pone en cola el evento para cada webhook suscrito y lo intenta de inmediato. */
export async function emit_event(
  data: KirletDataClient,
  branch_id: string,
  evento: EventoWebhook,
  public_order: DomainRow,
  extra: Record<string, unknown> = {},
): Promise<DomainRow[]> {
  const hooks = (await data.findMany("rest_webhook", { where: { is_active: true }, limit: 500 })).filter(
    (h) => (!h.branch_id || String(h.branch_id) === branch_id) && Array.isArray(h.eventos) && (h.eventos as string[]).includes(evento),
  );
  const out: DomainRow[] = [];
  for (const hook of hooks) {
    const ts = now_iso();
    const delivery = await data.insert("rest_webhook_delivery", {
      id: new_id("rwdl"),
      webhook_id: hook.id,
      evento,
      public_order_id: public_order.id,
      payload: {
        id: new_id("evt"),
        evento,
        creado_en: ts,
        data: {
          folio: public_order.folio,
          canal: public_order.canal,
          tipo: public_order.tipo,
          revision: public_order.revision,
          estado_entrega: public_order.estado_entrega ?? null,
          total_cents: public_order.total_cents ?? 0,
          ...extra,
        },
      },
      estado: "pendiente",
      intentos: 0,
      proximo_intento: ts,
      created_at: ts,
      updated_at: ts,
    });
    out.push(await attempt_delivery(data, String(delivery.id)));
  }
  return out;
}

/** Un intento de entrega; el fallo agenda el siguiente con retroceso exponencial. */
export async function attempt_delivery(data: KirletDataClient, delivery_id: string): Promise<DomainRow> {
  const d = await data.findOne("rest_webhook_delivery", { id: delivery_id });
  if (!d) throw rule_error("entrega_no_encontrada", "La entrega no existe", 404);
  const hook = await data.findOne("rest_webhook", { id: String(d.webhook_id) });
  if (!hook || hook.is_active === false) {
    return (await data.update("rest_webhook_delivery", { id: delivery_id }, { estado: "cancelada", updated_at: now_iso() })) ?? d;
  }
  const settings = await effective_settings(data, String(hook.branch_id ?? ""));
  const intentos = Number(d.intentos ?? 0) + 1;
  const body = JSON.stringify(d.payload);
  let status = 0;
  let error: string | null = null;
  try {
    const url = validate_webhook_url(String(hook.url), settings.webhooks_permitir_privados === true);
    if (!settings.webhooks_permitir_privados) {
      const addrs = await lookup(url.hostname, { all: true });
      if (addrs.some((a) => is_private_address(a.address))) throw new Error("el host resuelve a una red privada");
    }
    const res = await fetch_impl(url.toString(), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-restaurante-event": String(d.evento),
        "x-restaurante-delivery": String(d.id),
        "x-restaurante-signature": sign_webhook(String(hook.secret), body),
      },
      body,
      signal: AbortSignal.timeout(8000),
    });
    status = res.status;
    if (status < 200 || status >= 300) error = `HTTP ${status}`;
  } catch (e) {
    error = e instanceof Error ? e.message.slice(0, 300) : "error de red";
  }
  const ts = now_iso();
  const patch: DomainRow = { intentos, http_status: status || null, updated_at: ts };
  if (!error) {
    patch.estado = "entregada";
    patch.entregado_en = ts;
    patch.ultimo_error = null;
    patch.proximo_intento = null;
  } else if (intentos >= MAX_ATTEMPTS) {
    patch.estado = "fallida";
    patch.ultimo_error = error;
    patch.proximo_intento = null;
  } else {
    patch.estado = "pendiente";
    patch.ultimo_error = error;
    patch.proximo_intento = new Date(Date.now() + BACKOFF_MIN[intentos - 1]! * 60_000).toISOString();
  }
  return (await data.update("rest_webhook_delivery", { id: delivery_id }, patch)) ?? d;
}

/** Trabajo periódico: reintenta las entregas vencidas. */
export async function retry_due_deliveries(data: KirletDataClient, now = Date.now()): Promise<number> {
  const due = (await data.findMany("rest_webhook_delivery", { where: { estado: "pendiente" }, limit: 200 })).filter(
    (d) => d.proximo_intento && Date.parse(String(d.proximo_intento)) <= now && Number(d.intentos ?? 0) > 0,
  );
  for (const d of due) await attempt_delivery(data, String(d.id));
  return due.length;
}
