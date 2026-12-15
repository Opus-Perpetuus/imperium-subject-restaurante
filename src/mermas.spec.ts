import { describe, expect, test } from "bun:test";
import { make_api } from "./test-kit.ts";
import { set_stock_sink } from "./domain/recipes.ts";

const receta = (api: any) =>
  api.call("PUT", "/rest-recipe/platillo/p_taco", {
    name: "Tacos al pastor",
    rendimiento: 2,
    lineas: [
      { insumo_product_id: "i_carne", insumo_name: "Carne al pastor", cantidad: 300, unidad: "g", costo_unitario_cents: 20, merma_pct: 10 },
      { insumo_product_id: "i_tortilla", insumo_name: "Tortilla", cantidad: 10, unidad: "pza", costo_unitario_cents: 150 },
    ],
  });

describe("mermas", () => {
  test("registra la merma de un insumo con costo, folio y salida a Almacén", async () => {
    const api = make_api();
    await receta(api);
    const sent: any[] = [];
    set_stock_sink(async (m) => void sent.push(m));
    try {
      const r = await api.call("POST", "/rest-merma", { product_id: "i_carne", product_name: "Carne al pastor", cantidad: 500, unidad: "g", motivo: "caducado" });
      expect(r.status).toBe(201);
      expect(r.json.data.folio).toMatch(/^MER-/);
      expect(r.json.data.estado).toBe("aplicado");
      // sin costo explícito toma el de la receta: 500 g × 20 ¢
      expect(r.json.data.costo_cents).toBe(10000);
      expect(sent.length).toBe(1);
      expect(sent[0]).toMatchObject({ insumo_product_id: "i_carne", cantidad: 500, unidad: "g" });
      expect(sent[0].check_id).toBe(`merma:${r.json.data.id}`);
    } finally {
      set_stock_sink(null);
    }
  });

  test("la merma de un platillo se expande a los insumos de su receta (con su merma de proceso)", async () => {
    const api = make_api();
    await receta(api);
    const sent: any[] = [];
    set_stock_sink(async (m) => void sent.push(m));
    try {
      const r = await api.call("POST", "/rest-merma", { product_id: "p_taco", product_name: "Tacos al pastor", es_platillo: true, cantidad: 2, motivo: "error_cocina" });
      expect(r.status).toBe(201);
      // 2 porciones de una receta que rinde 2: carne 300×1.1 = 330 g; tortilla 10
      expect(sent.map((s) => [s.insumo_product_id, s.cantidad])).toEqual([["i_carne", 330], ["i_tortilla", 10]]);
      expect(r.json.data.costo_cents).toBe(330 * 20 + 10 * 150);
      const sin = await api.call("POST", "/rest-merma", { product_id: "p_flan", es_platillo: true, cantidad: 1, motivo: "quemado" });
      expect(sin.json.error).toBe("sin_receta");
    } finally {
      set_stock_sink(null);
    }
  });

  test("valida cantidad, motivo y nota obligatoria en «otro» y robo", async () => {
    const api = make_api();
    const post = (b: object) => api.call("POST", "/rest-merma", { product_id: "i_x", cantidad: 1, motivo: "caducado", ...b });
    expect((await post({ cantidad: 0 })).json.error).toBe("cantidad_invalida");
    expect((await post({ motivo: "inventado" })).json.error).toBe("motivo_invalido");
    expect((await post({ motivo: "otro" })).json.error).toBe("nota_requerida");
    expect((await post({ motivo: "robo_extravio", notas: " " })).json.error).toBe("nota_requerida");
    expect((await post({ motivo: "otro", notas: "se cayó la charola" })).status).toBe(201);
    expect((await post({ costo_unitario_cents: -1 })).json.error).toBe("costo_invalido");
    expect((await api.call("GET", "/rest-merma/motivos")).json.data).toContain("caducado");
  });

  test("si Almacén falla queda en error y el reintento aplica solo lo pendiente (sin duplicar)", async () => {
    const api = make_api();
    await receta(api);
    let down_after = 1; // el primer insumo pasa, el segundo falla
    const sent: string[] = [];
    set_stock_sink(async (m) => {
      if (sent.length >= down_after) throw new Error("almacén caído");
      sent.push(m.insumo_product_id);
    });
    try {
      const r = await api.call("POST", "/rest-merma", { product_id: "p_taco", es_platillo: true, cantidad: 2, motivo: "sobreproduccion" });
      expect(r.status).toBe(201);
      expect(r.json.data.estado).toBe("error");
      expect(r.json.data.error).toBe("almacén caído");
      down_after = 99;
      expect((await api.call("POST", "/rest-merma/reintentar")).json.data).toEqual({ intentados: 1, aplicados: 1 });
      expect(sent).toEqual(["i_carne", "i_tortilla"]);
      expect((await api.call("POST", "/rest-merma/reintentar")).json.data).toEqual({ intentados: 0, aplicados: 0 });
    } finally {
      set_stock_sink(null);
    }
  });

  test("sin Almacén conectado queda pendiente; el resumen agrupa por motivo e insumo", async () => {
    const api = make_api();
    set_stock_sink(null);
    await api.call("POST", "/rest-merma", { product_id: "i_carne", product_name: "Carne", cantidad: 100, unidad: "g", motivo: "caducado", costo_unitario_cents: 20 });
    await api.call("POST", "/rest-merma", { product_id: "i_carne", product_name: "Carne", cantidad: 50, unidad: "g", motivo: "quemado", costo_unitario_cents: 20 });
    await api.call("POST", "/rest-merma", { product_id: "i_leche", product_name: "Leche", cantidad: 2, unidad: "l", motivo: "caducado", costo_unitario_cents: 3000 });
    const list = (await api.call("GET", "/rest-merma")).json;
    expect(list.total_elementos).toBe(3);
    expect(list.data.every((r: any) => r.estado === "pendiente")).toBe(true);
    const sum = (await api.call("GET", "/rest-merma/resumen")).json.data;
    expect(sum.registros).toBe(3);
    expect(sum.costo_total_cents).toBe(2000 + 1000 + 6000);
    expect(sum.por_motivo[0]).toEqual({ motivo: "caducado", registros: 2, costo_cents: 8000 });
    expect(sum.por_insumo.find((i: any) => i.insumo_product_id === "i_carne")).toMatchObject({ cantidad: 150, costo_cents: 3000 });
    expect((await api.call("GET", "/rest-merma?motivo=quemado")).json.total_elementos).toBe(1);
  });
});
