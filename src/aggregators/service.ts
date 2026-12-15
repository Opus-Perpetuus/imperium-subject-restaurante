import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { rule_error } from "../domain/errors.ts";
import { normalize_header } from "../domain/importar.ts";
import { load_menu } from "../domain/menu.ts";
import { accept_public_order, create_public_order } from "../domain/public-orders.ts";
import { effective_settings } from "../domain/settings.ts";
import { ProviderNotConfiguredError } from "../messaging/provider.ts";
import { didi } from "./didi.ts";
import { AGREGADORES, env_prefix, load_creds, type AggEvent, type AggFetch, type AggregatorAdapter, type AggregatorName, type NormalizedOrder } from "./contract.ts";
import { rappi } from "./rappi.ts";
import { uber_eats } from "./uber-eats.ts";

export const ADAPTERS: Record<AggregatorName, AggregatorAdapter> = { rappi, uber_eats, didi };

let fetch_override: AggFetch | null = null;
let env_override: Record<string, string | undefined> | null = null;
/** Pruebas: HTTP y entorno falsos. */
export function set_aggregator_fetch(fn: AggFetch | null): void {
  fetch_override = fn;
}
export function set_aggregator_env(env: Record<string, string | undefined> | null): void {
  env_override = env;
}
const http: AggFetch = (u, i) => (fetch_override ?? ((url, init) => fetch(url, init)))(u, i);
const env = () => env_override ?? process.env;

export type WebhookOutcome = { status: number; body: Record<string, unknown> };
const SISTEMA = "sistema";

function adapter_of(proveedor: string): AggregatorAdapter {
  const a = (ADAPTERS as Record<string, AggregatorAdapter>)[proveedor];
  if (!a) throw rule_error("proveedor_desconocido", `Agregador desconocido: ${proveedor}`, 404);
  return a;
}

export function account_options(a: DomainRow): { autoaceptar: boolean; prep_minutes: number; env_prefix?: string } {
  const o = (a.opciones ?? {}) as { autoaceptar?: boolean; prep_minutes?: number; env_prefix?: string };
  return { autoaceptar: o.autoaceptar !== false, prep_minutes: Number(o.prep_minutes) > 0 ? Number(o.prep_minutes) : 20, env_prefix: o.env_prefix };
}

function creds_for(adapter: AggregatorAdapter, account: DomainRow) {
  return load_creds(adapter, env_prefix(adapter.name, account_options(account)), env());
}

async function pick_account(data: KirletDataClient, proveedor: string, cuenta: string | null): Promise<DomainRow> {
  const rows = (await data.findMany("rest_aggregator_account", { where: { proveedor }, limit: 100 })).filter((r) => r.is_active === true);
  const found = cuenta ? rows.find((r) => r.id === cuenta || r.nombre === cuenta) : rows.length === 1 ? rows[0] : undefined;
  if (!found) {
    throw cuenta
      ? rule_error("cuenta_inactiva", "La cuenta no existe o no está activa", 403)
      : rule_error("cuenta_requerida", rows.length ? "Hay varias cuentas activas: usa ?cuenta=<id> en la URL del webhook" : "No hay una cuenta activa de este agregador", rows.length ? 400 : 403);
  }
  return found;
}

/** Webhook de un agregador: firma → pedido neutro → pedido de Restaurante (canal del agregador). */
export async function handle_aggregator_webhook(
  data: KirletDataClient,
  proveedor: string,
  req: { headers: Record<string, string | undefined>; body: string; cuenta: string | null },
): Promise<WebhookOutcome> {
  const adapter = adapter_of(proveedor);
  const account = await pick_account(data, proveedor, req.cuenta);
  const settings = await effective_settings(data, String(account.branch_id ?? ""));
  if (settings.agregadores_activos !== true) return { status: 403, body: { error: "agregadores_apagados", message: "Los pedidos de agregadores no están activados" } };
  let creds;
  try {
    creds = creds_for(adapter, account);
  } catch (e) {
    if (e instanceof ProviderNotConfiguredError) return { status: 503, body: { error: "cuenta_sin_credenciales", message: e.message, faltantes: e.faltantes } };
    throw e;
  }
  if (!adapter.verify_webhook({ headers: req.headers, body: req.body }, creds)) return { status: 401, body: { error: "firma_invalida", message: "Firma inválida" } };
  let payload: unknown;
  try {
    payload = JSON.parse(req.body);
  } catch {
    return { status: 400, body: { error: "cuerpo_invalido", message: "El cuerpo no es JSON" } };
  }
  let norm: NormalizedOrder | null;
  try {
    norm = await adapter.parse_order(payload, { creds, fetch: http });
  } catch (e) {
    // 502: el agregador reintenta (p. ej. Uber Eats reenvía hasta recibir 200).
    return { status: 502, body: { error: "no_pude_leer_el_pedido", message: e instanceof Error ? e.message : String(e) } };
  }
  if (!norm) return { status: 200, body: { ok: true, ignorado: true } };
  const prev = await data.findOne("rest_aggregator_order", { proveedor, external_id: norm.external_id });
  if (prev && prev.estado !== "error_mapeo") return { status: 200, body: { ok: true, duplicado: true, folio: prev.folio ?? null } };
  const ts = now_iso();
  const row =
    prev ??
    (await data.insert("rest_aggregator_order", { id: new_id("rago"), account_id: account.id, proveedor, external_id: norm.external_id, estado: "recibido", payload: norm, total_externo_cents: norm.total_cents ?? null, intentos_estado: 0, created_at: ts, updated_at: ts }));
  return materialize(data, account, row, norm);
}

