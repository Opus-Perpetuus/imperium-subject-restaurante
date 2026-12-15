import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { make_api } from "./test-kit.ts";
import { hmac_hex } from "./domain/crypto.ts";
import { set_aggregator_env, set_aggregator_fetch } from "./aggregators/service.ts";
import { load_creds } from "./aggregators/contract.ts";
import { rappi } from "./aggregators/rappi.ts";

afterEach(() => {
  set_aggregator_env(null);
  set_aggregator_fetch(null);
});

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };

/** HTTP falso: registra llamadas y responde según la ruta. */
function fake_http(routes: Record<string, (c: Call) => { status?: number; body?: unknown }> = {}) {
  const calls: Call[] = [];
  set_aggregator_fetch(async (url, init) => {
    const c = { url, method: init.method, headers: init.headers, body: init.body };
    calls.push(c);
    const key = Object.keys(routes).find((k) => `${c.method} ${c.url}`.includes(k));
    const out = key ? routes[key]!(c) : { status: 200, body: {} };
    return { status: out.status ?? 200, text: async () => JSON.stringify(out.body ?? {}) };
  });
  return calls;
}

const RAPPI_ENV = { RESTAURANTE_RAPPI_WEBHOOK_SECRET: "rappi-secreto-de-prueba", RESTAURANTE_RAPPI_CLIENT_ID: "cid", RESTAURANTE_RAPPI_CLIENT_SECRET: "csec", RESTAURANTE_RAPPI_API_BASE: "https://rappi.test", RESTAURANTE_RAPPI_AUTH_URL: "https://auth.rappi.test/token" };
const UBER_ENV = { RESTAURANTE_UBER_EATS_CLIENT_ID: "uid", RESTAURANTE_UBER_EATS_CLIENT_SECRET: "uber-secreto", RESTAURANTE_UBER_EATS_API_BASE: "https://uber.test", RESTAURANTE_UBER_EATS_AUTH_URL: "https://auth.uber.test/token" };
const DIDI_ENV = { RESTAURANTE_DIDI_APP_SECRET: "didi-secreto" };

async function setup(proveedor: "rappi" | "uber_eats" | "didi", env: Record<string, string>, opts: Record<string, unknown> = {}) {
  const api = make_api();
  await api.call("PUT", "/rest-settings/values", { values: { agregadores_activos: true } });
  set_aggregator_env(env);
  const acc = (await api.call("PUT", "/rest-agregador/cuentas", { proveedor, nombre: "Principal", is_active: true, ...opts })).json.data;
  const url = `/public/agregadores/${proveedor}/webhook?cuenta=${acc.id}`;
  return { api, acc, url };
}

const rappi_order = (id = "R-100", items: any[] = [{ id: "1", sku: "p_taco", name: "Tacos al pastor", quantity: 2, price: 85 }]) =>
  JSON.stringify({ order_detail: { order_id: id, items, totals: { total_order: 170 } }, customer: { first_name: "Ana", last_name: "López", phone_number: "5512345678" }, store: { external_id: "ST1" } });
const rappi_headers = (body: string, secret = RAPPI_ENV.RESTAURANTE_RAPPI_WEBHOOK_SECRET, t = String(Math.floor(Date.now() / 1000))) => ({ "rappi-signature": `t=${t},sign=${hmac_hex(secret, `${t}.${body}`)}` });

