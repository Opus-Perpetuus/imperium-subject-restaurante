import { describe, expect, test } from "bun:test";
import { make_api, seed_floor } from "./test-kit.ts";

async function open(api: ReturnType<typeof make_api>, body: Record<string, unknown>) {
  const r = await api.call("POST", "/rest-check/open", body);
  expect(r.status).toBe(201);
  return r.json.data;
}
async function line(api: ReturnType<typeof make_api>, check_id: string, extra: Record<string, unknown> = {}) {
  const r = await api.call("POST", "/rest-check-line", { check_id, product_id: "p_taco", product_name: "Tacos", cantidad: 2, precio_cents: 8500, ...extra });
  expect(r.status).toBe(201);
  return r.json.data;
}

describe("mesas y plano", () => {
  test("mesa libre → ocupada con tiempo, estado de servicio, total y meseros en el plano", async () => {
    const api = make_api();
    const { t1, t2 } = await seed_floor(api);
    const c = await open(api, { table_id: t1.id, tipo: "mesa", comensales: 3, waiters: [{ employee_id: "e1", employee_name: "Ana" }] });
    expect(c.estado_cuenta).toBe("ocupada");
    expect(c.estado_servicio).toBe("sin_atender");
    expect(c.folio).toBe("R-00001");
    await line(api, c.id);
    await api.call("POST", `/rest-check/${c.id}/confirm`);
    const board = await api.call("GET", "/rest-table/board");
    expect(board.status).toBe(200);
    expect(board.json.total).toBe(3);
    const m1 = board.json.data.find((r: any) => r.id === t1.id);
    expect(m1).toMatchObject({ estado_cuenta: "ocupada", estado_cuenta_nombre: "Ocupada", estado_servicio: "pedido_tomado", meseros: "Ana", total_cents: 17000, comensales: 3 });
    expect(m1.minutos_en_estado).toBeGreaterThanOrEqual(0);
    expect(m1.etiqueta).toContain("Pedido tomado");
    const m2 = board.json.data.find((r: any) => r.id === t2.id);
    expect(m2).toMatchObject({ estado_cuenta: "libre", estado_servicio: null, check_id: null });
  });

  test("paginador y búsqueda del plano (view-list)", async () => {
    const api = make_api();
    await seed_floor(api);
    const p = await api.call("GET", "/rest-table/board?page=1&page_size=2");
    expect(p.json.data.length).toBe(2);
    expect(p.json.total).toBe(3);
    const s = await api.call("GET", "/rest-table/board?q=3");
    expect(s.json.data.map((r: any) => r.name)).toEqual(["3"]);
  });

  test("no se abren dos cuentas en la misma mesa", async () => {
    const api = make_api();
    const { t1 } = await seed_floor(api);
    await open(api, { table_id: t1.id });
    const again = await api.call("POST", "/rest-check/open", { table_id: t1.id });
    expect(again.status).toBe(409);
    expect(again.json.error).toBe("mesa_ocupada");
    const none = await api.call("POST", "/rest-check/open", { tipo: "mesa" });
    expect(none.json.error).toBe("mesa_requerida");
  });

  test("cuentas de mostrador / para llevar salen aparte en la lista", async () => {
    const api = make_api();
    await seed_floor(api);
    const c = await open(api, { tipo: "para_llevar" });
    const b = await api.call("GET", "/rest-table/board");
    const row = b.json.data.find((r: any) => r.kind === "cuenta");
    expect(row.check_id).toBe(c.id);
    expect(row.name).toContain("para llevar");
  });
});

