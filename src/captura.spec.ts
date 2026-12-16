import { describe, expect, test } from "bun:test";
import { parse_ui_action } from "@opus-perpetuus/imperium-core-kit";
import { make_api, seed_floor } from "./test-kit.ts";

// Captura de la cuenta (UI interactiva) y KDS fase 2: tiempos, expeditor y «todo el día».

async function setup() {
  const api = make_api();
  const { t1, t2 } = await seed_floor(api);
  const cocina = (await api.call("POST", "/rest-station", { name: "Cocina", pantalla: true })).json.data;
  const barra = (await api.call("POST", "/rest-station", { name: "Barra" })).json.data;
  await api.call("POST", "/rest-category-station", { category: "Tacos", station_id: cocina.id });
  await api.call("POST", "/rest-category-station", { category: "Postres", station_id: cocina.id });
  await api.call("POST", "/rest-category-station", { category: "Bebidas", station_id: barra.id });
  await api.call("PUT", "/rest-settings/values", { values: { cocina_usa_sistema: "kds" } });
  const group = (await api.call("POST", "/rest-modifier-group", { name: "Salsa", category: "Tacos" })).json.data;
  const verde = (await api.call("POST", "/rest-modifier", { group_id: group.id, name: "Verde", precio_cents: 0 })).json.data;
  const queso = (await api.call("POST", "/rest-modifier", { group_id: group.id, name: "Extra queso", precio_cents: 1500 })).json.data;
  const check = (await api.call("POST", "/rest-check/open", { table_id: t1.id })).json.data;
  const add = (body: Record<string, unknown>, id = check.id) => api.call("POST", `/rest-comanda/${id}/agregar`, body);
  return { api, t1, t2, cocina, barra, check, verde, queso, add };
}

type Node = { component: string; props?: Record<string, any>; children?: Node[]; text?: string };
function nodes(root: Node, anchor: string): Node[] {
  const out: Node[] = [];
  const walk = (n: Node) => {
    if (n.props?.anchor === anchor) out.push(n);
    (n.children ?? []).forEach(walk);
  };
  walk(root);
  return out;
}
const page = async (api: any, id: string, q = "") => {
  const r = await api.call("GET", `/pages/${id}${q}`);
  expect(r.status).toBe(200);
  return r.json.page as Node;
};
/** Dispara el botón como lo haría el lanzador (props → acción `api://`). */
async function click(api: any, n: Node, extra: Record<string, unknown> = {}) {
  const a = parse_ui_action(n.props)!;
  expect(a).toBeTruthy();
  return api.call(a.method, `/${a.path}${a.query ? `?${a.query}` : ""}`, { ...a.body, ...extra });
}