describe("agregadores: Rappi", () => {
  test("webhook firmado crea el pedido (canal rappi, para llevar), lo acepta y avisa a Rappi con la API", async () => {
    const calls = fake_http({ "auth.rappi.test": () => ({ body: { access_token: "TOK" } }) });
    const { api, url } = await setup("rappi", RAPPI_ENV, { opciones: { prep_minutes: 25 } });
    const body = rappi_order();
    const r = await api.call("POST", url, body, rappi_headers(body));
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ ok: true, aceptado: true, total_cents: 17000 });
    const order = (await api.call("GET", "/rest-public-order")).json.data[0];
    expect(order).toMatchObject({ canal: "rappi", tipo: "para_llevar", revision: "aceptado", contacto_nombre: "Ana López", total_cents: 17000 });
    const take = calls.find((c) => c.method === "PUT")!;
    expect(take.url).toBe("https://rappi.test/api/v2/restaurants-integrations-public-api/orders/R-100/take/25");
    expect(take.headers["x-authorization"]).toBe("Bearer TOK");
    // listo → ready-for-pickup
    await api.call("POST", `/rest-public-order/${order.id}/delivery`, { estado: "en_preparacion" });
    await api.call("POST", `/rest-public-order/${order.id}/delivery`, { estado: "listo" });
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/orders/R-100/ready-for-pickup"))).toBe(true);
    const ped = (await api.call("GET", "/rest-agregador/pedidos")).json.data[0];
    expect(ped).toMatchObject({ proveedor: "rappi", external_id: "R-100", estado: "pedido_creado", estado_enviado: "listo:enviado", total_externo_cents: 17000 });
  });

  test("firma falsa o vieja → 401 sin crear nada; el mismo pedido dos veces → duplicado", async () => {
    fake_http({ "auth.rappi.test": () => ({ body: { access_token: "T" } }) });
    const { api, url } = await setup("rappi", RAPPI_ENV);
    const body = rappi_order();
    expect((await api.call("POST", url, body, rappi_headers(body, "otro-secreto"))).status).toBe(401);
    expect((await api.call("POST", url, body)).status).toBe(401);
    const viejo = String(Math.floor(Date.now() / 1000) - 3600);
    expect((await api.call("POST", url, body, rappi_headers(body, RAPPI_ENV.RESTAURANTE_RAPPI_WEBHOOK_SECRET, viejo))).status).toBe(401);
    expect((await api.call("GET", "/rest-public-order")).json.data.length).toBe(0);
    expect((await api.call("POST", url, body, rappi_headers(body))).status).toBe(201);
    const again = await api.call("POST", url, body, rappi_headers(body));
    expect(again.json).toMatchObject({ duplicado: true });
    expect((await api.call("GET", "/rest-public-order")).json.data.length).toBe(1);
  });

  test("platillo sin equivalente → error_mapeo; se relaciona en el mapa y se reprocesa", async () => {
    fake_http({ "auth.rappi.test": () => ({ body: { access_token: "T" } }) });
    const { api, acc, url } = await setup("rappi", RAPPI_ENV);
    const body = rappi_order("R-200", [{ id: "9", sku: "SKU-RARO", name: "Combo especial", quantity: 1, price: 85 }]);
    const r = await api.call("POST", url, body, rappi_headers(body));
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ estado: "error_mapeo", sin_mapa: [{ external_id: "SKU-RARO", nombre: "Combo especial" }] });
    const ped = (await api.call("GET", "/rest-agregador/pedidos?estado=error_mapeo")).json.data[0];
    expect((await api.call("POST", `/rest-agregador/pedidos/${ped.id}/reprocesar`)).json.data.estado).toBe("error_mapeo");
    await api.call("PUT", `/rest-agregador/cuentas/${acc.id}/mapa`, { items: [{ external_id: "SKU-RARO", product_id: "p_flan", external_name: "Combo especial" }] });
    const re = await api.call("POST", `/rest-agregador/pedidos/${ped.id}/reprocesar`);
    expect(re.json.data).toMatchObject({ ok: true, aceptado: true });
    expect((await api.call("GET", "/rest-public-order")).json.data[0]).toMatchObject({ total_cents: 4500, canal: "rappi" });
    expect((await api.call("POST", `/rest-agregador/pedidos/${ped.id}/reprocesar`)).json.error).toBe("sin_error_mapeo");
  });

  test("eventos que no son pedido nuevo (aviso anticipado, cancelación) se ignoran con 200", async () => {
    const { api, url } = await setup("rappi", RAPPI_ENV);
    const prog = JSON.stringify({ action: "NEW_ORDER_SCHEDULED", order_detail: { order_id: "R-9", items: [{ sku: "p_taco", name: "x", quantity: 1 }] } });
    expect((await api.call("POST", url, prog, rappi_headers(prog))).json).toMatchObject({ ignorado: true });
    const cancel = JSON.stringify({ event: "ORDER_EVENT_CANCEL", order_id: "R-1" });
    expect((await api.call("POST", url, cancel, rappi_headers(cancel))).json).toMatchObject({ ignorado: true });
    expect((await api.call("GET", "/rest-public-order")).json.data.length).toBe(0);
  });

  test("rechazar el pedido avisa a Rappi; si Rappi falla queda el error y se reenvía", async () => {
    let down = false;
    const calls = fake_http({ "auth.rappi.test": () => ({ body: { access_token: "T" } }), "/reject": () => (down ? { status: 500 } : { status: 200 }) });
    const { api, url } = await setup("rappi", RAPPI_ENV, { opciones: { autoaceptar: false } });
    const body = rappi_order("R-300");
    expect((await api.call("POST", url, body, rappi_headers(body))).json).toMatchObject({ aceptado: false });
    const order = (await api.call("GET", "/rest-public-order")).json.data[0];
    expect(order.revision).toBe("pendiente");
    down = true;
    await api.call("POST", `/rest-public-order/${order.id}/reject`, { motivo: "Sin gas" });
    const ped = (await api.call("GET", "/rest-agregador/pedidos")).json.data[0];
    expect(ped).toMatchObject({ estado_enviado: "rechazado:error", intentos_estado: 1 });
    expect(JSON.parse(calls.find((c) => c.url.endsWith("/reject"))!.body!)).toEqual({ reason: "Sin gas" });
    down = false;
    expect((await api.call("POST", `/rest-agregador/pedidos/${ped.id}/reenviar-estado`)).json.data.resultado).toBe("enviado");
    expect((await api.call("GET", "/rest-agregador/pedidos")).json.data[0].estado_enviado).toBe("rechazado:enviado");
  });

  test("sin claves de API (solo el secreto del webhook) recibe pedidos y no avisa estados, sin romper nada", async () => {
    const calls = fake_http();
    const { api, url } = await setup("rappi", { RESTAURANTE_RAPPI_WEBHOOK_SECRET: RAPPI_ENV.RESTAURANTE_RAPPI_WEBHOOK_SECRET });
    const body = rappi_order("R-400");
    expect((await api.call("POST", url, body, rappi_headers(body))).status).toBe(201);
    expect(calls.length).toBe(0);
    expect((await api.call("GET", "/rest-agregador/pedidos")).json.data[0].estado_enviado).toBe("aceptado:omitido");
  });
});

