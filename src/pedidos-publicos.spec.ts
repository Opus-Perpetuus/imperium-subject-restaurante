import { beforeEach, describe, expect, test } from "bun:test";
import { make_api, seed_floor, MENU, type Api } from "./test-kit.ts";
import { set_webhook_fetch } from "./domain/webhooks.ts";
import { verify_webhook_signature } from "./domain/crypto.ts";

type Booted = { api: Api; floor: Awaited<ReturnType<typeof seed_floor>>; key: string; key_id: string; qr: string };

async function boot(settings: Record<string, unknown> = {}): Promise<Booted> {
  const api = make_api();
  const floor = await seed_floor(api);
  await api.call("PUT", "/rest-settings/values", {
    values: { qr_mesa_activo: true, autoservicio_activo: true, para_llevar_activo: true, domicilio_activo: true, api_publica_activa: true, webhooks_permitir_privados: true, ...settings },
  });
  const k = (await api.call("POST", "/rest-api-key/issue", { name: "WhatsApp" })).json.data;
  const q = (await api.call("POST", "/rest-qr-token/issue", { table_id: floor.t1.id, label: "Mesa 1" })).json.data;
  return { api, floor, key: k.key, key_id: k.id, qr: q.token };
}

const items = [
  { producto_id: "p_taco", cantidad: 2, notas: "sin cilantro" },
  { producto_id: "p_agua", cantidad: 1 },
];