describe("captura: menú táctil → borrador → Confirmar", () => {
  test("tocar un platillo agrega con el precio y la estación del menú; repetir suma la cantidad", async () => {
    const { api, check, cocina, add } = await setup();
    const a = await add({ product_id: "p_taco", precio_cents: 1 });
    expect(a.status).toBe(201);
    expect(a.json.data).toMatchObject({ product_name: "Tacos al pastor", precio_cents: 8500, cantidad: 1, station_id: cocina.id, estado_linea: "borrador" });
    const b = await add({ product_id: "p_taco" });
    expect(b.json.data.id).toBe(a.json.data.id);
    expect(b.json.data.cantidad).toBe(2);
    expect((await add({ product_id: "nope" })).status).toBe(404);
    const st = (await api.call("GET", `/rest-comanda/${check.id}/captura`)).json.data;
    expect(st.borrador.length).toBe(1);
    expect(st.borrador[0].cantidad).toBe(2);
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    expect((await api.call("GET", `/rest-comanda/${check.id}/captura`)).json.data.check.subtotal_cents).toBe(17000);
  });

  test("+ / − y quitar la última pieza borra el borrador; una confirmada pide Cancelar", async () => {
    const { api, check, add } = await setup();
    const l = (await add({ product_id: "p_flan" })).json.data;
    expect((await api.call("POST", `/rest-comanda/linea/${l.id}/mas`)).json.data.cantidad).toBe(2);
    await api.call("POST", `/rest-comanda/linea/${l.id}/menos`);
    expect((await api.call("POST", `/rest-comanda/linea/${l.id}/menos`)).json.data).toMatchObject({ eliminada: true });
    const c = (await add({ product_id: "p_flan" })).json.data;
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    const r = await api.call("POST", `/rest-comanda/linea/${c.id}/menos`);
    expect(r.status).toBe(409);
    expect(r.json.error ?? r.json.code).toBeTruthy();
  });

  test("notas y modificadores desde el formulario (texto del form); precio con modificadores; confirmada queda con CAMBIO", async () => {
    const { api, check, cocina, queso, verde, add } = await setup();
    const l = (await add({ product_id: "p_taco" })).json.data;
    const e = await api.call("POST", `/rest-comanda/linea/${l.id}/editar`, { cantidad: "3", notas: "sin cebolla", modifier_ids: [queso.id, verde.id], curso: "2" });
    expect(e.status).toBe(200);
    expect(e.json.data).toMatchObject({ cantidad: 3, notas: "sin cebolla", precio_cents: 10000, curso: 2 });
    const bad = await api.call("POST", `/rest-comanda/linea/${l.id}/editar`, { modifier_ids: ["otro"] });
    expect(bad.status).toBe(400);
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    await api.call("POST", `/rest-comanda/${check.id}/imprimir`, { station_id: cocina.id });
    const e2 = await api.call("POST", `/rest-comanda/linea/${l.id}/editar`, { modifier_ids: [verde.id] });
    expect(e2.json.data).toMatchObject({ precio_cents: 8500, cambio_pendiente: true });
    expect((await api.call("POST", `/rest-comanda/linea/${l.id}/editar`, { curso: "3" })).status).toBe(409);
    const p = (await api.call("POST", `/rest-comanda/${check.id}/imprimir`, { station_id: cocina.id })).json.data;
    expect(p.lineas[0].marca).toBe("CAMBIO");
  });

  test("la página de la cuenta (pestañas): tarjetas con foto, agregar, confirmar e imprimir por estación", async () => {
    const { api, check, cocina, barra } = await setup();
    // Menú: pestañas de categoría + catalog-grid con precio, botón «Agregar» y tiempo.
    let pg = await page(api, "restaurante.cuenta", `?id=${check.id}&tab=menu&curso=1`);
    expect(nodes(pg, "restaurante-cuenta-pestanas")[0]!.component).toBe("nox.tabs");
    expect(nodes(pg, "restaurante-menu-categorias")[0]!.props!.items.length).toBe(3);
    const platillos: Node[] = [];
    for (const cat of nodes(pg, "restaurante-menu-categorias")[0]!.props!.items) {
      const p = await page(api, "restaurante.cuenta", `?id=${check.id}&tab=menu&curso=1&cat=${encodeURIComponent(cat.id)}`);
      const [grid] = nodes(p, "restaurante-menu-tarjetas");
      expect(grid!.component).toBe("nox.catalog-grid");
      for (const it of grid!.props!.items) {
        expect(it.price_label).toMatch(/^\$/);
        platillos.push({ component: "nox.button", props: { ...it, anchor: it.action_anchor } });
      }
    }
    expect(platillos.length).toBe(3);
    expect(platillos.every((b) => b.props!.method === "POST" && b.props!.action.startsWith("api://rest-comanda/") && b.props!.body.curso === 1)).toBe(true);
    for (const b of platillos) expect((await click(api, b)).status).toBe(201);
    // Borrador: una tarjeta por línea; editar solo se abre con ?edit=
    pg = await page(api, "restaurante.cuenta", `?id=${check.id}&tab=borrador`);
    expect(nodes(pg, "restaurante-cuenta-borrador-linea").length).toBe(3);
    expect(nodes(pg, "restaurante-cuenta-linea-editar").length).toBe(0);
    const linea = (await api.call("GET", `/rest-comanda/${check.id}/captura`)).json.data.borrador[0];
    expect(nodes(await page(api, "restaurante.cuenta", `?id=${check.id}&tab=borrador&edit=${linea.id}`), "restaurante-cuenta-linea-editar").length).toBe(1);
    expect(nodes(pg, "restaurante-cuenta-imprimir").length).toBe(0);
    const [confirmar] = nodes(pg, "restaurante-cuenta-confirmar");
    expect((await click(api, confirmar!)).status).toBe(200);
    expect((await api.call("GET", "/rest-print-log")).json.data.length).toBe(0);
    // Comanda e impresión en su pestaña
    pg = await page(api, "restaurante.cuenta", `?id=${check.id}&tab=borrador`);
    expect(nodes(pg, "restaurante-cuenta-confirmar").length).toBe(0);
    pg = await page(api, "restaurante.cuenta", `?id=${check.id}&tab=comanda`);
    expect(nodes(pg, "restaurante-cuenta-comanda-linea").length).toBe(3);
    pg = await page(api, "restaurante.cuenta", `?id=${check.id}&tab=mas`);
    const prints = nodes(pg, "restaurante-cuenta-imprimir");
    expect(prints.map((b) => b.text).sort()).toEqual(["Imprimir Barra (1)", "Imprimir Cocina (2)"]);
    const barra_btn = prints.find((b) => b.props!.body.station_id === barra.id)!;
    const r = await click(api, barra_btn);
    expect(r.json.data.lineas.map((l: any) => l.marca)).toEqual(["NUEVO"]);
    pg = await page(api, "restaurante.cuenta", `?id=${check.id}&tab=mas`);
    expect(nodes(pg, "restaurante-cuenta-imprimir").map((b) => b.text).sort()).toEqual(["Imprimir Cocina (2)", "Reimprimir Barra"]);
    expect(nodes(pg, "restaurante-cuenta-bitacora")[0]!.component).toBe("nox.view-list");
    const lin = (await api.call("GET", `/rest-comanda/${check.id}/captura`)).json.data.comanda[0];
    pg = await page(api, "restaurante.cuenta", `?id=${check.id}&tab=comanda&edit=${lin.id}`);
    expect(nodes(pg, "restaurante-cuenta-linea-cancelar").length).toBe(1);
    void cocina;
  });

  test("UX v2: la cuenta abre en Menú; el menú busca y sin foto muestra la categoría; cuenta cerrada solo lectura", async () => {
    const { api, check } = await setup();
    const pg = await page(api, "restaurante.cuenta", `?id=${check.id}`);
    expect(nodes(pg, "restaurante-menu-tarjetas")[0]!.component).toBe("nox.catalog-grid");
    const q = await page(api, "restaurante.cuenta", `?id=${check.id}&tab=menu&q=taco`);
    expect(nodes(q, "restaurante-menu-tarjetas")[0]!.props!.items.map((i: any) => i.title)).toEqual(["Tacos al pastor"]);
    expect(nodes(q, "restaurante-menu-tarjetas")[0]!.props!.items[0].badge).toBeTruthy();
    expect(nodes(pg, "restaurante-menu-buscar")[0]!.component).toBe("nox.search");
    // «Tomar pedido» con cuenta = la misma captura en su propia página; sin cuenta, pestañas y menú de lectura
    const tp = await page(api, "restaurante.menu-tactil", `?id=${check.id}`);
    expect(nodes(tp, "restaurante-menu-tarjetas")[0]!.props!.items.every((i: any) => i.action)).toBe(true);
    const sin = await page(api, "restaurante.menu-tactil", "?tab=menu");
    const grid = nodes(sin, "restaurante-menu-tarjetas")[0]!;
    expect(grid.props!.items.length).toBeGreaterThan(0);
    expect(grid.props!.items.some((i: any) => i.action)).toBe(false);
    expect(nodes(await page(api, "restaurante.menu-tactil"), "restaurante-cuentas-lista")[0]!.component).toBe("nox.view-list");
    expect(nodes(await page(api, "restaurante.menu-tactil", "?tab=abrir"), "restaurante-cuenta-abrir")[0]!.props!.then).toBe("restaurante.menu-tactil?id={id}");
    await api.call("POST", `/rest-check/${check.id}/state`, { estado: "cancelada", motivo: "prueba" });
    const cerrada = await page(api, "restaurante.cuenta", `?id=${check.id}&tab=menu`);
    expect(JSON.stringify(cerrada)).toContain("solo lectura");
    expect(nodes(cerrada, "restaurante-menu-tarjetas").length).toBe(0);
  });

  test("sin id: pestaña Abrir cuenta con mesa libre y lista de cuentas abiertas que abre la captura", async () => {
    const { api, t1, t2 } = await setup();
    const pg = await page(api, "restaurante.cuenta", "?tab=abrir");
    expect(nodes(pg, "restaurante-cuentas-pestanas")[0]!.component).toBe("nox.tabs");
    const [f] = nodes(pg, "restaurante-cuenta-abrir");
    expect(f!.props!.then).toBe("restaurante.cuenta?id={id}");
    const mesa = f!.children!.find((c) => c.props?.name === "table_id")!;
    expect(mesa.props!.options.map((o: any) => o.value)).toEqual([t2.id, expect.any(String)]);
    expect(mesa.props!.options.some((o: any) => o.value === t1.id)).toBe(false);
    expect(nodes(await page(api, "restaurante.cuenta"), "restaurante-cuentas-lista")[0]!.component).toBe("nox.view-list");
    const lista = await api.call("GET", "/rest-comanda/cuentas");
    expect(lista.json.total).toBe(1);
    expect(lista.json.data[0]._href).toMatch(/^\/internal\/cuenta\?id=/);
    const missing = await page(api, "restaurante.cuenta", "?id=nada");
    expect(JSON.stringify(missing)).toContain("La cuenta no existe");
  });
});