async function resolve_products(data: KirletDataClient, account: DomainRow, norm: NormalizedOrder) {
  const menu = await load_menu(String(account.branch_id ?? ""));
  const maps = await data.findMany("rest_aggregator_item_map", { where: { account_id: String(account.id) }, limit: 5000 });
  const by_name = new Map(menu.map((m) => [normalize_header(m.name), m.id]));
  const ids = new Set(menu.map((m) => m.id));
  const ok: Array<{ producto_id: string; cantidad: number; notas?: string }> = [];
  const sin_mapa: Array<{ external_id: string; nombre: string }> = [];
  for (const it of norm.items) {
    const mapped = maps.find((m) => m.external_id === it.external_id)?.product_id as string | undefined;
    const pid = mapped && ids.has(mapped) ? mapped : ids.has(it.external_id) ? it.external_id : by_name.get(normalize_header(it.nombre));
    if (!pid) sin_mapa.push({ external_id: it.external_id, nombre: it.nombre });
    else ok.push({ producto_id: pid, cantidad: Math.max(1, Math.min(99, Math.round(it.cantidad))), notas: it.notas?.slice(0, 300) });
  }
  return { ok, sin_mapa };
}

async function materialize(data: KirletDataClient, account: DomainRow, row: DomainRow, norm: NormalizedOrder): Promise<WebhookOutcome> {
  const label = adapter_of(String(account.proveedor)).label;
  const { ok, sin_mapa } = await resolve_products(data, account, norm);
  if (sin_mapa.length) {
    await data.update("rest_aggregator_order", { id: String(row.id) }, { estado: "error_mapeo", error: `Platillos sin equivalente: ${sin_mapa.map((s) => `${s.nombre} (${s.external_id})`).join(", ")}`, updated_at: now_iso() });
    return { status: 200, body: { ok: true, estado: "error_mapeo", sin_mapa, aviso: "Relaciona esos platillos en el mapa de la cuenta y reprocesa el pedido" } };
  }
  const phone = norm.cliente.telefono && /^[+\d][\d\s()-]{6,18}$/.test(norm.cliente.telefono.trim()) && norm.cliente.telefono.trim().length <= 20 ? norm.cliente.telefono.trim() : "";
  const out = await create_public_order(data, {
    api_key_id: null,
    api_branch: String(account.branch_id ?? ""),
    internal: true,
    idempotency_key: `agg:${account.proveedor}:${norm.external_id}`.slice(0, 128),
    body: {
      tipo: "para_llevar",
      canal: String(account.proveedor),
      items: ok,
      cliente: { nombre: norm.cliente.nombre.slice(0, 120), telefono: phone },
      notas: `${label} #${norm.external_id}${norm.notas ? ` · ${norm.notas}` : ""}`.slice(0, 500),
    },
  });
  const folio = String(out.body.folio);
  const order = await data.findOne("rest_public_order", { folio });
  await data.update("rest_aggregator_order", { id: String(row.id) }, { public_order_id: order?.id ?? null, folio, estado: "pedido_creado", error: null, total_externo_cents: norm.total_cents ?? null, updated_at: now_iso() });
  let accepted = false;
  if (order && account_options(account).autoaceptar && order.revision === "pendiente") {
    await accept_public_order(data, SISTEMA, String(order.id));
    accepted = true;
  }
  return { status: 201, body: { ok: true, folio, aceptado: accepted, total_cents: out.body.total_cents } };
}

