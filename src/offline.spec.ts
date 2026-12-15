import { describe, expect, test } from "bun:test";
import { make_api, seed_floor } from "./test-kit.ts";

async function setup(offline = true) {
  const api = make_api();
  const floor = await seed_floor(api);
  if (offline) await api.call("PUT", "/rest-settings/values", { values: { offline: true } });
  return { api, ...floor };
}
const sync = (api: any, ops: unknown[], device_id = "tablet-1") => api.call("POST", "/rest-offline/sync", { device_id, ops });

describe("modo sin conexión", () => {
  test("apagado por defecto: el lote se rechaza", async () => {
    const { api } = await setup(false);
    const r = await sync(api, []);
    expect(r.status).toBe(403);
    expect(r.json.error).toBe("offline_apagado");
  });

  test("copia local: ajustes, menú, mesas, estaciones y cuentas abiertas", async () => {
    const { api, t1 } = await setup();
    await api.call("POST", "/rest-check/open", { table_id: t1.id });
    const s = (await api.call("GET", "/rest-offline/snapshot")).json.data;
    expect(s.ajustes.offline).toBe(true);
    expect(s.menu.map((c: any) => c.nombre)).toEqual(["Bebidas", "Postres", "Tacos"]);
    expect(s.mesas.length).toBe(3);
    expect(s.cuentas_abiertas.length).toBe(1);
    expect(Date.parse(s.generado_en)).toBeGreaterThan(0);
  });

  test("lote en orden con referencias locales: abre, agrega, confirma y cobra una cuenta creada sin red", async () => {
    const { api, t2 } = await setup();
    const r = await sync(api, [
      { op_id: "d1-1", tipo: "open_check", ref: "c1", folio_local: "T1-0001", hecho_en: "2026-12-15T09:00:00-06:00", payload: { table_id: t2.id, waiters: [{ employee_id: "e1", employee_name: "Ana" }] } },
      { op_id: "d1-2", tipo: "add_line", ref: "l1", payload: { check_ref: "c1", product_id: "p_taco", product_name: "Tacos", cantidad: 2, precio_cents: 8500 } },
      { op_id: "d1-3", tipo: "update_line", payload: { line_ref: "l1", cantidad: 3 } },
      { op_id: "d1-4", tipo: "confirm", payload: { check_ref: "c1" } },
      { op_id: "d1-5", tipo: "set_account_state", payload: { check_ref: "c1", estado: "por_cobrar" } },
    ]);
    expect(r.status).toBe(200);
    expect(r.json.data).toMatchObject({ aplicadas: 5, duplicadas: 0, errores: 0 });
    const check_id = r.json.data.resultados[0].resultado.check_id;
    const d = (await api.call("GET", `/rest-check/${check_id}/detail`)).json.data;
    expect(d.estado_cuenta).toBe("por_cobrar");
    expect(d.subtotal_cents).toBe(25500);
    const aud = (await api.call("GET", `/rest-check/${check_id}/audit`)).json.data.filter((a: any) => a.accion === "offline");
    expect(aud.length).toBe(5);
    expect(aud[0].despues).toMatchObject({ device_id: "tablet-1", folio_local: "T1-0001", hecho_en: "2026-12-15T09:00:00-06:00" });
  });

  test("idempotente: reenviar el mismo lote no duplica nada", async () => {
    const { api, t1 } = await setup();
    const ops = [
      { op_id: "a", tipo: "open_check", ref: "c", payload: { table_id: t1.id } },
      { op_id: "b", tipo: "add_line", payload: { check_ref: "c", product_id: "p_flan", product_name: "Flan", cantidad: 1, precio_cents: 4500 } },
    ];
    const first = (await sync(api, ops)).json.data;
    const again = (await sync(api, ops)).json.data;
    expect(again).toMatchObject({ aplicadas: 0, duplicadas: 2, errores: 0 });
    expect(again.resultados[0].resultado.check_id).toBe(first.resultados[0].resultado.check_id);
    expect((await api.call("GET", "/rest-check")).json.data.length).toBe(1);
    expect((await api.call("GET", "/rest-check-line")).json.data.length).toBe(1);
  });

  test("las referencias se resuelven entre lotes y solo dentro del mismo dispositivo", async () => {
    const { api, t1 } = await setup();
    await sync(api, [{ op_id: "a", tipo: "open_check", ref: "c", payload: { table_id: t1.id } }], "tablet-1");
    const ok = await sync(api, [{ op_id: "b", tipo: "add_line", payload: { check_ref: "c", product_id: "p_flan", cantidad: 1, precio_cents: 4500 } }], "tablet-1");
    expect(ok.json.data.aplicadas).toBe(1);
    const otro = await sync(api, [{ op_id: "b", tipo: "add_line", payload: { check_ref: "c", product_id: "p_flan", cantidad: 1, precio_cents: 4500 } }], "tablet-2");
    expect(otro.json.data.resultados[0]).toMatchObject({ estado: "error", error: { code: "dependencia_fallida" } });
  });

  test("conflicto: la cuenta se cerró en el servidor; el error queda, el resto del lote sigue y se puede reintentar", async () => {
    const { api, t1, t2 } = await setup();
    const check = (await api.call("POST", "/rest-check/open", { table_id: t1.id })).json.data;
    await api.call("POST", `/rest-check/${check.id}/state`, { estado: "cancelada", motivo: "prueba" });
    const r = (await sync(api, [
      { op_id: "x1", tipo: "add_line", payload: { check_id: check.id, product_id: "p_flan", cantidad: 1, precio_cents: 4500 } },
      { op_id: "x2", tipo: "open_check", ref: "n", payload: { table_id: t2.id } },
      { op_id: "x3", tipo: "add_line", payload: { check_ref: "n", product_id: "p_flan", cantidad: 1, precio_cents: 4500 } },
      { op_id: "x4", tipo: "tipo_raro", payload: {} },
    ])).json.data;
    expect(r.resultados.map((x: any) => x.estado)).toEqual(["error", "aplicada", "aplicada", "error"]);
    expect(r.resultados[0].error.code).toBeTruthy();
    expect(r.resultados[3].error.code).toBe("operacion_invalida");
    const pend = (await api.call("GET", "/rest-offline/pendientes")).json;
    expect(pend.total_elementos).toBe(1);
    expect(pend.data[0].op_id).toBe("x1");
    // el reintento de x1 se vuelve a evaluar (no queda "duplicada")
    const retry = (await sync(api, [{ op_id: "x1", tipo: "add_line", payload: { check_id: check.id, product_id: "p_flan", cantidad: 1, precio_cents: 4500 } }])).json.data;
    expect(retry.resultados[0].estado).toBe("error");
  });

  test("cancelar con permiso y cambio de mesa también viajan en el lote", async () => {
    const { api, t1, t2 } = await setup();
    const r = (await sync(api, [
      { op_id: "1", tipo: "open_check", ref: "c", payload: { table_id: t1.id } },
      { op_id: "2", tipo: "add_line", ref: "l", payload: { check_ref: "c", product_id: "p_taco", cantidad: 1, precio_cents: 8500 } },
      { op_id: "3", tipo: "confirm", payload: { check_ref: "c" } },
      { op_id: "4", tipo: "move_table", payload: { check_ref: "c", table_id: t2.id, motivo: "cliente" } },
      { op_id: "5", tipo: "set_line_state", payload: { line_ref: "l", estado: "en_preparacion" } },
      { op_id: "6", tipo: "cancel_line", payload: { line_ref: "l", motivo: "se equivocó", autorizo: "gerente" } },
    ])).json.data;
    expect(r.errores).toBe(0);
    const l = (await api.call("GET", "/rest-check-line")).json.data[0];
    expect(l.estado_linea).toBe("cancelado");
  });
});