describe("KDS fase 2: estados por línea, tiempos, expeditor y todo el día", () => {
  test("tiempo 2 espera hasta marcharlo; tiempo 0/1 sale al confirmar", async () => {
    const { api, check, cocina, add } = await setup();
    await add({ product_id: "p_taco", curso: 1 });
    await add({ product_id: "p_flan", curso: 2 });
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    let kds = (await api.call("GET", `/rest-comanda/kds?station_id=${cocina.id}`)).json.data;
    expect(kds.map((r: any) => r.producto)).toEqual(["Tacos al pastor"]);
    const exp = (await api.call("GET", "/rest-comanda/expeditor")).json.data[0];
    expect(exp).toMatchObject({ en_espera: 1, cursos_en_espera: "T2", siguiente_curso: 2, pendientes: 1 });
    const all = (await api.call("GET", "/rest-comanda/kds/todo-el-dia")).json.data;
    expect(all.find((r: any) => r.producto === "Flan")).toMatchObject({ en_espera: 1, por_hacer: 0 });
    const p = (await api.call("POST", `/rest-comanda/${check.id}/imprimir`, { station_id: cocina.id })).json.data;
    expect(p.texto).toContain("T2 ESPERAR");
    const m = await api.call("POST", `/rest-comanda/${check.id}/marchar`, {});
    expect(m.json.data).toMatchObject({ curso: 2, lineas: 1, cursos_marchados: [2] });
    expect((await api.call("POST", `/rest-comanda/${check.id}/marchar`, { curso: 2 })).status).toBe(409);
    kds = (await api.call("GET", `/rest-comanda/kds?station_id=${cocina.id}`)).json.data;
    expect(kds.length).toBe(2);
    // Lo que se confirma después en un tiempo ya marchado sale directo.
    await add({ product_id: "p_flan", curso: 2 });
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    expect((await api.call("GET", `/rest-comanda/kds?station_id=${cocina.id}`)).json.data.length).toBe(3);
  });

  test("avanzar por línea con marcas de hora; expeditor entrega lo listo; tiempos por estación", async () => {
    const { api, check, add } = await setup();
    const l = (await add({ product_id: "p_taco" })).json.data;
    await add({ product_id: "p_agua" });
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    expect((await api.call("POST", `/rest-comanda/linea/${l.id}/avanzar`)).json.data).toMatchObject({ estado_linea: "en_preparacion", preparacion_en: expect.any(String) });
    expect((await api.call("POST", `/rest-comanda/linea/${l.id}/avanzar`)).json.data).toMatchObject({ estado_linea: "listo", listo_en: expect.any(String) });
    let exp = (await api.call("GET", "/rest-comanda/expeditor")).json.data[0];
    expect(exp).toMatchObject({ listos: 1, pendientes: 1, listo_para_servir: false });
    expect(exp.estaciones).toContain("Cocina 1/1");
    const pg = await page(api, "restaurante.expeditor");
    const [entregar] = nodes(pg, "restaurante-expeditor-entregar");
    expect((await click(api, entregar!)).json.data).toMatchObject({ entregadas: 1 });
    expect((await api.call("POST", `/rest-comanda/${check.id}/entregar-listos`)).status).toBe(409);
    expect((await api.call("POST", `/rest-comanda/linea/${l.id}/avanzar`)).status).toBe(409);
    const t = (await api.call("GET", "/rest-comanda/kds/tiempos")).json.data;
    expect(t[0]).toMatchObject({ estacion: "Cocina", platillos: 1 });
    exp = (await api.call("GET", "/rest-comanda/expeditor")).json.data[0];
    expect(exp).toMatchObject({ entregados: 1, pendientes: 1 });
  });

  test("página de cocina: tickets por cuenta con botón por línea y filtro por estación; todo el día agrupa", async () => {
    const { api, check, barra, t2, add } = await setup();
    await add({ product_id: "p_taco", cantidad: 2 });
    await add({ product_id: "p_agua" });
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    const other = (await api.call("POST", "/rest-check/open", { table_id: t2.id })).json.data;
    await add({ product_id: "p_taco" }, other.id);
    await api.call("POST", `/rest-check/${other.id}/confirm`);
    let pg = await page(api, "restaurante.kds");
    expect(nodes(pg, "restaurante-kds-ticket").length).toBe(2);
    const btns = nodes(pg, "restaurante-kds-avanzar");
    expect(btns.length).toBe(3);
    expect(btns.every((b) => b.text === "Empezar")).toBe(true);
    await click(api, btns[0]!);
    pg = await page(api, "restaurante.kds", `?station_id=${barra.id}`);
    expect(nodes(pg, "restaurante-kds-linea").length).toBe(1);
    // UX v2 (#512): la lista completa va en su pestaña «Lista» (?vista=lista), no debajo de los tickets.
    expect(nodes(pg, "restaurante-kds-lista").length).toBe(0);
    const lista = await page(api, "restaurante.kds", `?station_id=${barra.id}&vista=lista`);
    expect(nodes(lista, "restaurante-kds-lista")[0]!.props!.source).toContain(`station_id=${barra.id}`);
    const all = (await api.call("GET", "/rest-comanda/kds/todo-el-dia")).json.data;
    expect(all.find((r: any) => r.producto === "Tacos al pastor")).toMatchObject({ por_hacer: 3, cuentas: 2 });
    const td = await page(api, "restaurante.todo-el-dia");
    expect(nodes(td, "restaurante-todo-el-dia-lista")[0]!.component).toBe("nox.view-list");
  });

  test("línea cancelada: aviso CANCELADO en cocina con botón Enterado", async () => {
    const { api, check, add } = await setup();
    const l = (await add({ product_id: "p_taco" })).json.data;
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    await api.call("PUT", "/rest-settings/values", { values: { cancelar_requiere_permiso: "nunca" } });
    const c = await api.call("POST", `/rest-check-line/${l.id}/cancel`, { motivo: "se equivocó", autorizo: "gerente" });
    expect(c.status).toBe(200);
    const pg = await page(api, "restaurante.kds");
    const [ok] = nodes(pg, "restaurante-kds-descartar");
    expect((await click(api, ok!)).status).toBe(200);
    expect(nodes(await page(api, "restaurante.kds"), "restaurante-kds-linea").length).toBe(0);
  });
});

describe("acciones de botones y formularios", () => {
  test("van relativas a la app (el lanzador antepone /m/subject-restaurante) y existen", async () => {
    const { api, check, add } = await setup();
    await add({ product_id: "p_taco" });
    const found: string[] = [];
    const walk = (n: Node) => {
      if ((n.component === "nox.button" || n.component === "nox.form") && n.props?.action) found.push(String(n.props.action));
      if (n.component === "nox.catalog-grid") for (const it of n.props?.items ?? []) if (it.action) found.push(String(it.action));
      (n.children ?? []).forEach(walk);
    };
    for (const [id, q] of [["restaurante.cuenta", `?id=${check.id}`], ["restaurante.cuenta", `?id=${check.id}&tab=borrador`], ["restaurante.menu-tactil", `?id=${check.id}`], ["restaurante.cuenta", ""], ["restaurante.kds", ""], ["restaurante.expeditor", ""], ["restaurante.rest-settings", ""], ["restaurante.cortes-caja", ""]] as const) {
      const r = await api.call("GET", `/pages/${id}${q}`);
      if (r.status === 200) walk(r.json.page);
    }
    expect(found.length).toBeGreaterThan(5);
    for (const a of found) expect(a.startsWith("api://m/")).toBe(false);
  });
});
