import { afterEach, describe, expect, test } from "bun:test";
import { make_api, MENU } from "./test-kit.ts";
import { FakeMessagingProvider, set_messaging_provider, get_messaging_provider } from "./messaging/provider.ts";
import { MetaCloudProvider, type HttpFetch } from "./messaging/meta-cloud.ts";
import { HubProvider } from "./messaging/hub.ts";
import { messaging_provider_contract } from "./messaging/contract.ts";
import { parse_order_text } from "./messaging/bot.ts";
import { hmac_hex } from "./domain/crypto.ts";

afterEach(() => set_messaging_provider(null));

async function setup(values: Record<string, unknown> = {}) {
  const api = make_api();
  const fake = new FakeMessagingProvider("wa-secret");
  set_messaging_provider(fake);
  await api.call("PUT", "/rest-settings/values", { values: { whatsapp_bot_activo: true, whatsapp_proveedor: "meta_cloud", para_llevar_activo: true, domicilio_activo: true, ...values } });
  let n = 0;
  const say = async (text: string, from = "5213312345678", id = `m${++n}`) => {
    const before = fake.sent.length;
    const body = JSON.stringify({ id, from, text, timestamp: "2026-12-15T10:00:00Z" });
    const r = await api.call("POST", "/public/whatsapp/webhook", body, { "x-fake-signature": fake.sign(body) });
    return { r, replies: fake.sent.slice(before).map((s) => s.text) };
  };
  return { api, fake, say };
}

