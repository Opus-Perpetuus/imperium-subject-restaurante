import { beforeEach, describe, expect, test } from "bun:test";
import { count_cents } from "./domain/caja.ts";
import { local_stamp, period_key } from "./domain/reportes.ts";
import { set_invoice_sink } from "./domain/factura.ts";
import { split_even } from "./domain/cobro.ts";
import { make_api, seed_floor, type Api } from "./test-kit.ts";

let api: Api;
beforeEach(() => {
  api = make_api();
  set_invoice_sink(null);
});

const post = async (path: string, body?: unknown) => api.call("POST", path, body ?? {});

/** Cuenta con 2 meseros y consumo: Ana (c1) 2 tacos $170, Beto (c2) agua $30 + flan $45, compartido flan $45 = $290. */
async function cuenta(waiters = [{ employee_id: "e1", employee_name: "Ana" }, { employee_id: "e2", employee_name: "Beto" }]) {
  const { t1 } = await seed_floor(api);
  const c = (await post("/rest-check/open", { table_id: t1.id, comensales: 2, waiters })).json.data;
  const add = async (product_id: string, product_name: string, cantidad: number, precio_cents: number, comensal: number) =>
    (await post("/rest-check-line", { check_id: c.id, product_id, product_name, cantidad, precio_cents, comensal })).json.data;
  const l1 = await add("p_taco", "Tacos", 2, 8500, 1);
  const l2 = await add("p_agua", "Agua", 1, 3000, 2);
  const l3 = await add("p_flan", "Flan", 1, 4500, 2);
  const l4 = await add("p_flan", "Flan", 1, 4500, 0);
  await post(`/rest-check/${c.id}/confirm`);
  return { c, l1, l2, l3, l4 };
}

describe("precuenta y documentos", () => {
  test("la precuenta es manual, pasa a «por cobrar», no permite borradores y queda en bitácora e impresiones", async () => {
    const { c } = await cuenta();
    const draft = (await post("/rest-check-line", { check_id: c.id, product_id: "p_agua", product_name: "Agua", cantidad: 1, precio_cents: 3000 })).json.data;
    const bad = await post(`/rest-cobro/${c.id}/precuenta`);
    expect(bad.json.error).toBe("borradores_pendientes");
    await api.call("DELETE", `/rest-check-line/${draft.id}`);
    const r = await post(`/rest-cobro/${c.id}/precuenta`);
    expect(r.status).toBe(200);
    expect(r.json.data).toMatchObject({ tipo: "precuenta", subtotal_cents: 29000, propina_cents: 0, meseros: ["Ana", "Beto"] });
    expect(r.json.data.propinas_sugeridas.map((p: any) => p.propina_cents)).toEqual([2900, 4350, 5800]);
    expect(r.json.data.texto.join("\n")).toContain("PRECUENTA");
    expect((await api.call("GET", `/rest-cobro/${c.id}/resumen`)).json.data.cuenta.estado_cuenta).toBe("por_cobrar");
    const imp = await post(`/rest-cobro/${c.id}/imprimir`, { documento: "precuenta" });
    expect(imp.json.data.reimpresion).toBe(false);
    expect((await post(`/rest-cobro/${c.id}/imprimir`, { documento: "precuenta" })).json.data.reimpresion).toBe(true);
    const log = (await api.call("GET", `/rest-audit-log?check_id=${c.id}`)).json.data.map((a: any) => a.accion);
    expect(log).toContain("precuenta");
  });

  test("propinas apagadas: no se sugieren ni se aceptan", async () => {
    await api.call("PUT", "/rest-settings/values", { values: { propinas_activas: false } });
    const { c } = await cuenta();
    expect((await post(`/rest-cobro/${c.id}/precuenta`)).json.data.propinas_sugeridas).toEqual([]);
    const r = await post(`/rest-cobro/${c.id}/pagar`, { pagos: [{ forma: "tarjeta", monto_cents: 1000, propina_cents: 100 }] });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe("propinas_desactivadas");
  });

  test("el ticket de venta solo existe con la cuenta pagada y lleva pagos, propina y cambio", async () => {
    const { c } = await cuenta();
    expect((await api.call("GET", `/rest-cobro/${c.id}/documento?tipo=ticket_venta`)).json.error).toBe("cuenta_no_pagada");
    await post(`/rest-cobro/${c.id}/pagar`, { pagos: [{ forma: "efectivo", monto_cents: 29000, propina_pct: 10, recibido_cents: 35000 }] });
    const t = (await api.call("GET", `/rest-cobro/${c.id}/documento?tipo=ticket_venta`)).json.data;
    expect(t).toMatchObject({ subtotal_cents: 29000, propina_cents: 2900, total_cents: 31900 });
    expect(t.pagos[0].cambio_cents).toBe(3100);
    expect(t.texto.join("\n")).toContain("Cambio");
  });
});