describe("agregadores: Uber Eats", () => {
  const webhook = (id = "uuid-1", href?: string) => JSON.stringify({ event_type: "orders.notification", event_id: "e1", event_time: 1, resource_href: href ?? `https://api.uber.com/v1/eats/orders/${id}`, meta: { resource_id: id, status: "pos" } });
  const sign = (body: string, secret = "uber-secreto") => ({ "x-uber-signature": hmac_hex(secret, body) });
  const detail = { order: { id: "uuid-1", store: { id: "S1" }, eater: { first_name: "Luis", phone: "+52 33 1234 5678" }, carts: [{ items: [{ id: "u1", external_data: "p_taco", title: "Tacos", quantity: 3, special_instructions: "sin cebolla" }] }] } };

  test("webhook → pide el detalle con OAuth → crea el pedido → acepta (accept_pos_order) y niega al rechazar", async () => {
    const calls = fake_http({ "auth.uber.test": () => ({ body: { access_token: "UT" } }), "GET https://api.uber.com": () => ({ body: detail }) });
    const { api, url } = await setup("uber_eats", UBER_ENV);
    const body = webhook();
    const r = await api.call("POST", url, body, sign(body));
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ aceptado: true, total_cents: 25500 });
    const get = calls.find((c) => c.method === "GET")!;
    expect(get.headers.authorization).toBe("Bearer UT");
    const o = (await api.call("GET", "/rest-public-order")).json.data[0];
    expect(o).toMatchObject({ canal: "uber_eats", revision: "aceptado", contacto_nombre: "Luis" });
    const acc = calls.find((c) => c.url === "https://uber.test/v1/eats/orders/uuid-1/accept_pos_order")!;
    expect(acc.headers.authorization).toBe("Bearer UT");
    // el pedido de otro uuid, rechazado por el restaurante, se niega con motivo
    const calls2 = calls.length;
    fake_http({ "auth.uber.test": () => ({ body: { access_token: "UT" } }), "GET https://api.uber.com": () => ({ body: { order: { ...detail.order, id: "uuid-2" } } }) });
    await api.call("PUT", "/rest-agregador/cuentas", { id: (await api.call("GET", "/rest-agregador/cuentas")).json.data[0].id, proveedor: "uber_eats", nombre: "Principal", is_active: true, opciones: { autoaceptar: false } });
    const body2 = webhook("uuid-2");
    await api.call("POST", url, body2, sign(body2));
    const o2 = (await api.call("GET", "/rest-public-order")).json.data.find((x: any) => x.revision === "pendiente");
    await api.call("POST", `/rest-public-order/${o2.id}/reject`, { motivo: "Cocina saturada" });
    const ped = (await api.call("GET", "/rest-agregador/pedidos")).json.data.find((p: any) => p.external_id === "uuid-2");
    expect(ped.estado_enviado).toBe("rechazado:enviado");
    expect(calls2).toBeGreaterThan(0);
  });

  test("firma con otro secreto → 401; un resource_href que no es de Uber no se sigue", async () => {
    const calls = fake_http({ "auth.uber.test": () => ({ body: { access_token: "UT" } }), "/v1/eats/orders/uuid-1": () => ({ body: detail }) });
    const { api, url } = await setup("uber_eats", UBER_ENV);
    const body = webhook();
    expect((await api.call("POST", url, body, sign(body, "falso"))).status).toBe(401);
    const evil = webhook("uuid-1", "https://evil.example/steal");
    expect((await api.call("POST", url, evil, sign(evil))).status).toBe(201);
    expect(calls.some((c) => c.url.includes("evil.example"))).toBe(false);
    expect(calls.find((c) => c.method === "GET")!.url).toContain("https://uber.test/v1/eats/orders/uuid-1");
  });

  test("si Uber no responde el detalle devuelve 502 (Uber reintenta) y no crea pedido", async () => {
    fake_http({ "auth.uber.test": () => ({ body: { access_token: "UT" } }), "GET https://api.uber.com": () => ({ status: 503 }) });
    const { api, url } = await setup("uber_eats", UBER_ENV);
    const body = webhook();
    const r = await api.call("POST", url, body, sign(body));
    expect(r.status).toBe(502);
    expect((await api.call("GET", "/rest-public-order")).json.data.length).toBe(0);
  });
});