describe("flujo borrador → confirmar → comanda única (sin imprimir)", () => {
  test("el borrador no afecta cocina ni total; confirmar lo vuelve comanda y NO imprime", async () => {
    const api = make_api();
    const { t1 } = await seed_floor(api);
    const c = await open(api, { table_id: t1.id });
    await line(api, c.id);
    let d = (await api.call("GET", `/rest-check/${c.id}/detail`)).json.data;
    expect(d.estado_servicio).toBe("sin_atender");
    expect(d.total_cents).toBe(0);
    expect(d.lineas[0].estado_linea).toBe("borrador");
    const conf = await api.call("POST", `/rest-check/${c.id}/confirm`);
    expect(conf.status).toBe(200);
    expect(conf.json.data.confirmadas).toBe(1);
    d = conf.json.data;
    expect(d.estado_servicio).toBe("pedido_tomado");
    expect(d.total_cents).toBe(17000);
    expect(d.lineas[0].estado_linea).toBe("pendiente");
    const prints = await api.call("GET", "/rest-print-log");
    expect(prints.json.total_elementos).toBe(0);
    const again = await api.call("POST", `/rest-check/${c.id}/confirm`);
    expect(again.json.error).toBe("nada_que_confirmar");
  });

  test("una sola comanda: lo nuevo se agrega a la misma cuenta y las ediciones marcan «con cambios»", async () => {
    const api = make_api();
    const { t1 } = await seed_floor(api);
    const c = await open(api, { table_id: t1.id });
    const l1 = await line(api, c.id);
    await api.call("POST", `/rest-check/${c.id}/confirm`);
    await api.call("POST", `/rest-check-line/${l1.id}/state`, { estado: "en_preparacion" });
    let d = (await api.call("GET", `/rest-check/${c.id}/detail`)).json.data;
    expect(d.estado_servicio).toBe("en_preparacion");
    await line(api, c.id, { product_id: "p_agua", product_name: "Horchata", precio_cents: 3000, cantidad: 1 });
    await api.call("POST", `/rest-check/${c.id}/confirm`);
    const e = await api.call("PATCH", `/rest-check-line/${l1.id}`, { cantidad: 3, notas: "sin cebolla" });
    expect(e.status).toBe(200);
    d = (await api.call("GET", `/rest-check/${c.id}/detail`)).json.data;
    expect(d.lineas.length).toBe(2);
    expect(d.estado_servicio).toBe("con_cambios");
    expect(d.total_cents).toBe(3 * 8500 + 3000);
    await api.call("POST", `/rest-check-line/${l1.id}/state`, { estado: "listo" });
    d = (await api.call("GET", `/rest-check/${c.id}/detail`)).json.data;
    expect(d.estado_servicio).not.toBe("con_cambios");
  });

  test("cantidades y estados inválidos se rechazan", async () => {
    const api = make_api();
    const { t1 } = await seed_floor(api);
    const c = await open(api, { table_id: t1.id });
    const bad = await api.call("POST", "/rest-check-line", { check_id: c.id, product_id: "p", cantidad: -1, precio_cents: 100 });
    expect(bad.json.error).toBe("cantidad_invalida");
    const l = await line(api, c.id);
    const t = await api.call("POST", `/rest-check-line/${l.id}/state`, { estado: "entregado" });
    expect(t.json.error).toBe("transicion_invalida");
  });

  test("cancelar una línea confirmada pide permiso y motivo y queda registrado", async () => {
    const api = make_api();
    const { t1 } = await seed_floor(api);
    const c = await open(api, { table_id: t1.id });
    const l = await line(api, c.id);
    await api.call("POST", `/rest-check/${c.id}/confirm`);
    const sin = await api.call("POST", `/rest-check-line/${l.id}/cancel`, { motivo: "cliente se fue" });
    expect(sin.status).toBe(403);
    expect(sin.json.error).toBe("permiso_requerido");
    const sinmotivo = await api.call("POST", `/rest-check-line/${l.id}/cancel`, { autorizo: "gerente" });
    expect(sinmotivo.json.error).toBe("motivo_requerido");
    const ok = await api.call("POST", `/rest-check-line/${l.id}/cancel`, { motivo: "cliente se fue", autorizo: "gerente" });
    expect(ok.status).toBe(200);
    expect(ok.json.data.estado_linea).toBe("cancelado");
    const audit = (await api.call("GET", `/rest-check/${c.id}/audit`)).json.data;
    const cancel = audit.find((a: any) => a.accion === "cancelar" && a.line_id === l.id);
    expect(cancel).toMatchObject({ autorizo: "gerente", motivo: "cliente se fue" });
    expect(cancel.usuario).toBeTruthy();
  });

  test("el ajuste «cancelar_requiere_permiso: nunca» y el borrador no piden permiso", async () => {
    const api = make_api();
    const { t1 } = await seed_floor(api);
    const c = await open(api, { table_id: t1.id });
    const draft = await line(api, c.id);
    const free = await api.call("POST", `/rest-check-line/${draft.id}/cancel`, { motivo: "me equivoqué" });
    expect(free.status).toBe(200);
    await api.call("PUT", "/rest-settings/values", { values: { cancelar_requiere_permiso: "nunca" } });
    const l = await line(api, c.id);
    await api.call("POST", `/rest-check/${c.id}/confirm`);
    const ok = await api.call("POST", `/rest-check-line/${l.id}/cancel`, { motivo: "ya no lo quiere" });
    expect(ok.status).toBe(200);
  });
});