describe("bot de WhatsApp: conversación y pedido", () => {
  test("hola → menú → carrito → confirmar → para llevar → nombre → SÍ crea el pedido público (canal whatsapp)", async () => {
    const { api, say } = await setup();
    const hi = await say("Hola");
    expect(hi.r.status).toBe(200);
    expect(hi.replies.join("\n")).toContain("Tacos al pastor — $85.00");
    const add = await say("quiero 2 tacos y 1 flan");
    expect(add.replies[0]).toContain("2 × Tacos al pastor");
    expect(add.replies[0]).toContain("*Total: $215.00*");
    expect((await say("carrito")).replies[0]).toContain("1 × Flan");
    expect((await say("confirmar")).replies[0]).toContain("Responde *1* para llevar");
    expect((await say("1")).replies[0]).toContain("¿A nombre de quién");
    const sum = await say("Yael");
    expect(sum.replies[0]).toContain("A nombre de: Yael");
    expect(sum.replies[0]).toContain("Responde *SÍ* o *NO*");
    const done = await say("sí");
    expect(done.replies[0]).toMatch(/Recibimos tu pedido \*P[A-Z0-9]{7}\*/);
    const inbox = (await api.call("GET", "/rest-public-order")).json.data;
    expect(inbox.length).toBe(1);
    expect(inbox[0]).toMatchObject({ canal: "whatsapp", tipo: "para_llevar", revision: "pendiente", total_cents: 21500, contacto_nombre: "Yael", contacto_telefono: "5213312345678" });
    // el carrito quedó vacío y «estado» consulta el último pedido
    expect((await say("carrito")).replies[0]).toContain("vacío");
    expect((await say("estado")).replies[0]).toContain("esperando confirmación");
  });

  test("avisa al cliente cuando el restaurante acepta, avanza y rechaza (por el mismo proveedor)", async () => {
    const { api, fake, say } = await setup();
    const order = async (nombre: string) => {
      for (const t of ["2 tacos", "confirmar", "1", nombre]) await say(t);
      await say("si");
      return (await api.call("GET", "/rest-public-order")).json.data.find((o: any) => o.contacto_nombre === nombre);
    };
    const a = await order("Ana");
    await api.call("POST", `/rest-public-order/${a.id}/accept`);
    await api.call("POST", `/rest-public-order/${a.id}/delivery`, { estado: "listo" });
    const kinds = fake.sent.filter((s) => s.kind === "order_status").map((s) => s.text);
    expect(kinds).toEqual([`${a.folio}:aceptado`, `${a.folio}:listo`]);
    const b = await order("Beto");
    const sentBefore = fake.sent.length;
    await api.call("POST", `/rest-public-order/${b.id}/reject`, { motivo: "Ya cerramos cocina" });
    expect(fake.sent.slice(sentBefore)[0]!.text).toContain("Ya cerramos cocina");
    expect((await say("estado")).replies[0]).toContain("no pudo aceptarse");
  });

  test("a domicilio pide dirección válida (calle y colonia) y la manda en el pedido", async () => {
    const { api, say } = await setup();
    for (const t of ["3 horchatas", "confirmar"]) await say(t);
    expect((await say("2")).replies[0]).toContain("¿A nombre de quién");
    expect((await say("Luis")).replies[0]).toContain("calle y número, colonia, referencias");
    expect((await say("Hidalgo 123")).replies[0]).toContain("al menos *calle y número* y *colonia*");
    expect((await say("Hidalgo 123, Centro, portón verde")).replies[0]).toContain("Dirección: Hidalgo 123, Centro (portón verde)");
    await say("sí");
    const o = (await api.call("GET", "/rest-public-order")).json.data[0];
    expect(o.tipo).toBe("delivery");
    expect(o.direccion).toMatchObject({ calle: "Hidalgo 123", colonia: "Centro", referencias: "portón verde" });
  });

  test("respeta los modos del negocio: sin para llevar ni domicilio no toma pedidos", async () => {
    const { api, say } = await setup({ para_llevar_activo: false, domicilio_activo: false });
    await say("2 tacos");
    expect((await say("confirmar")).replies[0]).toContain("no recibimos pedidos por WhatsApp");
    expect((await api.call("GET", "/rest-public-order")).json.data.length).toBe(0);
    const solo = await setup({ para_llevar_activo: false, domicilio_activo: true });
    await solo.say("2 tacos");
    expect((await solo.say("confirmar")).replies[0]).toContain("Solo tenemos servicio a domicilio");
  });

  test("un reintento del proveedor (mismo id de mensaje) no duplica el carrito ni el pedido", async () => {
    const { api, fake, say } = await setup();
    const first = await say("2 tacos", "5213300000000", "dup1");
    const again = await say("2 tacos", "5213300000000", "dup1");
    expect(again.r.json).toMatchObject({ procesados: 0, duplicados: 1 });
    expect(again.replies.length).toBe(0);
    expect((await say("carrito", "5213300000000")).replies[0]).toContain("2 × Tacos al pastor");
    expect(first.replies.length).toBe(1);
    void api;
    void fake;
  });

  test("quitar, vaciar, número del menú, #N xM y platillo inexistente", async () => {
    const { say } = await setup();
    // orden del menú: Bebidas (Agua) → 1, Postres (Flan) → 2, Tacos → 3
    expect((await say("#3 x2")).replies[0]).toContain("2 × Tacos al pastor");
    expect((await say("1")).replies[0]).toContain("1 × Agua de horchata");
    expect((await say("quiero pizza")).replies[0]).toContain("No encontré «pizza»");
    expect((await say("quitar tacos")).replies[0]).toContain("Quité Tacos al pastor");
    expect((await say("quita pizza")).replies[0]).toContain("No encontré");
    expect((await say("cancelar")).replies[0]).toContain("Vacié tu carrito");
    expect((await say("#99")).replies[0]).toContain("No existe el número 99");
    expect((await say("2 x")).replies[0]).toBeTruthy();
    const largo = (await say("a".repeat(5000))).replies[0]!;
    expect(largo).toContain("No encontré");
    expect(largo.length).toBeLessThan(120);
  });

  test("«ayuda» pasa a una persona y el bot calla hasta «bot»", async () => {
    const { api, say } = await setup();
    expect((await say("ayuda")).replies[0]).toContain("una persona te contestará");
    expect((await say("2 tacos")).replies.length).toBe(0);
    const ses = (await api.call("GET", "/rest-whatsapp/sesiones")).json;
    expect(ses.esperando_persona).toBe(1);
    expect((await say("bot")).replies[0]).toBeTruthy();
    expect((await say("carrito")).replies[0]).toContain("vacío");
    const msgs = (await api.call("GET", "/rest-whatsapp/mensajes?telefono=5213312345678")).json.data;
    expect(msgs.some((m: any) => m.direccion === "entrada" && m.texto === "ayuda")).toBe(true);
    expect(msgs.some((m: any) => m.direccion === "salida")).toBe(true);
  });
});

