import { describe, expect, test } from "bun:test";
import { parse_ui_action } from "@opus-perpetuus/imperium-core-kit";
import { set_menu_source } from "./domain/menu.ts";
import { reset_fotos_platillos } from "./modules/cocina.page.ts";
import { pago_de_form, pesos_a_centavos } from "./modules/cobrar-tab.page.ts";
import { MENU, make_api, seed_floor } from "./test-kit.ts";

// UX v2 (#512, parte de Teclada): cocina, expeditor, todo el día, cobro, caja y reportes, ajustes y menú QR
// con pestañas (nox.tabs), tarjetas (nox.card / nox.catalog-grid) con foto, nox.stats y view-list.

type Node = { component: string; props?: Record<string, any>; children?: Node[]; text?: string };
const walk = (root: Node): Node[] => [root, ...(root.children ?? []).flatMap(walk)];
const by = (root: Node, anchor: string) => walk(root).filter((n) => n.props?.anchor === anchor);
const FOTO = "https://img.example/tacos.jpg";

async function setup(con_foto = true) {
  const api = make_api();
  if (con_foto) set_menu_source(async () => MENU.map((m) => (m.id === "p_taco" ? { ...m, image: FOTO } : m)));
  reset_fotos_platillos();
  const { t1, t2 } = await seed_floor(api);
  const cocina = (await api.call("POST", "/rest-station", { name: "Cocina", pantalla: true })).json.data;
  const barra = (await api.call("POST", "/rest-station", { name: "Barra" })).json.data;
  await api.call("POST", "/rest-category-station", { category: "Tacos", station_id: cocina.id });
  await api.call("POST", "/rest-category-station", { category: "Bebidas", station_id: barra.id });
  await api.call("PUT", "/rest-settings/values", { values: { cocina_usa_sistema: "kds" } });
  const check = (await api.call("POST", "/rest-check/open", { table_id: t1.id })).json.data;
  const add = (body: Record<string, unknown>, id = check.id) => api.call("POST", `/rest-comanda/${id}/agregar`, body);
  const page = async (id: string, q = "") => {
    const r = await api.call("GET", `/pages/${id}${q}`);
    expect(r.status).toBe(200);
    return r.json.page as Node;
  };
  const click = (n: Node, extra: Record<string, unknown> = {}) => {
    const a = parse_ui_action(n.props)!;
    expect(a).toBeTruthy();
    return api.call(a.method, `/${a.path}${a.query ? `?${a.query}` : ""}`, { ...a.body, ...extra });
  };
  return { api, t1, t2, cocina, barra, check, add, page, click };
}