describe("división y pagos mixtos", () => {
  test("división por comensal con lo compartido repartido parejo, y sumas exactas", async () => {
    const { c, l1, l2, l3, l4 } = await cuenta();
    const d = (await api.call("GET", `/rest-cobro/${c.id}/division?modo=comensal`)).json.data;
    expect(d.partes.map((p: any) => p.monto_cents)).toEqual([17000 + 2250, 3000 + 4500 + 2250]);
    expect(d.partes.reduce((s: number, p: any) => s + p.monto_cents, 0)).toBe(29000);
    const pl = (await api.call("GET", `/rest-cobro/${c.id}/division?modo=platillo`)).json.data;
    expect(pl.partes.map((p: any) => p.line_ids[0]).sort()).toEqual([l1.id, l2.id, l3.id, l4.id].sort());
    const eq = (await api.call("GET", `/rest-cobro/${c.id}/division?modo=partes_iguales&partes=3`)).json.data;
    expect(eq.partes.map((p: any) => p.monto_cents)).toEqual([9667, 9667, 9666]);
    expect((await api.call("GET", `/rest-cobro/${c.id}/division?modo=partes_iguales&partes=1`)).status).toBe(400);
  });

  test("pago mixto por platillos: efectivo con cambio + tarjeta + transferencia; la cuenta se cierra al cubrirse", async () => {
    const { c, l1, l2, l3, l4 } = await cuenta();
    const r1 = await post(`/rest-cobro/${c.id}/pagar`, { pagos: [{ forma: "efectivo", line_ids: [l1.id], recibido_cents: 20000, parte: "Ana" }] });
    expect(r1.status).toBe(201);
    expect(r1.json.data).toMatchObject({ pagado_cents: 17000, pendiente_cents: 12000, cambio_cents: 3000, cerrada: false });
    const dup = await post(`/rest-cobro/${c.id}/pagar`, { pagos: [{ forma: "tarjeta", line_ids: [l1.id] }] });
    expect(dup.json.error).toBe("linea_ya_pagada");
    const r2 = await post(`/rest-cobro/${c.id}/pagar`, { pagos: [{ forma: "tarjeta", line_ids: [l2.id, l3.id], propina_cents: 500, waiter_id: "e2" }, { forma: "transferencia", line_ids: [l4.id] }] });
    expect(r2.json.data).toMatchObject({ pendiente_cents: 0, cerrada: true, propina_cents: 500 });
    expect(r2.json.data.cuenta).toMatchObject({ estado_cuenta: "pagada", propina_cents: 500, total_cents: 29500 });
    const after = await post(`/rest-cobro/${c.id}/pagar`, { pagos: [{ forma: "efectivo", monto_cents: 100 }] });
    expect(after.json.error).toBe("cuenta_cerrada");
    const acciones = (await api.call("GET", `/rest-audit-log?check_id=${c.id}`)).json.data.map((a: any) => a.accion);
    expect(acciones.filter((a: string) => a === "cobrar").length).toBe(3);
    expect(acciones).toContain("cerrar");
  });

  test("validaciones: forma, monto, exceso, efectivo insuficiente, mesero ajeno, vacía", async () => {
    const { c } = await cuenta();
    const p = (pago: object) => post(`/rest-cobro/${c.id}/pagar`, { pagos: [pago] });
    expect((await p({ forma: "cheque", monto_cents: 100 })).json.error).toBe("forma_invalida");
    expect((await p({ forma: "tarjeta", monto_cents: 0 })).json.error).toBe("monto_invalido");
    expect((await p({ forma: "tarjeta", monto_cents: 10.5 })).json.error).toBe("monto_invalido");
    expect((await p({ forma: "tarjeta", monto_cents: 29001 })).json.error).toBe("excede_pendiente");
    expect((await p({ forma: "efectivo", monto_cents: 1000, recibido_cents: 900 })).json.error).toBe("recibido_insuficiente");
    expect((await p({ forma: "tarjeta", monto_cents: 1000, propina_cents: 100, waiter_id: "zzz" })).json.error).toBe("mesero_invalido");
    expect((await post(`/rest-cobro/${c.id}/pagar`, { pagos: [] })).json.error).toBe("pagos_requeridos");
  });

  test("anular un pago pide motivo, reabre lo pendiente y queda en bitácora", async () => {
    const { c } = await cuenta();
    const pay = (await post(`/rest-cobro/${c.id}/pagar`, { pagos: [{ forma: "tarjeta", monto_cents: 10000 }] })).json.data.pagos[0];
    expect((await post(`/rest-cobro/pago/${pay.id}/anular`, {})).json.error).toBe("motivo_requerido");
    const r = await post(`/rest-cobro/pago/${pay.id}/anular`, { motivo: "Tarjeta rechazada" });
    expect(r.json.data.pendiente_cents).toBe(29000);
    expect((await post(`/rest-cobro/pago/${pay.id}/anular`, { motivo: "otra vez" })).json.error).toBe("pago_anulado");
    const resumen = (await api.call("GET", `/rest-cobro/${c.id}/resumen`)).json.data;
    expect(resumen.pagos.length).toBe(0);
  });

  test("split_even no pierde centavos", () => {
    expect(split_even(100, 3)).toEqual([34, 33, 33]);
    expect(split_even(0, 4)).toEqual([0, 0, 0, 0]);
  });
});