describe("agregadores: DiDi Food", () => {
  const md5 = (s: string) => createHash("md5").update(s).digest("hex");
  const ev = JSON.stringify({ app_id: 1, app_shop_id: "SHOP1", type: "orderNew", data: { order_info: { order_id: "D-1", order_price: 3000, remark: "timbre roto" }, order_items: [{ app_item_id: "p_agua", name: "Agua de horchata", amount: 1, price: 3000 }], receive_address: { name: "Pau", phone: "5599887766" } } });

  test("firma MD5(cuerpo + secreto) → pedido DiDi aceptado; sin API configurada no avisa", async () => {
    const calls = fake_http();
    const { api, url } = await setup("didi", DIDI_ENV);
    const r = await api.call("POST", url, ev, { "didi-header-sign": md5(ev + "didi-secreto") });
    expect(r.status).toBe(201);
    expect((await api.call("GET", "/rest-public-order")).json.data[0]).toMatchObject({ canal: "didi", total_cents: 3000, contacto_nombre: "Pau" });
    expect(calls.length).toBe(0);
    expect((await api.call("POST", url, ev, { "didi-header-sign": md5(ev + "malo") })).status).toBe(401);
  });

  test("con API_BASE y APP_ID avisa la aceptación firmada", async () => {
    const calls = fake_http();
    const { api, url } = await setup("didi", { ...DIDI_ENV, RESTAURANTE_DIDI_APP_ID: "77", RESTAURANTE_DIDI_API_BASE: "https://didi.test" });
    await api.call("POST", url, ev, { "didi-header-sign": md5(ev + "didi-secreto") });
    expect(calls[0]!.url).toBe("https://didi.test/order/confirm");
    expect(calls[0]!.headers["didi-header-sign"]).toBe(md5(calls[0]!.body! + "didi-secreto"));
  });
});