describe("cocina, expeditor y todo el día", () => {
  test("pestañas de vista y de estación (con conteo); un ticket es tarjeta con una tarjeta con foto por platillo", async () => {
    const { api, check, cocina, add, page, click } = await setup();
    await add({ product_id: "p_taco", cantidad: 2 });
    await add({ product_id: "p_agua" });
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    const pg = await page("restaurante.kds");
    const [vistas] = by(pg, "restaurante-cocina-vistas");
    expect(vistas!.component).toBe("nox.tabs");
    expect(vistas!.props!.items.map((i: any) => i.label)).toEqual(["Tickets", "Lista", "Expeditor", "Todo el día", "Tiempos"]);
    expect(vistas!.props!.items.find((i: any) => i.active).id).toBe("cocina");
    const [est] = by(pg, "restaurante-kds-estacions");
    expect(est!.component).toBe("nox.tabs");
    expect(est!.props!.items.find((i: any) => i.id === cocina.id).count).toBe(1);
    expect(est!.props!.items[0]).toMatchObject({ label: "Todas", active: true, count: 2 });
    expect(walk(pg).some((n) => n.component === "nox.link")).toBe(false);
    const [ticket] = by(pg, "restaurante-kds-ticket");
    expect(ticket!.component).toBe("nox.card");
    const lineas = by(pg, "restaurante-kds-linea");
    expect(lineas.length).toBe(2);
    expect(lineas.every((n) => n.component === "nox.toolbar")).toBe(true);
    const minis = by(pg, "restaurante-kds-miniatura");
    expect(minis.length).toBe(1);
    expect(String(minis[0]!.props!.html)).toContain(FOTO);
    expect(String(minis[0]!.props!.html)).toContain('width="44"');
    expect(walk(pg).some((n) => n.component === "nox.card" && n.props?.image_url)).toBe(false);
    expect(by(pg, "restaurante-kds-lista").length).toBe(0);
    const [empezar] = by(pg, "restaurante-kds-avanzar");
    expect((await click(empezar!)).json.data.estado_linea).toBe("en_preparacion");
    const lista = await page("restaurante.kds", `?station_id=${cocina.id}&vista=lista`);
    expect(by(lista, "restaurante-cocina-vistas")[0]!.props!.items.find((i: any) => i.active).id).toBe("lista");
    expect(by(lista, "restaurante-kds-lista")[0]!.component).toBe("nox.view-list");
    expect(by(lista, "restaurante-kds-ticket").length).toBe(0);
  });

  test("expeditor: totales, tarjeta por cuenta lista y Tiempos en su pestaña; todo el día con foto", async () => {
    const { api, check, add, page, click } = await setup();
    const l = (await add({ product_id: "p_taco" })).json.data;
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    await api.call("POST", `/rest-comanda/linea/${l.id}/avanzar`);
    await api.call("POST", `/rest-comanda/linea/${l.id}/avanzar`);
    const pg = await page("restaurante.expeditor");
    expect(by(pg, "restaurante-expeditor-resumen")[0]!.component).toBe("nox.stats");
    const [card] = by(pg, "restaurante-expeditor-cuenta");
    expect(card!.component).toBe("nox.card");
    expect(by(pg, "restaurante-expeditor-tiempos").length).toBe(0);
    expect((await click(by(pg, "restaurante-expeditor-entregar")[0]!)).json.data).toMatchObject({ entregadas: 1 });
    const t = await page("restaurante.expeditor", "?vista=tiempos");
    expect(by(t, "restaurante-expeditor-tiempos")[0]!.props!.source).toBe("api://rest-comanda/kds/tiempos");
    expect(by(t, "restaurante-cocina-vistas")[0]!.props!.items.find((i: any) => i.active).id).toBe("tiempos");
    await add({ product_id: "p_taco" });
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    const td = await page("restaurante.todo-el-dia");
    const cols = by(td, "restaurante-todo-el-dia-lista")[0]!.props!.columns;
    expect(cols[0]).toMatchObject({ key: "imagen", cells: [{ kind: "image" }] });
    const rows = (await api.call("GET", "/rest-comanda/kds/todo-el-dia")).json.data;
    expect(rows[0]).toMatchObject({ producto: "Tacos al pastor", product_id: "p_taco", imagen: FOTO });
  });
});