describe("listas de precios", () => {
  test("cambiar la lista reprecia solo lo que la lista define y se bloquea con pagos", async () => {
    const { c, l1, l2 } = await cuenta();
    const list = (await post("/rest-price-list", { name: "Terraza" })).json.data;
    await post("/rest-price-list-item", { list_id: list.id, product_id: "p_taco", product_name: "Tacos", precio_cents: 9500 });
    const r = await post(`/rest-cobro/${c.id}/lista-precios`, { lista_precios: list.id });
    expect(r.json.data.cambios).toEqual([{ line_id: l1.id, antes: 8500, despues: 9500 }]);
    expect(r.json.data.cuenta).toMatchObject({ lista_precios: list.id, subtotal_cents: 31000 });
    expect((await api.call("GET", `/rest-cobro/precio?lista=${list.id}&product_id=p_taco`)).json.data.precio_cents).toBe(9500);
    expect((await api.call("GET", `/rest-cobro/${c.id}/resumen`)).json.data.partidas.find((l: any) => l.id === l2.id).precio_cents).toBe(3000);
    await post(`/rest-cobro/${c.id}/pagar`, { pagos: [{ forma: "tarjeta", monto_cents: 1000 }] });
    expect((await post(`/rest-cobro/${c.id}/lista-precios`, { lista_precios: null })).json.error).toBe("cuenta_con_pagos");
    expect((await post(`/rest-cobro/${c.id}/lista-precios`, { lista_precios: "nope" })).status).toBeGreaterThanOrEqual(400);
  });
});

