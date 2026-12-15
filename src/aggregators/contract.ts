import { ProviderNotConfiguredError } from "../messaging/provider.ts";

/**
 * Contrato de un conector de agregador (Rappi, Uber Eats, DiDi Food).
 * Cada adaptador sabe (1) verificar la firma del webhook, (2) convertir el pedido del agregador en un
 * pedido neutro y (3) avisarle al agregador cuando el restaurante acepta, rechaza o termina.
 * Las credenciales NUNCA están en el código ni en la base: se leen de variables de entorno
 * (`RESTAURANTE_<PROVEEDOR>_<NOMBRE>`, o el prefijo propio de cada cuenta).
 */

export const AGREGADORES = ["rappi", "uber_eats", "didi"] as const;
export type AggregatorName = (typeof AGREGADORES)[number];

export type AggFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; text(): Promise<string> }>;

export type NormalizedItem = { external_id: string; nombre: string; cantidad: number; notas?: string; precio_cents?: number };
export type NormalizedOrder = {
  external_id: string;
  store_id?: string;
  cliente: { nombre: string; telefono?: string };
  items: NormalizedItem[];
  total_cents?: number;
  notas?: string;
};

export type Creds = Record<string, string>;
export type AggEvent = "aceptado" | "rechazado" | "listo" | "entregado";
export type PushResult = "enviado" | "omitido";

export interface AggregatorAdapter {
  readonly name: AggregatorName;
  readonly label: string;
  /** Sufijos de variable de entorno: los obligatorios para recibir pedidos y los opcionales para avisar estados. */
  readonly env: { required: readonly string[]; optional: readonly string[] };
  verify_webhook(req: { headers: Record<string, string | undefined>; body: string }, creds: Creds): boolean;
  /** `null` si el evento no es un pedido nuevo (cancelaciones, pings, avisos anticipados…). */
  parse_order(payload: unknown, ctx: { creds: Creds; fetch: AggFetch }): Promise<NormalizedOrder | null>;
  push_status(evento: AggEvent, ref: { external_id: string; store_id?: string; motivo?: string; prep_minutes?: number }, ctx: { creds: Creds; fetch: AggFetch }): Promise<PushResult>;
}

export function env_prefix(name: AggregatorName, opciones?: { env_prefix?: string } | null): string {
  const custom = opciones?.env_prefix;
  if (custom !== undefined && custom !== null) {
    if (!/^[A-Z][A-Z0-9_]{2,40}$/.test(custom)) throw new Error("env_prefix inválido: solo mayúsculas, números y guion bajo");
    return custom;
  }
  return `RESTAURANTE_${name.toUpperCase()}`;
}

/** Lee las credenciales del entorno; faltando alguna obligatoria lanza el error con los NOMBRES (nunca valores). */
export function load_creds(adapter: AggregatorAdapter, prefix: string, env: Record<string, string | undefined> = process.env): Creds {
  const missing = adapter.env.required.filter((n) => !env[`${prefix}_${n}`]?.trim());
  if (missing.length) throw new ProviderNotConfiguredError(adapter.name, missing.map((n) => `${prefix}_${n}`));
  const out: Creds = {};
  for (const n of [...adapter.env.required, ...adapter.env.optional]) {
    const v = env[`${prefix}_${n}`]?.trim();
    if (v) out[n] = v;
  }
  return out;
}

export const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v.replace(/[^\d.-]/g, "")) : Number(v);
  return Number.isFinite(n) ? n : null;
};
export const cents = (v: unknown): number | undefined => {
  const n = num(v);
  return n === null ? undefined : Math.round(n * 100);
};
export const str = (v: unknown): string => (v === undefined || v === null ? "" : String(v));

export async function token_request(fetcher: AggFetch, url: string, body: Record<string, string>, as_form: boolean): Promise<string> {
  const res = await fetcher(url, {
    method: "POST",
    headers: { "content-type": as_form ? "application/x-www-form-urlencoded" : "application/json" },
    body: as_form ? new URLSearchParams(body).toString() : JSON.stringify(body),
  });
  const text = await res.text();
  if (res.status < 200 || res.status >= 300) throw new Error(`El servicio de autenticación respondió ${res.status}`);
  const token = (JSON.parse(text) as { access_token?: string }).access_token;
  if (!token) throw new Error("La autenticación no devolvió access_token");
  return token;
}