describe("cobro en la cuenta y caja y reportes", () => {
  test("pesos del form → centavos", () => {
    expect(pesos_a_centavos("123.45")).toBe(12345);
    expect(pesos_a_centavos("$1,000")).toBe(100000);
    expect(pesos_a_centavos("")).toBeUndefined();
    expect(pago_de_form({ forma: "tarjeta", monto: "85", propina: "10", recibido: "500" })).toEqual([{ forma: "tarjeta", monto_cents: 8500, propina_cents: 1000 }]);
    expect(pago_de_form({ forma: "efectivo", monto: 85, recibido: 100 })).toEqual([{ forma: "efectivo", monto_cents: 8500, recibido_cents: 10000 }]);
  });

  test("build_cobrar_tab: totales, partidas, precuenta y cobrar desde el form hasta pagada", async () => {
    const { api, check, add, click } = await setup(false);
    await add({ product_id: "p_taco" });
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    const { build_cobrar_tab } = await import("./modules/cobrar-tab.page.ts");
    // La cuenta (cuenta.page.ts, de Marketo) la pinta en ?tab=cobrar; aquí se prueba la pestaña sola.
    const tab = async () => ({ component: "nox.page", children: await build_cobrar_tab(api.data, (await api.data.findOne("rest_check", { id: check.id }))!) }) as Node;
    let pg = await tab();
    expect(by(pg, "restaurante-cobro-resumen")[0]!.component).toBe("nox.stats");
    const [det] = by(pg, "restaurante-cobro-partidas");
    expect(det!.component).toBe("nox.detail");
    expect(det!.props!.items.at(-1)).toMatchObject({ label: "Total", value: "$85.00", emphasis: true });
    expect((await click(by(pg, "restaurante-cobro-precuenta")[0]!)).status).toBe(200);
    pg = await tab();
    const [form] = by(pg, "restaurante-cobro-pagar");
    expect(form!.props!.action).toBe(`api://rest-cobro/${check.id}/pagar-form`);
    const r = await click(form!, { forma: "efectivo", monto: "85", recibido: "100" });
    expect(r.status).toBe(201);
    expect((await api.call("GET", `/rest-cobro/${check.id}/resumen`)).json.data).toMatchObject({ pendiente_cents: 0, pagado_cents: 8500 });
    pg = await tab();
    expect(by(pg, "restaurante-cobro-imprimir-ticket").length).toBe(1);
    expect(by(pg, "restaurante-cobro-pagos")[0]!.props!.rows[0]).toMatchObject({ forma: "efectivo", monto: "$85.00", cambio: "$15.00" });
  });

  test("la cuenta pinta la pestaña Cobrar (?tab=cobrar) con build_cobrar_tab", async () => {
    const { api, check, add, page } = await setup(false);
    await add({ product_id: "p_taco" });
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    const pg = await page("restaurante.cuenta", `?id=${check.id}&tab=cobrar`);
    expect(by(pg, "restaurante-cobro-resumen")[0]!.component).toBe("nox.stats");
    expect(by(pg, "restaurante-cobro-pagar").length).toBe(1);
  });

  test("POST /rest-cobro/:id/pagar-form cobra con campos planos en pesos", async () => {
    const { api, check, add } = await setup(false);
    await add({ product_id: "p_taco" });
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    const r = await api.call("POST", `/rest-cobro/${check.id}/pagar-form`, { forma: "efectivo", monto: "85.00", recibido: "100" });
    expect(r.status).toBe(201);
    expect(r.json.data.cambio_cents).toBe(1500);
    const s = (await api.call("GET", `/rest-cobro/${check.id}/resumen`)).json.data;
    expect(s).toMatchObject({ pendiente_cents: 0, pagado_cents: 8500 });
    expect((await api.call("POST", `/rest-cobro/${check.id}/pagar-form`, { forma: "cheque", monto: "1" })).status).toBe(409);
  });

  test("cortes, utilidad, propinas y consolidado: pestañas entre ellas, totales y view-list con pesos", async () => {
    const { page, api } = await setup(false);
    for (const [id, lista] of [
      ["restaurante.cortes-caja", "restaurante-cortes-lista"],
      ["restaurante.utilidad", "restaurante-utilidad-lista"],
      ["restaurante.reparto-propinas", "restaurante-propinas-lista"],
      ["restaurante.consolidado", "restaurante-consolidado-lista"],
    ] as const) {
      const pg = await page(id);
      expect(pg.component).toBe("nox.page");
      const [t] = by(pg, "restaurante-reportes-pestanas");
      expect(t!.props!.items.length).toBe(4);
      expect(t!.props!.items.filter((i: any) => i.active).length).toBe(1);
      const [vl] = by(pg, lista);
      expect(vl!.component).toBe("nox.view-list");
      const src = String(vl!.props!.source).replace("api://", "/");
      expect((await api.call("GET", src)).status).toBe(200);
    }
    expect(by(await page("restaurante.utilidad"), "restaurante-utilidad-totales")[0]!.component).toBe("nox.stats");
    await api.call("POST", "/rest-cobro/caja/abrir", { conteo: { "500": 1 } });
    expect(by(await page("restaurante.cortes-caja"), "restaurante-caja-actual")[0]!.props!.items[1].value).toBe("$500.00");
    const hist = (await api.call("GET", "/rest-cobro/caja/historial")).json.data[0];
    expect(hist).toMatchObject({ fondo: "$500.00" });
  });
});