describe("corte de caja", () => {
  test("conteo por denominación", () => {
    expect(count_cents({ "500": 2, "20": 3, "0.5": 1 })).toBe(100000 + 6000 + 50);
    expect(() => count_cents({ "3": 1 })).toThrow();
    expect(() => count_cents({ "20": -1 })).toThrow();
  });

  test("abre con fondo, cobra efectivo/tarjeta, movimientos y cierra con diferencia", async () => {
    expect((await post("/rest-cobro/caja/movimiento", { tipo: "entrada", monto_cents: 100, concepto: "x" })).json.error).toBe("caja_cerrada");
    const open = await post("/rest-cobro/caja/abrir", { conteo: { "500": 1, "100": 5 } });
    expect(open.status).toBe(201);
    expect(open.json.data).toMatchObject({ fondo_inicial_cents: 100000, estado: "abierta", folio: "C-0001" });
    expect((await post("/rest-cobro/caja/abrir", { fondo_inicial_cents: 1 })).json.error).toBe("caja_abierta");
    const { c } = await cuenta();
    await post(`/rest-cobro/${c.id}/pagar`, { pagos: [{ forma: "efectivo", monto_cents: 10000, propina_cents: 1000, recibido_cents: 20000 }, { forma: "tarjeta", monto_cents: 14500 }] });
    await post("/rest-cobro/caja/movimiento", { tipo: "entrada", monto_cents: 5000, concepto: "Cambio del banco" });
    expect((await post("/rest-cobro/caja/movimiento", { tipo: "salida", monto_cents: 99999999, concepto: "x" })).json.error).toBe("saldo_insuficiente");
    await post("/rest-cobro/caja/movimiento", { tipo: "salida", monto_cents: 2000, concepto: "Hielo" });
    const now = (await api.call("GET", "/rest-cobro/caja/actual")).json.data;
    expect(now).toMatchObject({ fondo_inicial_cents: 100000, cobros_efectivo_cents: 11000, entradas_cents: 5000, salidas_cents: 2000, esperado_efectivo_cents: 114000, ventas_cents: 24500 });
    const cut = await post("/rest-cobro/caja/cerrar", { conteo: { "500": 2, "100": 1, "10": 1 }, notas: "Faltan $10" });
    expect(cut.json.data).toMatchObject({ contado_cents: 111000 + 0 + 0, diferencia_cents: 111000 - 114000 });
    expect(cut.json.data.sesion.estado).toBe("cerrada");
    expect((await post("/rest-cobro/caja/cerrar", { conteo: {} })).json.error).toBe("caja_cerrada");
    const hist = (await api.call("GET", "/rest-cobro/caja/historial")).json;
    expect(hist.total).toBe(1);
  });
});

describe("reportes", () => {
  test("zona horaria del negocio: una cena a las 20:00 en CDMX no cae al día siguiente", () => {
    const s = local_stamp("2026-12-15T02:30:00.000Z");
    expect(s.startsWith("2026-12-14 20:30")).toBe(true);
    expect(period_key(s, "mes")).toBe("2026-12");
    expect(period_key(s, "anio")).toBe("2026");
  });

  test("por platillo, categoría, mesero (ventas y propinas) y forma de pago", async () => {
    const { c } = await cuenta();
    await post(`/rest-cobro/${c.id}/pagar`, { pagos: [{ forma: "tarjeta", monto_cents: 14500, propina_cents: 1000, waiter_id: "e1" }, { forma: "efectivo", monto_cents: 14500, propina_cents: 400 }] });
    const get = async (q: string) => (await api.call("GET", `/rest-cobro/reportes?${q}`)).json.data;
    const plat = await get("por=platillo&periodo=mes");
    expect(plat.filas.find((f: any) => f.clave === "p_flan")).toMatchObject({ cantidad: 2, ventas_cents: 9000 });
    expect(plat.total.ventas_cents).toBe(29000);
    const cat = await get("por=categoria&periodo=anio");
    expect(cat.filas.map((f: any) => f.nombre).sort()).toEqual(["Bebidas", "Postres", "Tacos"]);
    const mes = await get("por=mesero&periodo=dia");
    expect(mes.filas.find((f: any) => f.clave === "e1")).toMatchObject({ ventas_cents: 14500, propinas_cents: 1000 + 200 });
    expect(mes.filas.find((f: any) => f.clave === "e2")).toMatchObject({ ventas_cents: 14500, propinas_cents: 200 });
    const forma = await get("por=forma");
    expect(forma.filas.map((f: any) => [f.clave, f.ventas_cents, f.propinas_cents]).sort()).toEqual([["efectivo", 14500, 400], ["tarjeta", 14500, 1000]]);
    expect((await get("por=forma&desde=2999-01-01")).filas).toEqual([]);
    expect((await api.call("GET", "/rest-cobro/reportes?por=otra")).json.error).toBe("eje_invalido");
  });
});