describe("pedido por QR en mesa", () => {
  test("el menú público muestra los platillos disponibles agrupados por categoría", async () => {
    const { api, qr } = await boot();
    const r = await api.call("GET", `/public/menu?t=${encodeURIComponent(qr)}`);
    expect(r.status).toBe(200);
    expect(r.json.data.categorias.map((c: any) => c.categoria).sort()).toEqual(["Bebidas", "Postres", "Tacos"]);
    expect(r.json.data.categorias[0].platillos[0]).toHaveProperty("precio_cents");
  });

  test("QR falso, alterado o revocado no sirve", async () => {
    const { api, qr } = await boot();
    expect((await api.call("GET", "/public/menu?t=rq1.abc.def")).status).toBe(403);
    expect((await api.call("GET", "/public/menu")).status).toBe(403);
    const parts = qr.split(".");
    const forged = `${parts[0]}.${Buffer.from(JSON.stringify({ b: "", t: "otra", k: "mesa", n: "x" })).toString("base64url")}.${parts[2]}`;
    expect((await api.call("POST", "/public/pedidos", { qr_token: forged, items })).status).toBe(403);
    const id = (await api.data.findMany("rest_qr_token", {}))[0]!.id;
    await api.call("POST", `/rest-qr-token/${id}/revoke`);
    expect((await api.call("POST", "/public/pedidos", { qr_token: qr, items })).status).toBe(403);
  });

  test("escanear QR → pedido → bandeja → confirmar → comanda (mismo flujo de la sección 4)", async () => {
    const { api, qr, floor } = await boot();
    const r = await api.call("POST", "/public/pedidos", { qr_token: qr, items });
    expect(r.status).toBe(201);
    const o = r.json.data;
    expect(o).toMatchObject({ revision: "pendiente", tipo: "mesa", canal: "qr", total_cents: 2 * 8500 + 3000 });
    expect(o.folio).toMatch(/^P[A-Z0-9]{7}$/);
    // llegó como BORRADOR de la cuenta de la mesa: cocina no lo ve todavía
    const check_id = (await api.data.findMany("rest_check", { where: { table_id: floor.t1.id } }))[0]!.id as string;
    let d = (await api.call("GET", `/rest-check/${check_id}/detail`)).json.data;
    expect(d.lineas.every((l: any) => l.estado_linea === "borrador")).toBe(true);
    expect(d.estado_servicio).toBe("sin_atender");
    expect(d.lineas.find((l: any) => l.product_id === "p_taco").notas).toBe("sin cilantro");
    // bandeja
    const inbox = await api.call("GET", "/rest-public-order");
    expect(inbox.json.pendientes).toBe(1);
    expect(inbox.json.data[0]).toMatchObject({ folio: o.folio, revision: "pendiente", revision_tone: "warning" });
    // aceptar = confirmar → comanda, sin imprimir
    const acc = await api.call("POST", `/rest-public-order/${inbox.json.data[0].id}/accept`);
    expect(acc.status).toBe(200);
    expect(acc.json.data.revision).toBe("aceptado");
    d = (await api.call("GET", `/rest-check/${check_id}/detail`)).json.data;
    expect(d.lineas.every((l: any) => l.estado_linea === "pendiente")).toBe(true);
    expect(d.estado_servicio).toBe("pedido_tomado");
    expect((await api.call("GET", "/rest-print-log")).json.total_elementos).toBe(0);
    const twice = await api.call("POST", `/rest-public-order/${inbox.json.data[0].id}/accept`);
    expect(twice.json.error).toBe("pedido_ya_revisado");
    const audit = (await api.call("GET", `/rest-check/${check_id}/audit`)).json.data.map((a: any) => a.accion);
    expect(audit).toEqual(expect.arrayContaining(["crear", "agregar", "pedido_publico", "confirmar", "aceptar_pedido"]));
  });

  test("un segundo pedido de la misma mesa se suma a la MISMA cuenta", async () => {
    const { api, qr, floor } = await boot();
    await api.call("POST", "/public/pedidos", { qr_token: qr, items: [{ producto_id: "p_flan", cantidad: 1 }] });
    await api.call("POST", "/public/pedidos", { qr_token: qr, items: [{ producto_id: "p_agua", cantidad: 2 }] });
    const checks = await api.data.findMany("rest_check", { where: { table_id: floor.t1.id } });
    expect(checks.length).toBe(1);
    expect((await api.data.findMany("rest_check_line", { where: { check_id: String(checks[0]!.id) } })).length).toBe(2);
  });

  test("qr_autoconfirmar entra directo a la comanda", async () => {
    const { api, qr } = await boot({ qr_autoconfirmar: true });
    const r = await api.call("POST", "/public/pedidos", { qr_token: qr, items });
    expect(r.json.data.revision).toBe("aceptado");
    const lines = await api.data.findMany("rest_check_line", {});
    expect(lines.every((l) => l.estado_linea === "pendiente")).toBe(true);
  });

  test("si la cuenta ya está por cobrar, el QR no agrega nada", async () => {
    const { api, qr, floor } = await boot();
    const c = (await api.call("POST", "/rest-check/open", { table_id: floor.t1.id })).json.data;
    await api.call("POST", `/rest-check/${c.id}/state`, { estado: "por_cobrar" });
    const r = await api.call("POST", "/public/pedidos", { qr_token: qr, items });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe("cuenta_por_cobrar");
  });

  test("rechazar con motivo descarta el borrador, libera la mesa y queda en bitácora", async () => {
    const { api, qr, floor } = await boot();
    const o = (await api.call("POST", "/public/pedidos", { qr_token: qr, items })).json.data;
    const id = (await api.data.findOne("rest_public_order", { folio: o.folio }))!.id;
    expect((await api.call("POST", `/rest-public-order/${id}/reject`, {})).json.error).toBe("motivo_requerido");
    const rej = await api.call("POST", `/rest-public-order/${id}/reject`, { motivo: "sin existencia" });
    expect(rej.json.data).toMatchObject({ revision: "rechazado", motivo_rechazo: "sin existencia" });
    const checks = await api.data.findMany("rest_check", { where: { table_id: floor.t1.id } });
    expect(checks[0]!.estado_cuenta).toBe("cancelada");
    const board = (await api.call("GET", "/rest-table/board")).json.data.find((x: any) => x.id === floor.t1.id);
    expect(board.estado_cuenta).toBe("libre");
    const audit = (await api.call("GET", `/rest-check/${checks[0]!.id}/audit`)).json.data;
    expect(audit.find((a: any) => a.accion === "rechazar_pedido")).toMatchObject({ motivo: "sin existencia" });
    const st = await api.call("GET", `/public/pedidos/${o.folio}?t=${o.token_seguimiento}`);
    expect(st.json.data).toMatchObject({ revision: "rechazado", motivo_rechazo: "sin existencia" });
  });

  test("el modo apagado, productos inexistentes y datos inválidos se rechazan", async () => {
    const { api, qr } = await boot({ qr_mesa_activo: false });
    expect((await api.call("POST", "/public/pedidos", { qr_token: qr, items })).json.error).toBe("modo_apagado");
    await api.call("PUT", "/rest-settings/values", { values: { qr_mesa_activo: true } });
    expect((await api.call("POST", "/public/pedidos", { qr_token: qr, items: [{ producto_id: "no_existe", cantidad: 1 }] })).json.error).toBe("producto_no_disponible");
    expect((await api.call("POST", "/public/pedidos", { qr_token: qr, items: [] })).json.error).toBe("sin_items");
    expect((await api.call("POST", "/public/pedidos", { qr_token: qr, items: [{ producto_id: "p_taco", cantidad: 1000 }] })).json.error).toBe("cantidad_invalida");
    expect((await api.call("POST", "/public/pedidos", { qr_token: qr, items: [{ producto_id: "p_taco", cantidad: 1, notas: "x".repeat(400) }] })).json.error).toBe("dato_largo");
    expect((await api.call("POST", "/public/pedidos", "no es json")).status).toBe(400);
  });

  test("el precio sale del menú, nunca del cliente", async () => {
    const { api, qr } = await boot();
    const r = await api.call("POST", "/public/pedidos", { qr_token: qr, items: [{ producto_id: "p_taco", cantidad: 1, precio_cents: 1 }] });
    expect(r.json.data.total_cents).toBe(8500);
  });

  test("formulario HTML (qty_<producto>) crea el mismo pedido", async () => {
    const { api, qr } = await boot();
    const body = new URLSearchParams({ t: qr, [`qty_p_taco`]: "2", qty_p_agua: "0", nombre: "Luz" }).toString();
    const res = await api.server.fetch(new Request("http://t/public/pedidos", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body }));
    expect(res.status).toBe(201);
    expect((await res.json()).data.total_cents).toBe(17000);
  });
});

