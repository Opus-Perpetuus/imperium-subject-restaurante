import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";

export function sha256_hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function hmac_hex(secret: string, input: string): string {
  return createHmac("sha256", secret).update(input).digest("hex");
}

export function safe_equal(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function random_token(bytes = 24): string {
  return randomBytes(bytes).toString("base64url");
}

/** Secreto propio de la instalación (se crea al primer uso y vive en `rest_settings`). */
export async function install_secret(data: KirletDataClient, name: string): Promise<string> {
  const key = `_secret_${name}`;
  const row = await data.findOne("rest_settings", { branch_id: "", key });
  if (row && typeof row.value === "string" && row.value) return row.value;
  const ts = now_iso();
  const value = random_token(32);
  await data.insert("rest_settings", { id: new_id("rset"), branch_id: "", key, value, created_at: ts, updated_at: ts });
  return value;
}

/** Firma de webhook (estilo Stripe): `t=<epoch>,v1=<hmac(secret, t.body)>`. */
export function sign_webhook(secret: string, body: string, timestamp = Math.floor(Date.now() / 1000)): string {
  return `t=${timestamp},v1=${hmac_hex(secret, `${timestamp}.${body}`)}`;
}

export function verify_webhook_signature(secret: string, body: string, header: string, tolerance_s = 300, now_s = Math.floor(Date.now() / 1000)): boolean {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=") as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || Math.abs(now_s - t) > tolerance_s || !parts.v1) return false;
  return safe_equal(parts.v1, hmac_hex(secret, `${t}.${body}`));
}