describe("cliente y factura CFDI 4.0", () => {
  const cliente = { rfc: "xaxx010101000", razon_social: "público en general", regimen_fiscal: "616", codigo_postal: "45000", uso_cfdi: "s01", email: "a@b.mx" };

  test("valida RFC, régimen y CP; se puede quitar; respeta el ajuste", async () => {
    const { c } = await cuenta();
    expect((await post(`/rest-cobro/${c.id}/cliente`, { ...cliente, rfc: "mal" })).json.error).toBe("rfc_invalido");
    expect((await post(`/rest-cobro/${c.id}/cliente`, { ...cliente, regimen_fiscal: "6" })).json.error).toBe("regimen_invalido");
    expect((await post(`/rest-cobro/${c.id}/cliente`, { ...cliente, codigo_postal: "4500" })).json.error).toBe("codigo_postal_invalido");
    const ok = await post(`/rest-cobro/${c.id}/cliente`, cliente);
    expect(ok.json.data.cliente).toMatchObject({ rfc: "XAXX010101000", razon_social: "PÚBLICO EN GENERAL", uso_cfdi: "S01" });
    expect((await post(`/rest-cobro/${c.id}/cliente`, {})).json.data.cliente).toBeNull();
    await api.call("PUT", "/rest-settings/values", { values: { cliente_factura: false } });
    expect((await post(`/rest-cobro/${c.id}/cliente`, cliente)).json.error).toBe("cliente_desactivado");
  });

  test("solo factura cuentas pagadas, manda el cfdi-document a Facturación, sin propina, y no duplica", async () => {
    const sent: any[] = [];
    set_invoice_sink(async (doc) => (sent.push(doc), { id: "cfdi_1", estado: "borrador" }));
    const { c } = await cuenta();
    await post(`/rest-cobro/${c.id}/cliente`, cliente);
    expect((await post(`/rest-cobro/${c.id}/facturar`)).json.error).toBe("cuenta_no_pagada");
    await post(`/rest-cobro/${c.id}/pagar`, { pagos: [{ forma: "tarjeta", monto_cents: 14500, propina_cents: 1000 }, { forma: "efectivo", monto_cents: 14500 }] });
    const f = await post(`/rest-cobro/${c.id}/facturar`);
    expect(f.status).toBe(201);
    expect(f.json.data.factura).toMatchObject({ document_id: "cfdi_1", estado: "borrador" });
    expect(sent[0]).toMatchObject({ receptor_rfc: "XAXX010101000", total: 290, source_type: "restaurante", source_id: c.id });
    expect(sent[0].payload).toMatchObject({ version: "4.0", metodo_pago: "PUE", forma_pago: "99", uso_cfdi: "S01", propina_no_facturada: 10 });
    expect(sent[0].payload.conceptos.length).toBe(4);
    expect((await post(`/rest-cobro/${c.id}/facturar`)).json.error).toBe("ya_facturada");
    expect((await post(`/rest-cobro/${c.id}/cliente`, cliente)).json.error).toBe("ya_facturada");
    const acciones = (await api.call("GET", `/rest-audit-log?check_id=${c.id}`)).json.data.map((a: any) => a.accion);
    expect(acciones).toContain("facturar");
  });

  test("sin cliente no factura y si Facturación falla responde 502 sin marcar la cuenta", async () => {
    set_invoice_sink(async () => {
      throw new Error("PAC caído");
    });
    const { c } = await cuenta();
    await post(`/rest-cobro/${c.id}/pagar`, { pagos: [{ forma: "tarjeta", monto_cents: 29000 }] });
    expect((await post(`/rest-cobro/${c.id}/facturar`)).json.error).toBe("cliente_requerido");
    await post(`/rest-cobro/${c.id}/cliente`, cliente);
    const f = await post(`/rest-cobro/${c.id}/facturar`);
    expect(f.status).toBe(502);
    expect((await api.call("GET", `/rest-cobro/${c.id}/resumen`)).json.data.cuenta.cliente.factura).toBeUndefined();
  });
});
