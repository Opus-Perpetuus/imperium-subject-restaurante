import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { random_token, safe_equal, sha256_hex } from "./crypto.ts";
import { rule_error } from "./errors.ts";

/** Llaves de la API pública: se muestran una sola vez; solo queda su hash. */

export const API_SCOPES = ["menu:read", "pedidos:create", "pedidos:read", "webhooks:write"] as const;
export type ApiScope = (typeof API_SCOPES)[number];

export async function create_api_key(
  data: KirletDataClient,
  actor: string | null,
  input: { name: string; branch_id?: string; scopes?: string[] },
): Promise<{ key: string; row: DomainRow }> {
  if (!input.name?.trim()) throw rule_error("nombre_requerido", "La llave necesita nombre", 400);
  const scopes = input.scopes?.length ? input.scopes : [...API_SCOPES];
  for (const s of scopes) if (!(API_SCOPES as readonly string[]).includes(s)) throw rule_error("scope_invalido", `Alcance inválido: ${s}`, 400);
  const prefix = random_token(6).replace(/[^A-Za-z0-9]/g, "x").slice(0, 8);
  const secret = random_token(30);
  const key = `rk_${prefix}_${secret}`;
  const ts = now_iso();
  const row = await data.insert("rest_api_key", {
    id: new_id("rkey"),
    branch_id: input.branch_id ?? "",
    name: input.name.trim(),
    key_prefix: prefix,
    key_hash: sha256_hex(key),
    scopes,
    is_active: true,
    created_by: actor,
    updated_by: actor,
    created_at: ts,
    updated_at: ts,
  });
  return { key, row };
}

export function read_api_key(req: Request): string {
  const h = req.headers.get("x-api-key") ?? "";
  if (h) return h.trim();
  const auth = req.headers.get("authorization") ?? "";
  const m = auth.match(/^Bearer\s+(.+)$/i);
  return m ? m[1]!.trim() : "";
}

export type ApiKeyAuth = { key: DomainRow; branch_id: string };

/** Autentica la llave y comprueba el alcance. Misma respuesta para llave falsa o revocada. */
export async function authenticate_api_key(data: KirletDataClient, raw: string, scope: ApiScope): Promise<ApiKeyAuth> {
  const denied = () => rule_error("llave_invalida", "Llave de API inválida", 401);
  if (!raw || raw.length > 200 || !raw.startsWith("rk_")) throw denied();
  const hash = sha256_hex(raw);
  const row = await data.findOne("rest_api_key", { key_hash: hash });
  if (!row || row.is_active === false || row.revoked_at || !safe_equal(String(row.key_hash), hash)) throw denied();
  const scopes = Array.isArray(row.scopes) ? (row.scopes as string[]) : [];
  if (!scopes.includes(scope)) throw rule_error("alcance_insuficiente", `La llave no tiene el alcance ${scope}`, 403);
  await data.update("rest_api_key", { id: String(row.id) }, { last_used_at: now_iso() });
  return { key: row, branch_id: String(row.branch_id ?? "") };
}

/** Límite por llave en ventana de un minuto (en memoria por proceso). */
const windows = new Map<string, { start: number; n: number }>();
export function rate_limit(key_id: string, per_minute: number, now = Date.now()): { ok: boolean; retry_after_s: number } {
  const w = windows.get(key_id);
  if (!w || now - w.start >= 60_000) {
    windows.set(key_id, { start: now, n: 1 });
    return { ok: true, retry_after_s: 0 };
  }
  w.n += 1;
  if (w.n > per_minute) return { ok: false, retry_after_s: Math.max(1, Math.ceil((60_000 - (now - w.start)) / 1000)) };
  return { ok: true, retry_after_s: 0 };
}
export function reset_rate_limits(): void {
  windows.clear();
}