describe("bitácora completa", () => {
  test("registra quién crea, agrega, confirma, modifica, cambia de mesa y cierra, con fecha", async () => {
    const api = make_api();
    const { t1, t2 } = await seed_floor(api);
    const c = await open(api, { table_id: t1.id, waiters: [{ employee_id: "e1" }] });
    const l = await line(api, c.id);
    await api.call("POST", `/rest-check/${c.id}/confirm`);
    await api.call("PATCH", `/rest-check-line/${l.id}`, { notas: "sin picante" });
    await api.call("POST", `/rest-check/${c.id}/move-table`, { table_id: t2.id });
    await api.call("POST", `/rest-check/${c.id}/state`, { estado: "por_cobrar" });
    const audit = (await api.call("GET", `/rest-check/${c.id}/audit`)).json.data;
    const acciones = audit.map((a: any) => a.accion);
    for (const a of ["crear", "asignar_mesero", "agregar", "confirmar", "modificar", "cambiar_mesa", "precuenta"]) expect(acciones).toContain(a);
    for (const a of audit) {
      expect(a.usuario).toBeTruthy();
      expect(Date.parse(a.ocurrio_en)).not.toBeNaN();
    }
    const mod = audit.find((a: any) => a.accion === "modificar");
    expect(mod.antes.notas).toBeNull();
    expect(mod.despues.notas).toBe("sin picante");
    const list = await api.call("GET", `/rest-audit-log?check_id=${c.id}`);
    expect(list.json.total_elementos).toBe(audit.length);
  });
});

