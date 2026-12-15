import { describe, expect, test } from "bun:test";
import { make_api, seed_floor } from "./test-kit.ts";
import { set_stock_sink } from "./domain/recipes.ts";

async function setup(recetas = true) {
  const api = make_api();
  const { t1 } = await seed_floor(api);
  if (recetas) await api.call("PUT", "/rest-settings/values", { values: { recetas_descuentan: true } });
  const check = (await api.call("POST", "/rest-check/open", { table_id: t1.id })).json.data;
  const taco = { product_id: "p_taco", product_name: "Tacos al pastor", precio_cents: 8500 };
  return { api, check, taco };
}
const receta = (api: any, body: unknown = {}) =>
  api.call("PUT", "/rest-recipe/platillo/p_taco", {
    name: "Tacos al pastor",
    rendimiento: 2,
    lineas: [
      { insumo_product_id: "i_carne", insumo_name: "Carne al pastor", cantidad: 300, unidad: "g", costo_unitario_cents: 20, merma_pct: 10 },
      { insumo_product_id: "i_tortilla", insumo_name: "Tortilla", cantidad: 10, unidad: "pza", costo_unitario_cents: 150 },
    ],
    ...(body as object),
  });

describe("recetas: costo por porción", () => {
  test("guarda la receta con sus insumos y calcula costo y margen (merma incluida)", async () => {
    const { api } = await setup();
    const r = await receta(api);
    expect(r.status).toBe(200);
    // carne 300×1.1×20 = 6600 + tortilla 10×150 = 1500 → 8100; por porción (rinde 2) = 4050
    expect(r.json.data.costo_receta_cents).toBe(8100);
    expect(r.json.data.costo_porcion_cents).toBe(4050);
    expect(r.json.data.lineas.length).toBe(2);
    const g = await api.call("GET", "/rest-recipe/platillo/p_taco?precio_cents=8500");
    expect(g.json.data).toMatchObject({ costo_porcion_cents: 4050, margen_cents: 4450, margen_pct: 52.4 });
  });

  test("guardar otra vez reemplaza las líneas (sin duplicar) y valida", async () => {
    const { api } = await setup();
    await receta(api);
    const r = await receta(api, { lineas: [{ insumo_product_id: "i_carne", cantidad: 100, costo_unitario_cents: 20 }] });
    expect(r.json.data.lineas.length).toBe(1);
    expect((await api.call("GET", "/rest-recipe-line")).json.data.length).toBe(1);
    expect((await receta(api, { lineas: [{ insumo_product_id: "i_x", cantidad: 0 }] })).json.error).toBe("cantidad_invalida");
    expect((await receta(api, { lineas: [{ insumo_product_id: "i_x", cantidad: 1 }, { insumo_product_id: "i_x", cantidad: 1 }] })).json.error).toBe("insumo_repetido");
    expect((await receta(api, { rendimiento: 0 })).json.error).toBe("rendimiento_invalido");
  });
});

describe("recetas: descuento al cobrar", () => {
  test("el consumo suma platillos × receta ÷ rendimiento y omite borradores y cancelados", async () => {
    const { api, check, taco } = await setup();
    await receta(api);
    await api.call("POST", "/rest-check-line", { check_id: check.id, ...taco, cantidad: 4 });
    const cancel = (await api.call("POST", "/rest-check-line", { check_id: check.id, ...taco, cantidad: 2 })).json.data;
    await api.call("POST", "/rest-check-line", { check_id: check.id, product_id: "p_flan", product_name: "Flan", cantidad: 1, precio_cents: 4500 });
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    await api.call("POST", `/rest-check-line/${cancel.id}/cancel`, { motivo: "error", autorizo: "gerente" });
    await api.call("POST", "/rest-check-line", { check_id: check.id, ...taco, cantidad: 9 }); // borrador: no cuenta
    const c = (await api.call("GET", `/rest-recipe/cuenta/${check.id}/consumo`)).json.data;
    const carne = c.insumos.find((i: any) => i.insumo_product_id === "i_carne");
    expect(carne.cantidad).toBe(660); // 4/2 × 300 × 1.1
    expect(c.insumos.find((i: any) => i.insumo_product_id === "i_tortilla").cantidad).toBe(20);
    expect(c.sin_receta).toEqual(["Flan"]);
  });

  test("al pasar a pagada se manda a Almacén una sola vez; reintentar no duplica", async () => {
    const { api, check, taco } = await setup();
    await receta(api);
    const sent: any[] = [];
    set_stock_sink(async (m) => void sent.push(m));
    try {
      await api.call("POST", "/rest-check-line", { check_id: check.id, ...taco, cantidad: 2 });
      await api.call("POST", `/rest-check/${check.id}/confirm`);
      await api.call("POST", `/rest-check/${check.id}/state`, { estado: "por_cobrar" });
      expect((await api.call("GET", "/rest-recipe/consumos")).json.data.length).toBe(0);
      await api.call("POST", `/rest-check/${check.id}/state`, { estado: "pagada" });
      expect(sent.map((s) => [s.insumo_product_id, s.cantidad])).toEqual([["i_carne", 330], ["i_tortilla", 10]]);
      const rows = (await api.call("GET", "/rest-recipe/consumos")).json.data;
      expect(rows.map((r: any) => r.estado)).toEqual(["aplicado", "aplicado"]);
      await api.call("POST", `/rest-recipe/cuenta/${check.id}/descontar`);
      expect((await api.call("POST", "/rest-recipe/consumos/reintentar")).json.data).toEqual({ intentados: 0, aplicados: 0 });
      expect(sent.length).toBe(2);
      const aud = (await api.call("GET", `/rest-check/${check.id}/audit`)).json.data.filter((a: any) => a.accion === "consumo");
      expect(aud.length).toBe(1);
    } finally {
      set_stock_sink(null);
    }
  });

  test("si Almacén falla el cobro sigue y queda en error; el reintento lo aplica", async () => {
    const { api, check, taco } = await setup();
    await receta(api);
    let down = true;
    const sent: string[] = [];
    set_stock_sink(async (m) => {
      if (down) throw new Error("almacén caído");
      sent.push(m.insumo_product_id);
    });
    try {
      await api.call("POST", "/rest-check-line", { check_id: check.id, ...taco, cantidad: 2 });
      await api.call("POST", `/rest-check/${check.id}/confirm`);
      await api.call("POST", `/rest-check/${check.id}/state`, { estado: "por_cobrar" });
      const paid = await api.call("POST", `/rest-check/${check.id}/state`, { estado: "pagada" });
      expect(paid.status).toBe(200);
      expect((await api.call("GET", "/rest-recipe/consumos?estado=error")).json.data[0].error).toBe("almacén caído");
      down = false;
      expect((await api.call("POST", "/rest-recipe/consumos/reintentar")).json.data).toEqual({ intentados: 2, aplicados: 2 });
      expect(sent).toEqual(["i_carne", "i_tortilla"]);
    } finally {
      set_stock_sink(null);
    }
  });

  test("con el ajuste apagado (por defecto) no descuenta nada", async () => {
    const { api, check, taco } = await setup(false);
    await receta(api);
    await api.call("POST", "/rest-check-line", { check_id: check.id, ...taco, cantidad: 2 });
    await api.call("POST", `/rest-check/${check.id}/confirm`);
    await api.call("POST", `/rest-check/${check.id}/state`, { estado: "por_cobrar" });
    await api.call("POST", `/rest-check/${check.id}/state`, { estado: "pagada" });
    expect((await api.call("GET", "/rest-recipe/consumos")).json.data.length).toBe(0);
  });
});