describe("autoservicio, para llevar y a domicilio", () => {
  test("QR de autoservicio: sin mesa, con folio para recoger y estados de entrega", async () => {
    const { api } = await boot();
    const qr = (await api.call("POST", "/rest-qr-token/issue", { kind: "autoservicio", label: "Mostrador" })).json.data.token;
    const r = await api.call("POST", "/public/pedidos", { qr_token: qr, items, cliente: { nombre: "Luz" } });
    expect(r.status).toBe(201);
    expect(r.json.data).toMatchObject({ tipo: "para_llevar", canal: "autoservicio", mesa_id: null });
    const id = (await api.data.findOne("rest_public_order", { folio: r.json.data.folio }))!.id as string;
    const early = await api.call("POST", `/rest-public-order/${id}/delivery`, { estado: "listo" });
    expect(early.json.error).toBe("pedido_sin_aceptar");
    await api.call("POST", `/rest-public-order/${id}/accept`);
    expect((await api.call("POST", `/rest-public-order/${id}/delivery`, { estado: "en_camino" })).json.error).toBe("transicion_invalida");
    for (const e of ["en_preparacion", "listo", "entregado"]) expect((await api.call("POST", `/rest-public-order/${id}/delivery`, { estado: e })).json.data.estado_entrega).toBe(e);
    expect((await api.call("POST", `/rest-public-order/${id}/delivery`, { estado: "recibido" })).json.error).toBe("transicion_invalida");
  });

  test("a domicilio por API: exige nombre, teléfono y dirección y recorre en_camino", async () => {
    const { api, key } = await boot();
    const h = { "x-api-key": key };
    const bad = await api.call("POST", "/public/pedidos", { tipo: "delivery", items }, h);
    expect(bad.status).toBe(422);
    const ok = await api.call(
      "POST",
      "/public/pedidos",
      { tipo: "delivery", canal: "whatsapp", items, cliente: { nombre: "Luz", telefono: "+52 33 1234 5678" }, direccion: { calle: "Hidalgo 12", colonia: "Centro", referencias: "portón azul" } },
      h,
    );
    expect(ok.status).toBe(201);
    expect(ok.json.data).toMatchObject({ tipo: "delivery", canal: "whatsapp" });
    const id = (await api.data.findOne("rest_public_order", { folio: ok.json.data.folio }))!.id as string;
    await api.call("POST", `/rest-public-order/${id}/accept`);
    for (const e of ["en_preparacion", "listo", "en_camino", "entregado"]) expect((await api.call("POST", `/rest-public-order/${id}/delivery`, { estado: e })).status).toBe(200);
    const st = await api.call("GET", `/public/pedidos/${ok.json.data.folio}`, undefined, h);
    expect(st.json.data).toMatchObject({ estado_entrega: "entregado", revision: "aceptado", tipo: "delivery" });
    expect(st.json.data.lineas.length).toBe(2);
    expect(JSON.stringify(st.json)).not.toContain("direccion");
    const bad_phone = await api.call("POST", "/public/pedidos", { tipo: "delivery", items, cliente: { nombre: "Luz", telefono: "abc" }, direccion: { calle: "x", colonia: "y" } }, h);
    expect(bad_phone.json.error).toBe("telefono_invalido");
  });

  test("con llave de API no se puede pedir «mesa» sin el QR de esa mesa", async () => {
    const { api, key } = await boot();
    const r = await api.call("POST", "/public/pedidos", { tipo: "mesa", items }, { "x-api-key": key });
    expect(r.status).toBe(422);
  });
});