/** Reintenta un pedido que quedó en «error_mapeo» (después de relacionar los platillos). */
export async function reprocess_order(data: KirletDataClient, id: string): Promise<WebhookOutcome> {
  const row = await data.findOne("rest_aggregator_order", { id });
  if (!row) throw rule_error("pedido_no_encontrado", "El pedido del agregador no existe", 404);
  if (row.estado !== "error_mapeo") throw rule_error("sin_error_mapeo", "Solo se reprocesan pedidos con error de mapeo", 409);
  const account = await data.findOne("rest_aggregator_account", { id: String(row.account_id) });
  if (!account) throw rule_error("cuenta_no_encontrada", "La cuenta ya no existe", 404);
  return materialize(data, account, row, row.payload as NormalizedOrder);
}

const EVENTO: Record<string, AggEvent | null> = { aceptado: "aceptado", rechazado: "rechazado" };

/** Avisa al agregador cuando el restaurante acepta, rechaza o deja listo/entregado el pedido. Nunca lanza. */
export async function sync_aggregator_status(data: KirletDataClient, order: DomainRow, evento: "aceptado" | "rechazado" | "estado", motivo?: string): Promise<void> {
  const row = await data.findOne("rest_aggregator_order", { public_order_id: String(order.id) });
  if (!row) return;
  const account = await data.findOne("rest_aggregator_account", { id: String(row.account_id) });
  if (!account || account.sincronizar_estado === false) return;
  const ev: AggEvent | null = evento === "estado" ? (order.estado_entrega === "listo" ? "listo" : order.estado_entrega === "entregado" ? "entregado" : null) : EVENTO[evento]!;
  if (!ev) return;
  await push(data, account, row, ev, motivo ?? (order.motivo_rechazo as string | undefined));
}

async function push(data: KirletDataClient, account: DomainRow, row: DomainRow, ev: AggEvent, motivo?: string): Promise<string> {
  const adapter = adapter_of(String(account.proveedor));
  let result: string;
  let error: string | null = null;
  try {
    const creds = creds_for(adapter, account);
    result = await adapter.push_status(ev, { external_id: String(row.external_id), motivo, prep_minutes: account_options(account).prep_minutes }, { creds, fetch: http });
  } catch (e) {
    if (e instanceof ProviderNotConfiguredError) result = "sin_credenciales";
    else {
      result = "error";
      error = e instanceof Error ? e.message : String(e);
    }
  }
  await data.update("rest_aggregator_order", { id: String(row.id) }, { estado_enviado: `${ev}:${result}`, error: error ?? row.error ?? null, intentos_estado: Number(row.intentos_estado ?? 0) + (result === "error" ? 1 : 0), updated_at: now_iso() });
  return result;
}

/** Reenvía el último estado que falló. */
export async function resend_status(data: KirletDataClient, id: string): Promise<{ resultado: string }> {
  const row = await data.findOne("rest_aggregator_order", { id });
  if (!row) throw rule_error("pedido_no_encontrado", "El pedido del agregador no existe", 404);
  const last = String(row.estado_enviado ?? "");
  const ev = last.split(":")[0] as AggEvent;
  if (!["aceptado", "rechazado", "listo", "entregado"].includes(ev)) throw rule_error("sin_estado_pendiente", "Este pedido no tiene un aviso de estado que reenviar", 409);
  const account = await data.findOne("rest_aggregator_account", { id: String(row.account_id) });
  if (!account) throw rule_error("cuenta_no_encontrada", "La cuenta ya no existe", 404);
  return { resultado: await push(data, account, row, ev) };
}

/** Qué falta configurar: nombres de variables de entorno (nunca sus valores). */
export function integration_status(accounts: DomainRow[]) {
  return AGREGADORES.map((name) => {
    const a = ADAPTERS[name];
    return {
      proveedor: name,
      nombre: a.label,
      variables_obligatorias: a.env.required,
      variables_opcionales: a.env.optional,
      cuentas: accounts
        .filter((x) => x.proveedor === name)
        .map((x) => {
          const prefix = env_prefix(name, account_options(x));
          const falta = a.env.required.filter((n) => !env()[`${prefix}_${n}`]?.trim()).map((n) => `${prefix}_${n}`);
          const avisos = ["CLIENT_ID", "CLIENT_SECRET", "APP_ID", "API_BASE"].filter((n) => a.env.optional.includes(n)).every((n) => env()[`${prefix}_${n}`]?.trim());
          return { id: x.id, nombre: x.nombre, activa: x.is_active === true, credenciales_completas: falta.length === 0, faltan: falta, avisa_estados: falta.length === 0 && avisos };
        }),
    };
  });
}
