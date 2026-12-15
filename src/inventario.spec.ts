import { describe, expect, test } from "bun:test";
import { make_api, seed_floor } from "./test-kit.ts";
import { set_stock_sink } from "./domain/recipes.ts";

const sleep = (ms = 4) => new Promise((r) => setTimeout(r, ms));

async function setup() {
  const api = make_api();
  const { t1 } = await seed_floor(api);
  await api.call("PUT", "/rest-settings/values", { values: { recetas_descuentan: true } });
  await api.call("PUT", "/rest-recipe/platillo/p_taco", {
    rendimiento: 2,
    lineas: [
      { insumo_product_id: "i_carne", insumo_name: "Carne", cantidad: 300, unidad: "g", costo_unitario_cents: 20 },
      { insumo_product_id: "i_tortilla", insumo_name: "Tortilla", cantidad: 10, unidad: "pza", costo_unitario_cents: 150 },
    ],
  });
  return { api, t1 };
}

async function vender(api: any, table_id: string, cantidad: number) {
  const check = (await api.call("POST", "/rest-check/open", { table_id })).json.data;
  await api.call("POST", "/rest-check-line", { check_id: check.id, product_id: "p_taco", product_name: "Tacos", cantidad, precio_cents: 8500 });
  await api.call("POST", `/rest-check/${check.id}/confirm`);
  await api.call("POST", `/rest-check/${check.id}/state`, { estado: "por_cobrar" });
  await api.call("POST", `/rest-check/${check.id}/state`, { estado: "pagada" });
}