describe("webhook de WhatsApp: seguridad y apagado", () => {
  test("firma falsa → 401 y nada se procesa; bot apagado → 403; sin proveedor → 403", async () => {
    const { api, fake, say } = await setup();
    const body = JSON.stringify({ id: "x1", from: "5213312345678", text: "hola", timestamp: "2026-12-15T10:00:00Z" });
    expect((await api.call("POST", "/public/whatsapp/webhook", body, { "x-fake-signature": "00" + fake.sign(body).slice(2) })).status).toBe(401);
    expect((await api.call("POST", "/public/whatsapp/webhook", body)).status).toBe(401);
    expect(fake.sent.length).toBe(0);
    await api.call("PUT", "/rest-settings/values", { values: { whatsapp_bot_activo: false } });
    expect((await say("hola")).r.status).toBe(403);
    await api.call("PUT", "/rest-settings/values", { values: { whatsapp_bot_activo: true, whatsapp_proveedor: "ninguno" } });
    set_messaging_provider(null);
    expect((await api.call("POST", "/public/whatsapp/webhook", body)).json.error).toBe("sin_proveedor");
  });

  test("con meta_cloud sin variables de entorno responde 503 con los NOMBRES que faltan (sin valores)", async () => {
    const api = make_api();
    set_messaging_provider(null);
    await api.call("PUT", "/rest-settings/values", { values: { whatsapp_bot_activo: true, whatsapp_proveedor: "meta_cloud" } });
    const keep = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("RESTAURANTE_WA_")));
    for (const k of Object.keys(keep)) delete process.env[k];
    try {
      const r = await api.call("POST", "/public/whatsapp/webhook", "{}");
      expect(r.status).toBe(503);
      expect(r.json.faltantes).toEqual(["RESTAURANTE_WA_META_TOKEN", "RESTAURANTE_WA_META_PHONE_ID", "RESTAURANTE_WA_META_APP_SECRET", "RESTAURANTE_WA_META_VERIFY_TOKEN"]);
      const st = (await api.call("GET", "/rest-whatsapp/estado")).json.data;
      expect(st).toMatchObject({ bot_activo: true, proveedor: "meta_cloud", configurado: false });
    } finally {
      Object.assign(process.env, keep);
    }
  });

  test("Meta de punta a punta: apretón de manos GET, firma X-Hub-Signature-256 y respuesta por la Graph API", async () => {
    const env = { RESTAURANTE_WA_META_TOKEN: "tok-de-prueba", RESTAURANTE_WA_META_PHONE_ID: "1234567890", RESTAURANTE_WA_META_APP_SECRET: "app-secret-de-prueba", RESTAURANTE_WA_META_VERIFY_TOKEN: "verifica-yo" };
    const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    Object.assign(process.env, env);
    const calls: Array<{ url: string; init: any }> = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: any) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ messages: [{ id: `wamid.${calls.length}` }] }), { status: 200 });
    }) as never;
    try {
      const api = make_api();
      set_messaging_provider(null);
      await api.call("PUT", "/rest-settings/values", { values: { whatsapp_bot_activo: true, whatsapp_proveedor: "meta_cloud" } });
      const ok = await api.call("GET", "/public/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verifica-yo&hub.challenge=987");
      expect(ok.status).toBe(200);
      expect(ok.json).toBe(987);
      expect((await api.call("GET", "/public/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=987")).status).toBe(403);
      const body = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ id: "wamid.IN1", from: "5213398765432", timestamp: "1765792800", type: "text", text: { body: "menú" } }] } }] }] });
      const sig = "sha256=" + hmac_hex(env.RESTAURANTE_WA_META_APP_SECRET, body);
      expect((await api.call("POST", "/public/whatsapp/webhook", body, { "x-hub-signature-256": "sha256=" + "0".repeat(64) })).status).toBe(401);
      const r = await api.call("POST", "/public/whatsapp/webhook", body, { "x-hub-signature-256": sig });
      expect(r.status).toBe(200);
      expect(r.json).toMatchObject({ procesados: 1 });
      expect(calls.length).toBeGreaterThan(0);
      expect(calls[0]!.url).toBe("https://graph.facebook.com/v21.0/1234567890/messages");
      expect(calls[0]!.init.headers.authorization).toBe("Bearer tok-de-prueba");
      expect(JSON.parse(calls[0]!.init.body)).toMatchObject({ messaging_product: "whatsapp", to: "5213398765432", type: "text" });
    } finally {
      globalThis.fetch = realFetch;
      for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    }
  });
});