describe("varios meseros por cuenta", () => {
  test("se agregan y quitan con historial; no se duplican", async () => {
    const api = make_api();
    const { t1 } = await seed_floor(api);
    const c = await open(api, { table_id: t1.id, waiters: [{ employee_id: "e1", employee_name: "Ana" }] });
    expect((await api.call("POST", `/rest-check/${c.id}/waiters`, { employee_id: "e2", employee_name: "Beto" })).status).toBe(201);
    await api.call("POST", `/rest-check/${c.id}/waiters`, { employee_id: "e2", employee_name: "Beto" });
    let d = (await api.call("GET", `/rest-check/${c.id}/detail`)).json.data;
    expect(d.meseros.map((w: any) => w.employee_id).sort()).toEqual(["e1", "e2"]);
    const b = (await api.call("GET", "/rest-table/board")).json.data.find((r: any) => r.id === t1.id);
    expect(b.meseros).toBe("Ana, Beto");
    await api.call("DELETE", `/rest-check/${c.id}/waiters/e1`);
    d = (await api.call("GET", `/rest-check/${c.id}/detail`)).json.data;
    expect(d.meseros.map((w: any) => w.employee_id)).toEqual(["e2"]);
    const gone = await api.call("DELETE", `/rest-check/${c.id}/waiters/e1`);
    expect(gone.status).toBe(404);
  });

  test("modo «un solo mesero» y «sin meseros» se respetan", async () => {
    const api = make_api();
    const { t1, t2 } = await seed_floor(api);
    await api.call("PUT", "/rest-settings/values", { values: { varios_meseros_por_cuenta: false } });
    const c = await open(api, { table_id: t1.id, waiters: [{ employee_id: "e1" }] });
    const second = await api.call("POST", `/rest-check/${c.id}/waiters`, { employee_id: "e2" });
    expect(second.json.error).toBe("un_solo_mesero");
    await api.call("PUT", "/rest-settings/values", { values: { meseros_activos: false } });
    const c2 = await open(api, { table_id: t2.id });
    const none = await api.call("POST", `/rest-check/${c2.id}/waiters`, { employee_id: "e1" });
    expect(none.json.error).toBe("meseros_apagados");
  });
});

describe("cambio de mesa y unir cuentas", () => {
  test("cambiar de mesa libera la anterior, ocupa la nueva y deja historial", async () => {
    const api = make_api();
    const { t1, t2 } = await seed_floor(api);
    const c = await open(api, { table_id: t1.id });
    const r = await api.call("POST", `/rest-check/${c.id}/move-table`, { table_id: t2.id, motivo: "más espacio" });
    expect(r.status).toBe(200);
    expect(r.json.data.table_id).toBe(t2.id);
    const board = (await api.call("GET", "/rest-table/board")).json.data;
    expect(board.find((x: any) => x.id === t1.id).estado_cuenta).toBe("libre");
    expect(board.find((x: any) => x.id === t2.id).estado_cuenta).toBe("ocupada");
    expect(r.json.data.historial_mesas.map((h: any) => h.table_name)).toEqual(["1", "2"]);
    expect(r.json.data.historial_mesas[0].hasta).toBeTruthy();
    expect(r.json.data.historial_mesas[1].hasta).toBeNull();
  });

  test("no se mueve a una mesa ocupada; para eso se unen cuentas", async () => {
    const api = make_api();
    const { t1, t2 } = await seed_floor(api);
    const a = await open(api, { table_id: t1.id, comensales: 2, waiters: [{ employee_id: "e1", employee_name: "Ana" }] });
    const b = await open(api, { table_id: t2.id, comensales: 3, waiters: [{ employee_id: "e2", employee_name: "Beto" }] });
    await line(api, a.id);
    await line(api, b.id, { product_id: "p_agua", cantidad: 1, precio_cents: 3000 });
    await api.call("POST", `/rest-check/${a.id}/confirm`);
    await api.call("POST", `/rest-check/${b.id}/confirm`);
    const blocked = await api.call("POST", `/rest-check/${a.id}/move-table`, { table_id: t2.id });
    expect(blocked.json.error).toBe("mesa_ocupada");
    const merged = await api.call("POST", `/rest-check/${a.id}/merge`, { source_check_id: b.id });
    expect(merged.status).toBe(200);
    const d = merged.json.data;
    expect(d.lineas.length).toBe(2);
    expect(d.comensales).toBe(5);
    expect(d.total_cents).toBe(2 * 8500 + 3000);
    expect(d.meseros.map((w: any) => w.employee_id).sort()).toEqual(["e1", "e2"]);
    const src = (await api.call("GET", `/rest-check/${b.id}/detail`)).json.data;
    expect(src.estado_cuenta).toBe("unida");
    const board = (await api.call("GET", "/rest-table/board")).json.data;
    expect(board.find((x: any) => x.id === t2.id).estado_cuenta).toBe("libre");
    const self = await api.call("POST", `/rest-check/${a.id}/merge`, { source_check_id: a.id });
    expect(self.json.error).toBe("misma_cuenta");
  });
});