describe("inventario teórico vs físico", () => {
  test("teórico = entradas − consumo de recetas − mermas; el conteo mide la diferencia en dinero", async () => {
    const { api, t1 } = await setup();
    set_stock_sink(async () => {});
    try {
      await api.call("POST", "/rest-inventario/entradas", { tipo: "inicial", insumo_product_id: "i_carne", insumo_name: "Carne", cantidad: 5000, unidad: "g" });
      await api.call("POST", "/rest-inventario/entradas", { tipo: "compra", insumo_product_id: "i_tortilla", insumo_name: "Tortilla", cantidad: 200, unidad: "pza", costo_unitario_cents: 150 });
      await vender(api, t1.id, 4); // 4/2 × 300 = 600 g carne; 20 tortillas
      await api.call("POST", "/rest-merma", { product_id: "i_carne", product_name: "Carne", cantidad: 100, unidad: "g", motivo: "caducado" });
      const live = (await api.call("GET", "/rest-inventario/teorico")).json.data;
      const carne = live.insumos.find((i: any) => i.insumo_product_id === "i_carne");
      expect(carne).toMatchObject({ entradas: 5000, consumo: 600, mermas: 100, teorico: 4300 });
      expect(live.insumos.find((i: any) => i.insumo_product_id === "i_tortilla")).toMatchObject({ teorico: 180, costo_unitario_cents: 150 });

      const c = (await api.call("POST", "/rest-inventario/conteos", { ciego: true })).json.data;
      expect((await api.call("POST", "/rest-inventario/conteos", {})).json.error).toBe("conteo_abierto");
      const put = await api.call("PUT", `/rest-inventario/conteos/${c.id}/lineas`, { lineas: [{ insumo_product_id: "i_carne", fisico: 4200 }, { insumo_product_id: "i_tortilla", fisico: 185 }] });
      // conteo ciego: el que cuenta no ve el teórico
      expect(put.json.data.lineas[0].teorico).toBeUndefined();
      const closed = (await api.call("POST", `/rest-inventario/conteos/${c.id}/cerrar`)).json.data;
      expect(closed.estado).toBe("cerrado");
      const l = (id: string) => closed.lineas.find((x: any) => x.insumo_product_id === id);
      expect(l("i_carne")).toMatchObject({ teorico: 4300, fisico: 4200, diferencia: -100, valor_diferencia_cents: -2000 });
      expect(l("i_tortilla")).toMatchObject({ teorico: 180, fisico: 185, diferencia: 5, valor_diferencia_cents: 750 });
      expect(closed.resumen).toMatchObject({ faltante_cents: 2000, sobrante_cents: 750, neto_cents: -1250 });
      expect((await api.call("PUT", `/rest-inventario/conteos/${c.id}/lineas`, { lineas: [{ insumo_product_id: "i_carne", fisico: 1 }] })).json.error).toBe("conteo_cerrado");
    } finally {
      set_stock_sink(null);
    }
  });

  test("el siguiente conteo parte del físico anterior y solo cuenta movimientos posteriores", async () => {
    const { api, t1 } = await setup();
    set_stock_sink(async () => {});
    try {
      await api.call("POST", "/rest-inventario/entradas", { tipo: "inicial", insumo_product_id: "i_carne", cantidad: 1000, unidad: "g" });
      const c1 = (await api.call("POST", "/rest-inventario/conteos", { ciego: false })).json.data;
      await api.call("PUT", `/rest-inventario/conteos/${c1.id}/lineas`, { lineas: [{ insumo_product_id: "i_carne", fisico: 900 }] });
      // no ciego: se ve el teórico mientras se cuenta
      expect((await api.call("GET", `/rest-inventario/conteos/${c1.id}`)).json.data.lineas[0]).toMatchObject({ teorico: 1000, diferencia: -100 });
      await api.call("POST", `/rest-inventario/conteos/${c1.id}/cerrar`);
      await sleep();
      await api.call("POST", "/rest-inventario/entradas", { tipo: "compra", insumo_product_id: "i_carne", cantidad: 500, unidad: "g" });
      await vender(api, t1.id, 2); // 300 g
      const live = (await api.call("GET", "/rest-inventario/teorico")).json.data;
      expect(live.insumos.find((i: any) => i.insumo_product_id === "i_carne")).toMatchObject({ base: 900, entradas: 500, consumo: 300, teorico: 1100 });
      const c2 = (await api.call("POST", "/rest-inventario/conteos", {})).json.data;
      expect(c2.desde).toBe((await api.call("GET", `/rest-inventario/conteos/${c1.id}`)).json.data.cerrado_en);
      await api.call("PUT", `/rest-inventario/conteos/${c2.id}/lineas`, { lineas: [{ insumo_product_id: "i_carne", fisico: 1100 }] });
      const closed = (await api.call("POST", `/rest-inventario/conteos/${c2.id}/cerrar`)).json.data;
      expect(closed.lineas.find((x: any) => x.insumo_product_id === "i_carne")).toMatchObject({ diferencia: 0 });
      // la tortilla se movió pero nadie la contó: queda listada
      expect(closed.resumen.sin_contar).toEqual(["i_tortilla"]);
    } finally {
      set_stock_sink(null);
    }
  });

  test("valida entradas, líneas y cierre", async () => {
    const { api } = await setup();
    const ent = (b: object) => api.call("POST", "/rest-inventario/entradas", { insumo_product_id: "i_x", cantidad: 1, ...b });
    expect((await ent({ cantidad: 0 })).json.error).toBe("cantidad_invalida");
    expect((await ent({ cantidad: -5 })).json.error).toBe("cantidad_invalida");
    expect((await ent({ cantidad: -5, tipo: "ajuste" })).status).toBe(201);
    expect((await ent({ tipo: "robo" })).json.error).toBe("tipo_invalido");
    const c = (await api.call("POST", "/rest-inventario/conteos", {})).json.data;
    expect((await api.call("POST", `/rest-inventario/conteos/${c.id}/cerrar`)).json.error).toBe("sin_lineas");
    expect((await api.call("PUT", `/rest-inventario/conteos/${c.id}/lineas`, { lineas: [{ insumo_product_id: "i_x", fisico: -1 }] })).json.error).toBe("fisico_invalido");
    expect((await api.call("GET", "/rest-inventario/conteos/nope")).status).toBe(404);
  });
});