describe("agregadores: configuración y seguridad", () => {
  test("sin variables de entorno → 503 con los nombres que faltan; apagado o cuenta inactiva → 403", async () => {
    const { api, acc, url } = await setup("rappi", {});
    const r = await api.call("POST", url, "{}", {});
    expect(r.status).toBe(503);
    expect(r.json.faltantes).toEqual(["RESTAURANTE_RAPPI_WEBHOOK_SECRET"]);
    const st = (await api.call("GET", "/rest-agregador/estado")).json.data;
    const rp = st.find((p: any) => p.proveedor === "rappi");
    expect(rp.cuentas[0]).toMatchObject({ credenciales_completas: false, faltan: ["RESTAURANTE_RAPPI_WEBHOOK_SECRET"] });
    set_aggregator_env({ ...RAPPI_ENV });
    expect(JSON.stringify((await api.call("GET", "/rest-agregador/estado")).json)).not.toContain("rappi-secreto-de-prueba");
    expect((await api.call("GET", "/rest-agregador/estado")).json.data.find((p: any) => p.proveedor === "rappi").cuentas[0]).toMatchObject({ credenciales_completas: true, avisa_estados: true });
    await api.call("PUT", "/rest-settings/values", { values: { agregadores_activos: false } });
    const body = rappi_order();
    expect((await api.call("POST", url, body, rappi_headers(body))).json.error).toBe("agregadores_apagados");
    await api.call("PUT", "/rest-settings/values", { values: { agregadores_activos: true } });
    await api.call("PUT", "/rest-agregador/cuentas", { id: acc.id, proveedor: "rappi", nombre: "Principal", is_active: false });
    expect((await api.call("POST", url, body, rappi_headers(body))).json.error).toBe("cuenta_inactiva");
    expect((await api.call("POST", "/public/agregadores/otro/webhook", "{}", {})).status).toBe(404);
  });

  test("varias cuentas activas exigen ?cuenta=; las cuentas validan proveedor, prefijo y minutos", async () => {
    const { api } = await setup("rappi", RAPPI_ENV);
    await api.call("PUT", "/rest-agregador/cuentas", { proveedor: "rappi", nombre: "Sucursal 2", is_active: true, opciones: { env_prefix: "RESTAURANTE_RAPPI_S2" } });
    expect((await api.call("POST", "/public/agregadores/rappi/webhook", "{}", {})).json.error).toBe("cuenta_requerida");
    expect((await api.call("PUT", "/rest-agregador/cuentas", { proveedor: "glovo", nombre: "x" })).json.error).toBe("proveedor_invalido");
    expect((await api.call("PUT", "/rest-agregador/cuentas", { proveedor: "rappi", nombre: "x", opciones: { env_prefix: "mal prefijo" } })).status).toBeGreaterThanOrEqual(400);
    expect((await api.call("PUT", "/rest-agregador/cuentas", { proveedor: "rappi", nombre: "x", opciones: { prep_minutes: 0 } })).json.error).toBe("prep_invalido");
    const cuentas = (await api.call("GET", "/rest-agregador/cuentas")).json.data;
    expect(cuentas[0].url_webhook).toContain("/public/agregadores/rappi/webhook?cuenta=");
    const mapa = await api.call("PUT", `/rest-agregador/cuentas/${cuentas[0].id}/mapa`, { items: [{ external_id: "x" }] });
    expect(mapa.json.error).toBe("mapa_invalido");
  });

  test("la API pública no puede hacerse pasar por un agregador ni saltarse los modos", async () => {
    const api = make_api();
    await api.call("PUT", "/rest-settings/values", { values: { api_publica_activa: true, para_llevar_activo: true } });
    const key = (await api.call("POST", "/rest-api-key/issue", { name: "t" })).json.data.key;
    const r = await api.call("POST", "/public/pedidos", { tipo: "para_llevar", canal: "rappi", items: [{ producto_id: "p_taco", cantidad: 1 }], cliente: { nombre: "X" } }, { "x-api-key": key });
    expect(r.status).toBe(201);
    expect(r.json.data.canal).toBe("api");
  });

  test("las credenciales se leen solo del entorno y el prefijo de la cuenta cambia los nombres", () => {
    expect(() => load_creds(rappi, "RESTAURANTE_RAPPI", {})).toThrow(/RESTAURANTE_RAPPI_WEBHOOK_SECRET/);
    expect(load_creds(rappi, "X_S2", { X_S2_WEBHOOK_SECRET: " abc ", X_S2_CLIENT_ID: "id" })).toEqual({ WEBHOOK_SECRET: "abc", CLIENT_ID: "id" });
  });
});
