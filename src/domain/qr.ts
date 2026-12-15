import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { hmac_hex, install_secret, random_token, safe_equal, sha256_hex } from "./crypto.ts";
import { rule_error } from "./errors.ts";

/** Token firmado de QR (plan §15): mesa + sucursal, revocable, sin datos secretos adentro. */

export type QrKind = "mesa" | "autoservicio" | "para_llevar" | "delivery";
export type QrPayload = { b: string; t: string; k: QrKind; n: string };

export async function issue_qr_token(
  data: KirletDataClient,
  actor: string | null,
  input: { branch_id?: string; table_id?: string | null; kind?: QrKind; label?: string },
): Promise<{ token: string; row: DomainRow }> {
  const kind: QrKind = input.kind ?? (input.table_id ? "mesa" : "autoservicio");
  if (kind === "mesa") {
    if (!input.table_id) throw rule_error("mesa_requerida", "El QR de mesa necesita mesa", 400);
    const t = await data.findOne("rest_table", { id: input.table_id });
    if (!t) throw rule_error("mesa_no_encontrada", "La mesa no existe", 404);
  }
  const payload: QrPayload = { b: input.branch_id ?? "", t: input.table_id ?? "", k: kind, n: random_token(9) };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const secret = await install_secret(data, "qr");
  const token = `rq1.${body}.${hmac_hex(secret, body).slice(0, 40)}`;
  const ts = now_iso();
  const row = await data.insert("rest_qr_token", {
    id: new_id("rqrt"),
    branch_id: payload.b,
    table_id: payload.t || null,
    tipo: kind,
    token_hash: sha256_hex(token),
    label: input.label ?? null,
    is_active: true,
    created_by: actor,
    updated_by: actor,
    created_at: ts,
    updated_at: ts,
  });
  return { token, row };
}

/** Verifica firma y que el token siga activo; devuelve la mesa y sucursal que ampara. */
export async function verify_qr_token(data: KirletDataClient, token: string): Promise<QrPayload & { row: DomainRow }> {
  const bad = () => rule_error("qr_invalido", "El código QR no es válido o ya no está vigente", 403);
  if (typeof token !== "string" || token.length > 400) throw bad();
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "rq1") throw bad();
  const secret = await install_secret(data, "qr");
  if (!safe_equal(parts[2]!, hmac_hex(secret, parts[1]!).slice(0, 40))) throw bad();
  let payload: QrPayload;
  try {
    payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as QrPayload;
  } catch {
    throw bad();
  }
  const row = await data.findOne("rest_qr_token", { token_hash: sha256_hex(token) });
  if (!row || row.is_active === false) throw bad();
  return { ...payload, row };
}
