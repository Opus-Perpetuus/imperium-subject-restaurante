import { describe, expect, test } from "bun:test";
import { make_api, seed_floor } from "./test-kit.ts";

async function setup() {
  const api = make_api();
  const { t1 } = await seed_floor(api);
  const cocina = (await api.call("POST", "/rest-station", { name: "Cocina", pantalla: true })).json.data;
  const barra = (await api.call("POST", "/rest-station", { name: "Barra" })).json.data;
  await api.call("PUT", "/rest-settings/values", { values: { cocina_usa_sistema: "kds" } });
  const check = (await api.call("POST", "/rest-check/open", { table_id: t1.id, waiters: [{ employee_id: "e1", employee_name: "Ana" }] })).json.data;
  const add = async (product_id: string, name: string, station_id: string, extra: Record<string, unknown> = {}) =>
    (await api.call("POST", "/rest-check-line", { check_id: check.id, product_id, product_name: name, cantidad: 2, precio_cents: 5000, station_id, ...extra })).json.data;
  return { api, check, cocina, barra, add };
}
const print = (api: any, id: string, station_id: string) => api.call("POST", `/rest-comanda/${id}/imprimir`, { station_id });

describe("menú táctil", () => {
  test("categorías con color e imagen y platillos", async () => {
    const api = make_api();
    const r = await api.call("GET", "/rest-comanda/menu");
    expect(r.status).toBe(200);
    expect(r.json.data.map((c: any) => c.nombre)).toEqual(["Bebidas", "Postres", "Tacos"]);
    expect(r.json.data[0].color).toMatch(/^#[0-9a-f]{6}$/);
    expect(r.json.data[2].platillos[0].name).toBe("Tacos al pastor");
  });
});

describe("comanda única: confirmar no imprime; imprimir es manual con marcas", () => {
  test("confirmar no deja renglón de impresión; imprimir marca NUEVO y registra quién y cuándo", async () => {
    const { api, check, cocina, add } = await setup();
    await add("p_taco", "Tacos", cocina.id, { notas: "sin cebolla" });
    expect((await api.call("POST", `/rest-check/${check.id}/confirm`)).status).toBe(200);
    expect((await api.call("GET", "/rest-print-log")).json.data.length).toBe(0);
    const p = await print(api, check.id, cocina.id);
    expect(p.status).toBe(200);
    expect(p.json.data.lineas).toMatchObject([{ producto: "Tacos", cantidad: 2, marca: "NUEVO", notas: "sin cebolla" }]);
    expect(p.json.data.reimpresion).toBe(false);
    expect(p.json.data.texto).not.toContain("$");
    expect((await api.call("GET", "/rest-print-log")).json.data.length).toBe(1);
    const log = (await api.call("GET", `/rest-check/${check.id}/audit`)).json.data.find((a: any) => a.accion === "imprimir" && !a.line_id);
    expect(log.despues).toMatchObject({ nuevos: 1, reimpresion: false });
    expect(log.ocurrio_en).toBeTruthy();
  });

  test("después de imprimir: agregar = NUEVO, cambiar = CAMBIO, cancelar = CANCELADO; luego queda limpio", async () => {
    const { api, check, cocina, add } = await setup();
    const taco = await add("p_taco", "Tacos", cocina.id);
    const quesa = await add("p_ques", "Quesadilla", cocina.id);
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    await print(api, check.id, cocina.id);
    await add("p_flan", "Flan", cocina.id);
    await api.call("PATCH", `/rest-check-line/${taco.id}`, { cantidad: 4 });
    const c = await api.call("POST", `/rest-check-line/${quesa.id}/cancel`, { motivo: "cliente cambió", autorizo: "gerente" });
    expect(c.status).toBe(200);
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    const pv = await api.call("GET", `/rest-comanda/${check.id}/vista-previa?station_id=${cocina.id}`);
    const marks = Object.fromEntries(pv.json.data.lineas.map((l: any) => [l.producto, l.marca]));
    expect(marks).toEqual({ Tacos: "CAMBIO", Quesadilla: "CANCELADO", Flan: "NUEVO" });
    expect(pv.json.data.lineas.find((l: any) => l.producto === "Tacos").cantidad_anterior).toBe(2);
    expect((await api.call("GET", "/rest-print-log")).json.data.length).toBe(1); // la vista previa no imprime
    const p = await print(api, check.id, cocina.id);
    expect(p.json.data.reimpresion).toBe(true);
    expect(p.json.data.texto).toContain("[CANCELADO]");
    const again = await print(api, check.id, cocina.id);
    expect(again.json.data.hay_marcas).toBe(false);
    expect(again.json.data.lineas.map((l: any) => l.producto)).toEqual(["Tacos", "Flan"]);
    expect(again.json.data.lineas.every((l: any) => l.marca === null)).toBe(true);
  });

  test("cada estación lleva su propia marca; sin platillos no hay qué imprimir", async () => {
    const { api, check, cocina, barra, add } = await setup();
    await add("p_taco", "Tacos", cocina.id);
    await add("p_agua", "Horchata", barra.id);
    expect((await print(api, check.id, cocina.id)).json.error).toBe("nada_que_imprimir"); // aún es borrador
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    await print(api, check.id, cocina.id);
    const st = (await api.call("GET", `/rest-comanda/${check.id}/estaciones`)).json.data;
    expect(st.find((s: any) => s.estacion === "Cocina")).toMatchObject({ pendientes: 0, reimpresion: true });
    expect(st.find((s: any) => s.estacion === "Barra")).toMatchObject({ pendientes: 1, reimpresion: false });
    expect((await print(api, check.id, barra.id)).json.data.lineas[0].marca).toBe("NUEVO");
  });

  test("bitácora por línea: crea, modifica, imprime, cancela con usuario y hora", async () => {
    const { api, check, cocina, add } = await setup();
    const l = await add("p_taco", "Tacos", cocina.id);
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    await print(api, check.id, cocina.id);
    await api.call("PATCH", `/rest-check-line/${l.id}`, { notas: "extra salsa" });
    await api.call("POST", `/rest-check-line/${l.id}/cancel`, { motivo: "error", autorizo: "gerente" });
    const b = (await api.call("GET", `/rest-comanda/linea/${l.id}/bitacora`)).json.data;
    expect(b.map((r: any) => r.accion)).toEqual(["agregar", "imprimir", "modificar", "cancelar"]);
    expect(b.every((r: any) => r.ocurrio_en)).toBe(true);
    expect(b[3]).toMatchObject({ motivo: "error", autorizo: "gerente" });
  });
});

describe("KDS básico", () => {
  test("ve lo confirmado por estación, cambia el estado por línea y avisa CAMBIO/CANCELADO", async () => {
    const { api, check, cocina, barra, add } = await setup();
    const taco = await add("p_taco", "Tacos", cocina.id);
    await add("p_agua", "Horchata", barra.id);
    expect((await api.call("GET", "/rest-comanda/kds")).json.total).toBe(0); // borrador no se ve
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    const k = await api.call("GET", `/rest-comanda/kds?station_id=${cocina.id}`);
    expect(k.json.data.map((r: any) => r.producto)).toEqual(["Tacos"]);
    expect(k.json.data[0]).toMatchObject({ mesa: "1", estado_linea: "pendiente", aviso: "" });
    await api.call("POST", `/rest-check-line/${taco.id}/state`, { estado: "en_preparacion" });
    await api.call("PATCH", `/rest-check-line/${taco.id}`, { cantidad: 3 });
    expect((await api.call("GET", `/rest-comanda/kds?station_id=${cocina.id}`)).json.data[0]).toMatchObject({ estado_linea: "en_preparacion", aviso: "CAMBIO", cantidad: 3 });
    await api.call("POST", `/rest-check-line/${taco.id}/cancel`, { motivo: "x", autorizo: "g" });
    const c = (await api.call("GET", `/rest-comanda/kds?station_id=${cocina.id}`)).json.data[0];
    expect(c.aviso).toBe("CANCELADO");
    await api.call("POST", `/rest-comanda/kds/${c.id}/descartar`);
    expect((await api.call("GET", `/rest-comanda/kds?station_id=${cocina.id}`)).json.total).toBe(0);
  });

  test("cocina «solo papel» no usa pantalla", async () => {
    const { api, check, cocina, add } = await setup();
    await add("p_taco", "Tacos", cocina.id);
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    expect((await api.call("GET", "/rest-comanda/kds")).json.total).toBe(1);
    await api.call("PUT", "/rest-settings/values", { values: { cocina_usa_sistema: "papel" } });
    expect((await api.call("GET", "/rest-comanda/kds")).json.total).toBe(0);
  });

  test("páginas: Tomar pedido y Cocina y barra existen en el menú", async () => {
    const api = make_api();
    const m = JSON.stringify((await api.call("GET", "/manifest")).json);
    expect(m).toContain("restaurante.menu-tactil");
    expect(m).toContain("restaurante.kds");
  });
});