describe("API pública: llaves, alcance, límite e idempotencia", () => {
  test("sin llave o con llave falsa o revocada: 401 igual; API apagada: 403", async () => {
    const { api, key, key_id } = await boot();
    const body = { tipo: "para_llevar", items };
    expect((await api.call("POST", "/public/pedidos", body)).status).toBe(401);
    expect((await api.call("POST", "/public/pedidos", body, { "x-api-key": "rk_falsa_123" })).json.error).toBe("llave_invalida");
    expect((await api.call("POST", "/public/pedidos", body, { authorization: `Bearer ${key}` })).status).toBe(201);
    await api.call("POST", `/rest-api-key/${key_id}/revoke`);
    expect((await api.call("POST", "/public/pedidos", body, { "x-api-key": key })).json.error).toBe("llave_invalida");
    const b2 = await boot({ api_publica_activa: false });
    expect((await b2.api.call("GET", "/public/menu", undefined, { "x-api-key": b2.key })).json.error).toBe("api_apagada");
  });

  test("la llave solo se muestra al crearla y no se lista su hash", async () => {
    const { api, key } = await boot();
    const list = await api.call("GET", "/rest-api-key");
    expect(JSON.stringify(list.json)).not.toContain(key);
    expect(JSON.stringify(list.json)).not.toContain("key_hash");
    expect(list.json.data[0].key_prefix).toBeTruthy();
  });

  test("los alcances limitan lo que puede hacer cada llave", async () => {
    const { api } = await boot();
    const ro = (await api.call("POST", "/rest-api-key/issue", { name: "solo menú", scopes: ["menu:read"] })).json.data.key;
    expect((await api.call("GET", "/public/menu", undefined, { "x-api-key": ro })).status).toBe(200);
    const w = await api.call("POST", "/public/pedidos", { tipo: "para_llevar", items }, { "x-api-key": ro });
    expect(w.status).toBe(403);
    expect(w.json.error).toBe("alcance_insuficiente");
    expect((await api.call("POST", "/rest-api-key/issue", { name: "x", scopes: ["root"] })).json.error).toBe("scope_invalido");
  });

  test("Idempotency-Key: el mismo pedido no se duplica y otro cuerpo con la misma llave se rechaza", async () => {
    const { api, key } = await boot();
    const h = { "x-api-key": key, "idempotency-key": "abc-123" };
    const body = { tipo: "para_llevar", items };
    const a = await api.call("POST", "/public/pedidos", body, h);
    const b = await api.call("POST", "/public/pedidos", body, h);
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect(b.json.data.folio).toBe(a.json.data.folio);
    expect(b.json.data.idempotente).toBe(true);
    expect((await api.data.findMany("rest_public_order", {})).length).toBe(1);
    const c = await api.call("POST", "/public/pedidos", { tipo: "para_llevar", items: [{ producto_id: "p_flan", cantidad: 1 }] }, h);
    expect(c.status).toBe(422);
    expect(c.json.error).toBe("idempotencia_conflicto");
    const other = await api.call("POST", "/public/pedidos", body, { ...h, "idempotency-key": "otra" });
    expect(other.json.data.folio).not.toBe(a.json.data.folio);
    // mismo orden de campos distinto = mismo pedido
    const reordered = await api.call("POST", "/public/pedidos", { items: items.map((i) => ({ cantidad: i.cantidad, producto_id: i.producto_id, ...(i.notas ? { notas: i.notas } : {}) })), tipo: "para_llevar" }, h);
    expect(reordered.json.data.folio).toBe(a.json.data.folio);
  });

  test("límite de peticiones por llave: 429 con retry-after", async () => {
    const { api, key } = await boot({ api_limite_por_minuto: 3 });
    const h = { "x-api-key": key };
    for (let i = 0; i < 3; i++) expect((await api.call("GET", "/public/menu", undefined, h)).status).toBe(200);
    const r = await api.call("GET", "/public/menu", undefined, h);
    expect(r.status).toBe(429);
    expect(r.json.error).toBe("limite_excedido");
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  test("estado de un pedido: solo con su token o con la llave que lo creó", async () => {
    const { api, key } = await boot();
    const made = (await api.call("POST", "/public/pedidos", { tipo: "para_llevar", items }, { "x-api-key": key })).json.data;
    expect((await api.call("GET", `/public/pedidos/${made.folio}`)).status).toBe(404);
    expect((await api.call("GET", `/public/pedidos/${made.folio}?t=incorrecto`)).status).toBe(404);
    expect((await api.call("GET", `/public/pedidos/${made.folio}?t=${made.token_seguimiento}`)).json.data.revision).toBe("pendiente");
    const other = (await api.call("POST", "/rest-api-key/issue", { name: "otra" })).json.data.key;
    expect((await api.call("GET", `/public/pedidos/${made.folio}`, undefined, { "x-api-key": other })).status).toBe(404);
  });
});

describe("webhooks firmados", () => {
  test("registrar URL, firmar con HMAC, reintentar y no apuntar a redes privadas", async () => {
    const { api, key, qr } = await boot({ webhooks_permitir_privados: false });
    const sent: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    let fail = false;
    set_webhook_fetch(async (url, init) => {
      sent.push({ url, headers: init.headers, body: init.body });
      return { status: fail ? 500 : 200 };
    });
    for (const bad of ["http://hook.example.com/x", "https://localhost/x", "https://10.0.0.5/x", "https://169.254.169.254/latest", "https://user:pw@hook.example.com/x", "ftp://x.com/a", "nope"]) {
      const r = await api.call("POST", "/public/webhooks", { url: bad }, { "x-api-key": key });
      expect(r.status).toBe(400);
    }
    const reg = await api.call("POST", "/public/webhooks", { url: "https://8.8.8.8/hook", eventos: ["pedido.creado", "pedido.aceptado"] }, { "x-api-key": key });
    expect(reg.status).toBe(201);
    const secret = reg.json.data.secret as string;
    expect(secret.startsWith("whsec_")).toBe(true);
    expect((await api.call("POST", "/public/webhooks", { url: "https://8.8.8.8/h", eventos: ["x.y"] }, { "x-api-key": key })).json.error).toBe("evento_invalido");
    expect(JSON.stringify((await api.call("GET", "/rest-webhook")).json)).not.toContain(secret);

    const o = (await api.call("POST", "/public/pedidos", { qr_token: qr, items })).json.data;
    expect(sent.length).toBe(1);
    const ev = sent[0]!;
    expect(ev.headers["x-restaurante-event"]).toBe("pedido.creado");
    expect(verify_webhook_signature(secret, ev.body, ev.headers["x-restaurante-signature"]!)).toBe(true);
    expect(verify_webhook_signature("otro", ev.body, ev.headers["x-restaurante-signature"]!)).toBe(false);
    expect(verify_webhook_signature(secret, ev.body + " ", ev.headers["x-restaurante-signature"]!)).toBe(false);
    expect(JSON.parse(ev.body).data).toMatchObject({ folio: o.folio, revision: "pendiente" });
    // evento al que no está suscrito: no se manda (pedido.estado)
    const id = (await api.data.findOne("rest_public_order", { folio: o.folio }))!.id as string;
    fail = true;
    await api.call("POST", `/rest-public-order/${id}/accept`);
    const deliveries = (await api.call("GET", "/rest-webhook/deliveries")).json.data;
    const failed = deliveries.find((d: any) => d.evento === "pedido.aceptado");
    expect(failed).toMatchObject({ estado: "pendiente", intentos: 1, http_status: 500 });
    expect(failed.proximo_intento).toBeTruthy();
    fail = false;
    const retry = await api.call("POST", `/rest-webhook/deliveries/${failed.id}/retry`);
    expect(retry.json.data).toMatchObject({ estado: "entregada", intentos: 2 });
  });
});