describe("adaptadores reales cumplen el contrato MessagingProvider", () => {
  const ok: HttpFetch = async () => ({ status: 200, text: async () => JSON.stringify({ messages: [{ id: "wamid.1" }], id: "hub-1" }) });
  const meta_env = { RESTAURANTE_WA_META_TOKEN: "t", RESTAURANTE_WA_META_PHONE_ID: "99", RESTAURANTE_WA_META_APP_SECRET: "sec", RESTAURANTE_WA_META_VERIFY_TOKEN: "v" };
  messaging_provider_contract("MetaCloudProvider", () => {
    const provider = MetaCloudProvider.from_env(meta_env, ok);
    const body = JSON.stringify({ x: 1 });
    return {
      provider,
      incoming_payload: { entry: [{ changes: [{ value: { messages: [{ id: "wamid.A", from: "5213312345678", timestamp: "1765792800", type: "text", text: { body: "hola" } }] } }] }] },
      signed: () => ({ headers: { "x-hub-signature-256": provider.sign(body) }, body }),
      forged: () => ({ headers: { "x-hub-signature-256": "sha256=" + "f".repeat(64) }, body }),
    };
  });
  messaging_provider_contract("HubProvider", () => {
    const provider = HubProvider.from_env({ RESTAURANTE_WA_HUB_URL: "https://hub.test/", RESTAURANTE_WA_HUB_TOKEN: "t", RESTAURANTE_WA_HUB_SECRET: "s" }, ok);
    const body = JSON.stringify({ x: 1 });
    return {
      provider,
      incoming_payload: { id: "h1", from: "5213312345678", text: "hola", timestamp: 1765792800 },
      signed: () => ({ headers: { "x-hub-signature": provider.sign(body) }, body }),
      forged: () => ({ headers: { "x-hub-signature": "0".repeat(64) }, body }),
    };
  });

  test("un error HTTP del proveedor se vuelve excepción (sin filtrar el token)", async () => {
    const bad: HttpFetch = async () => ({ status: 401, text: async () => "denegado" });
    const p = MetaCloudProvider.from_env({ ...meta_env, RESTAURANTE_WA_META_TOKEN: "token-secreto" }, bad);
    const err = await p.send_text("5213312345678", "hola").catch((e) => e as Error);
    expect(err.message).toContain("401");
    expect(err.message).not.toContain("token-secreto");
    expect(get_messaging_provider("ninguno")).toBeNull();
  });
});

describe("interpretación de pedidos en texto", () => {
  const menu = [
    { id: "a", name: "Tacos al pastor", description: "", price_cents: 8500, category: "Tacos", image: null, disponible: true },
    { id: "b", name: "Tacos de suadero", description: "", price_cents: 9000, category: "Tacos", image: null, disponible: true },
    { id: "c", name: "Agua de jamaica", description: "", price_cents: 3000, category: "Bebidas", image: null, disponible: true },
  ];
  test("plural, cantidades, varios platillos y ambigüedad", () => {
    expect(parse_order_text("2 aguas de jamaica", menu).adds).toEqual([{ item: menu[2], cantidad: 2 }]);
    expect(parse_order_text("quiero 1 taco al pastor y 3 jamaica", menu).adds.map((a) => [a.item.id, a.cantidad])).toEqual([["a", 1], ["c", 3]]);
    const amb = parse_order_text("2 tacos", menu);
    expect(amb.adds.length).toBe(0);
    expect(amb.notes[0]).toContain("puede ser");
    expect(parse_order_text("100 tacos al pastor", menu).notes[0]).toContain("de 1 a 99");
    expect(MENU.length).toBe(3);
  });
});
