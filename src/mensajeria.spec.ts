import { describe, expect, test } from "bun:test";
import { messaging_provider_contract } from "./messaging/contract.ts";
import { FakeMessagingProvider, ProviderNotConfiguredError, get_messaging_provider, set_messaging_provider } from "./messaging/provider.ts";
import { defaults } from "./domain/settings.ts";

describe("MessagingProvider (contrato de WhatsApp intercambiable)", () => {
  messaging_provider_contract("FakeMessagingProvider", () => {
    const provider = new FakeMessagingProvider("s3cr3t");
    const body = JSON.stringify({ hola: 1 });
    return {
      provider,
      incoming_payload: { id: "m1", from: "5213312345678", text: "quiero tacos", timestamp: "2026-12-14T23:00:00Z" },
      signed: () => ({ headers: { "x-fake-signature": provider.sign(body) }, body }),
      forged: () => ({ headers: { "x-fake-signature": "00" + provider.sign(body).slice(2) }, body }),
    };
  });

  test("el ajuste whatsapp_proveedor elige el adaptador; los reales piden sus variables de entorno", () => {
    set_messaging_provider(null);
    expect(defaults().whatsapp_proveedor).toBe("ninguno");
    expect(get_messaging_provider("ninguno")).toBeNull();
    expect(() => get_messaging_provider("meta_cloud", {})).toThrow(ProviderNotConfiguredError);
    expect(() => get_messaging_provider("hub_propio", {})).toThrow(ProviderNotConfiguredError);
    try {
      get_messaging_provider("meta_cloud", {});
    } catch (e) {
      expect((e as ProviderNotConfiguredError).faltantes).toContain("RESTAURANTE_WA_META_TOKEN");
    }
    expect(() => get_messaging_provider("otro")).toThrow();
    const fake = new FakeMessagingProvider();
    set_messaging_provider(fake);
    expect(get_messaging_provider("meta_cloud")).toBe(fake);
    set_messaging_provider(null);
  });
});
