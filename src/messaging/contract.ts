import { expect, test } from "bun:test";
import type { MessagingProvider } from "./provider.ts";

/**
 * Pruebas de contrato: cualquier adaptador real debe pasarlas.
 * `signed` arma una petición válida y `unsigned` una sin firma o con firma mala.
 */
export function messaging_provider_contract(
  label: string,
  make: () => {
    provider: MessagingProvider;
    incoming_payload: unknown;
    signed: () => { headers: Record<string, string>; body: string };
    forged: () => { headers: Record<string, string>; body: string };
  },
): void {
  test(`${label}: send_* devuelve un provider_id y exige destinatario`, async () => {
    const { provider } = make();
    expect((await provider.send_text("5213312345678", "Hola")).provider_id).toBeTruthy();
    expect((await provider.send_menu_link("5213312345678", "https://x.test/menu?t=1")).provider_id).toBeTruthy();
    expect((await provider.send_order_status("5213312345678", "P123", "listo")).provider_id).toBeTruthy();
    await expect(provider.send_text("", "Hola")).rejects.toThrow();
  });

  test(`${label}: parse_incoming normaliza {from,text,timestamp,provider_id} o null`, () => {
    const { provider, incoming_payload } = make();
    const m = provider.parse_incoming(incoming_payload);
    expect(m).not.toBeNull();
    expect(typeof m!.from).toBe("string");
    expect(typeof m!.text).toBe("string");
    expect(typeof m!.timestamp).toBe("string");
    expect(typeof m!.provider_id).toBe("string");
    expect(provider.parse_incoming({ basura: true })).toBeNull();
    expect(provider.parse_incoming(null)).toBeNull();
  });

  test(`${label}: verify_webhook acepta lo firmado y rechaza lo falsificado`, () => {
    const { provider, signed, forged } = make();
    expect(provider.verify_webhook(signed())).toBe(true);
    expect(provider.verify_webhook(forged())).toBe(false);
    expect(provider.verify_webhook({ headers: {}, body: "{}" })).toBe(false);
  });
}