describe("estados de cuenta", () => {
  test("precuenta → por cobrar, reabrir, y cancelar pide motivo y libera la mesa", async () => {
    const api = make_api();
    const { t1 } = await seed_floor(api);
    const c = await open(api, { table_id: t1.id });
    const pc = await api.call("POST", `/rest-check/${c.id}/state`, { estado: "por_cobrar" });
    expect(pc.json.data.estado_cuenta).toBe("por_cobrar");
    expect((await api.call("GET", "/rest-table/board")).json.data.find((x: any) => x.id === t1.id).estado_cuenta).toBe("por_cobrar");
    await api.call("POST", `/rest-check/${c.id}/state`, { estado: "ocupada" });
    const nomotivo = await api.call("POST", `/rest-check/${c.id}/state`, { estado: "cancelada" });
    expect(nomotivo.json.error).toBe("motivo_requerido");
    const ok = await api.call("POST", `/rest-check/${c.id}/state`, { estado: "cancelada", motivo: "error" });
    expect(ok.json.data.estado_cuenta).toBe("cancelada");
    expect((await api.call("GET", "/rest-table/board")).json.data.find((x: any) => x.id === t1.id).estado_cuenta).toBe("libre");
    const closed = await api.call("POST", `/rest-check-line`, { check_id: c.id, product_id: "p", cantidad: 1, precio_cents: 1 });
    expect(closed.json.error).toBe("cuenta_cerrada");
  });

  test("los estados se personalizan y el plano los usa", async () => {
    const api = make_api();
    const { t1 } = await seed_floor(api);
    await api.call("POST", "/rest-status-def", { tipo: "cuenta", clave: "ocupada", nombre: "Con comensales", color: "#c0392b", icono: "user", orden: 1 });
    await open(api, { table_id: t1.id });
    const m = (await api.call("GET", "/rest-table/board")).json.data.find((x: any) => x.id === t1.id);
    expect(m).toMatchObject({ estado_cuenta_nombre: "Con comensales", estado_cuenta_color: "#c0392b", estado_cuenta_icono: "user", estado_cuenta_tone: "danger" });
  });
});

describe("ajustes por API", () => {
  test("efectivos = fábrica < negocio < sucursal; valores inválidos se rechazan", async () => {
    const api = make_api();
    await api.call("PUT", "/rest-settings/values", { values: { propinas_activas: false } });
    await api.call("PUT", "/rest-settings/values", { branch_id: "suc1", values: { propinas_activas: true, modo_servicio: "mixto" } });
    expect((await api.call("GET", "/rest-settings/effective")).json.data.propinas_activas).toBe(false);
    const s1 = (await api.call("GET", "/rest-settings/effective?branch_id=suc1")).json.data;
    expect(s1).toMatchObject({ propinas_activas: true, modo_servicio: "mixto" });
    const bad = await api.call("PUT", "/rest-settings/values", { values: { modo_servicio: "volando" } });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toBe("ajuste_invalido");
    const spec = (await api.call("GET", "/rest-settings/spec")).json.data;
    expect(spec.perfiles.length).toBe(5);
    const prof = await api.call("POST", "/rest-settings/apply-profile", { profile: "caja_unica" });
    expect(prof.json.data).toMatchObject({ mesas_activas: false, meseros_activos: false });
    expect((await api.call("POST", "/rest-settings/apply-profile", { profile: "nope" })).status).toBe(400);
  });

  test("los secretos de la instalación no salen en el listado de ajustes", async () => {
    const api = make_api();
    const { t1 } = await seed_floor(api);
    await api.call("POST", "/rest-qr-token/issue", { table_id: t1.id });
    const l = await api.call("GET", "/rest-settings/list");
    expect(JSON.stringify(l.json)).not.toContain("_secret_");
  });
});