describe("ajustes por pestañas", () => {
  test("una pestaña por grupo con su tarjeta y form; Perfiles aplica un perfil", async () => {
    const { api, page, click } = await setup(false);
    const pg = await page("restaurante.rest-settings");
    const [tabs] = by(pg, "restaurante-ajustes-grupos");
    expect(tabs!.component).toBe("nox.tabs");
    expect(tabs!.props!.items.map((i: any) => i.id)).toEqual(["operacion", "cocina", "cobro", "pedidos_publicos", "integraciones", "perfiles"]);
    expect(tabs!.props!.items[0].active).toBe(true);
    expect(by(pg, "restaurante-ajustes-grupo")[0]!.component).toBe("nox.card");
    const names = walk(pg).map((n) => n.props?.name).filter(Boolean);
    expect(names).toContain("modo_servicio");
    expect(names).not.toContain("qr_mesa_activo");
    const qr = await page("restaurante.rest-settings", "?grupo=pedidos_publicos");
    expect(walk(qr).map((n) => n.props?.name)).toContain("qr_mesa_activo");
    const [form] = by(qr, "restaurante-ajustes");
    expect((await click(form!, { qr_mesa_activo: true })).status).toBe(200);
    expect((await api.call("GET", "/rest-settings/effective")).json.data.qr_mesa_activo).toBe(true);
    const per = await page("restaurante.rest-settings", "?grupo=perfiles");
    const [pf] = by(per, "restaurante-ajustes-perfil");
    expect((await click(pf!, { profile: "meseros_kds" })).status).toBe(200);
    expect((await api.call("GET", "/rest-settings/effective")).json.data.cocina_usa_sistema).toBe("kds");
    expect(by(await page("restaurante.rest-settings", "?grupo=nada"), "restaurante-ajustes-grupos")[0]!.props!.items[0].active).toBe(true);
  });
});

describe("menú QR", () => {
  async function qr_de(api: any, t1: any) {
    await api.call("PUT", "/rest-settings/values", { values: { qr_mesa_activo: true } });
    return (await api.call("POST", "/rest-qr-token/issue", { kind: "mesa", table_id: t1.id })).json.data.token as string;
  }

  test("pestañas Menú (tarjetas con foto por categoría) y Pedir (form)", async () => {
    const { api, t1, page } = await setup();
    const t = await qr_de(api, t1);
    const pg = await page("restaurante.menu-publico", `?t=${encodeURIComponent(t)}`);
    const [tabs] = by(pg, "restaurante-menu-pestanas");
    expect(tabs!.props!.items.map((i: any) => i.label)).toEqual(["Menú", "Pedir"]);
    expect(tabs!.props!.items[1].href).toContain("/tienda-restaurante/menu?t=");
    expect(by(pg, "restaurante-menu-categorias")[0]!.component).toBe("nox.tabs");
    expect(by(pg, "restaurante-menu-form").length).toBe(0);
    const tacos = await page("restaurante.menu-publico", `?t=${encodeURIComponent(t)}&cat=Tacos`);
    const [grid] = by(tacos, "restaurante-menu-qr-tarjetas");
    expect(grid!.component).toBe("nox.catalog-grid");
    expect(grid!.props!.items[0]).toMatchObject({ title: "Tacos al pastor", image_url: FOTO, price_label: "$85.00" });
    expect(grid!.props!.items[0].action).toBeUndefined();
    const pedir = await page("restaurante.menu-publico", `?t=${encodeURIComponent(t)}&tab=pedir`);
    expect(by(pedir, "restaurante-menu-form").length).toBe(1);
  });

  test("HTML: categorías plegables con índice y foto segura", async () => {
    const { api, t1 } = await setup();
    const t = await qr_de(api, t1);
    const html = String((await api.call("GET", `/public/menu-qr?t=${encodeURIComponent(t)}`)).json);
    expect(html).toContain('id="restaurante-menu-qr-categorias"');
    expect(html).toContain("<details");
    expect(html).toContain(`<img src="${FOTO}"`);
    expect(html).toContain('id="restaurante-menu-qr-form"');
  });
});
