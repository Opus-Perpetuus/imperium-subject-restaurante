import { beforeEach, describe, expect, test } from "bun:test";
import { set_invoice_sink, set_invoice_status_source } from "./domain/factura.ts";
import { reparto_proporcional } from "./domain/propinas.ts";
import { nivel_de, puntos_de } from "./domain/lealtad.ts";
import { make_api, seed_floor, type Api } from "./test-kit.ts";

let api: Api;
beforeEach(() => {
  api = make_api();
  set_invoice_sink(null);
  set_invoice_status_source(null);
});

const post = (path: string, body?: unknown) => api.call("POST", path, body ?? {});
const get = (path: string) => api.call("GET", path);
const settings = (values: Record<string, unknown>) => api.call("PUT", "/rest-settings/values", { values });

const CLIENTE = { rfc: "XAXX010101000", razon_social: "Publico Demo SA", regimen_fiscal: "601", codigo_postal: "44100", uso_cfdi: "G03", email: "demo@example.com" };

async function cuenta(opts: { table?: "t1" | "t2" | "t3"; waiters?: Array<{ employee_id: string; employee_name: string }>; branch_id?: string; lines?: Array<[string, string, number, number]> } = {}) {
  const floor = await seed_floor(api).catch(() => null);
  const tables = floor ?? ((await get("/rest-table")).json.data as any[]);
  const t = floor ? floor[opts.table ?? "t1"] : tables[0];
  const waiters = opts.waiters ?? [{ employee_id: "e1", employee_name: "Ana" }, { employee_id: "e2", employee_name: "Beto" }];
  const c = (await post("/rest-check/open", { table_id: t.id, comensales: 2, waiters, ...(opts.branch_id ? { branch_id: opts.branch_id } : {}) })).json.data;
  for (const [pid, name, qty, price] of opts.lines ?? [["p_taco", "Tacos", 2, 8500], ["p_agua", "Agua", 1, 3000], ["p_flan", "Flan", 1, 4500]]) {
    await post("/rest-check-line", { check_id: c.id, product_id: pid, product_name: name, cantidad: qty, precio_cents: price, comensal: 1 });
  }
  await post(`/rest-check/${c.id}/confirm`);
  return c;
}
// Total estándar: 2×85 + 30 + 45 = $245
const TOTAL = 24500;
const cobrar = (id: string, pagos: unknown[]) => post(`/rest-cobro/${id}/pagar`, { pagos });
const hoy = () => new Date().toLocaleDateString("sv-SE", { timeZone: "America/Mexico_City" });

describe("CFDI en un clic", () => {
  test("factura-un-clic usa los datos mandados, no factura cuentas abiertas y no duplica", async () => {
    const sent: any[] = [];
    set_invoice_sink(async (doc) => (sent.push(doc), { id: "cfdi_1", estado: "borrador" }));
    const c = await cuenta();
    expect((await post(`/rest-cobro/${c.id}/factura-un-clic`, { cliente: CLIENTE })).json.error).toBe("cuenta_no_pagada");
    await cobrar(c.id, [{ forma: "tarjeta", monto_cents: TOTAL, propina_cents: 2000 }]);
    const r = await post(`/rest-cobro/${c.id}/factura-un-clic`, { cliente: CLIENTE });
    expect(r.status).toBe(201);
    expect(r.json.data.ya_solicitada).toBe(false);
    expect(r.json.data.factura.document_id).toBe("cfdi_1");
    expect(sent).toHaveLength(1);
    expect(sent[0].total).toBe(245);
    expect(sent[0].payload.propina_no_facturada).toBe(20);
    const again = await post(`/rest-cobro/${c.id}/factura-un-clic`, { cliente: CLIENTE });
    expect(again.json.data.ya_solicitada).toBe(true);
    expect(sent).toHaveLength(1);
  });

  test("sin datos fiscales avisa; con cliente frecuente liga sus datos y puede guardarlos", async () => {
    const sent: any[] = [];
    set_invoice_sink(async (doc) => (sent.push(doc), { id: "cfdi_2", estado: "borrador" }));
    const cli = (await post("/rest-customer/registrar", { name: "Laura", telefono: "33 1234 5678" })).json.data;
    const c = await cuenta();
    await post(`/rest-customer/cuenta/${c.id}`, { customer_id: cli.id });
    await cobrar(c.id, [{ forma: "efectivo", monto_cents: TOTAL }]);
    expect((await post(`/rest-cobro/${c.id}/factura-un-clic`, {})).json.error).toBe("cliente_requerido");
    const ok = await post(`/rest-cobro/${c.id}/factura-un-clic`, { cliente: CLIENTE, guardar_en_cliente: true });
    expect(ok.status).toBe(201);
    expect(((await get(`/rest-customer/${cli.id}/lealtad`)).json.data.cliente.fiscal).rfc).toBe("XAXX010101000");
    // La siguiente cuenta de la misma persona se factura sin volver a capturar nada.
    const c2 = await cuenta({ table: "t2" });
    await post(`/rest-customer/cuenta/${c2.id}`, { customer_id: cli.id });
    await cobrar(c2.id, [{ forma: "efectivo", monto_cents: TOTAL }]);
    const r2 = await post(`/rest-cobro/${c2.id}/factura-un-clic`, {});
    expect(r2.status).toBe(201);
    expect(sent[1].receptor_rfc).toBe("XAXX010101000");
  });

  test("cobrar-y-facturar: cobra y factura en una llamada; con saldo pendiente solo cobra; si Facturación falla el cobro queda", async () => {
    const sent: any[] = [];
    set_invoice_sink(async (doc) => (sent.push(doc), { id: "cfdi_3", estado: "borrador" }));
    const c = await cuenta();
    const parcial = await post(`/rest-cobro/${c.id}/cobrar-y-facturar`, { pagos: [{ forma: "efectivo", monto_cents: 1000 }], cliente: CLIENTE });
    expect(parcial.json.data.cerrada).toBe(false);
    expect(parcial.json.data.factura).toBeNull();
    expect(sent).toHaveLength(0);
    const full = await post(`/rest-cobro/${c.id}/cobrar-y-facturar`, { pagos: [{ forma: "tarjeta", monto_cents: TOTAL - 1000 }], cliente: CLIENTE });
    expect(full.json.data.cerrada).toBe(true);
    expect(full.json.data.factura.document_id).toBe("cfdi_3");
    // Falla de Facturación: el cobro se conserva y se reintenta luego.
    set_invoice_sink(async () => {
      throw new Error("PAC caído");
    });
    const c2 = await cuenta({ table: "t2" });
    const r = await post(`/rest-cobro/${c2.id}/cobrar-y-facturar`, { pagos: [{ forma: "efectivo", monto_cents: TOTAL }], cliente: CLIENTE });
    expect(r.json.data.cerrada).toBe(true);
    expect(r.json.data.factura).toBeNull();
    expect(r.json.data.factura_error).toContain("facturación");
    set_invoice_sink(async () => ({ id: "cfdi_4" }));
    expect((await post(`/rest-cobro/${c2.id}/factura-un-clic`, { cliente: CLIENTE })).status).toBe(201);
  });

  test("GET factura consulta el estado en Facturación y lo guarda (UUID al timbrar)", async () => {
    set_invoice_sink(async () => ({ id: "cfdi_5", estado: "borrador" }));
    const c = await cuenta();
    expect((await get(`/rest-cobro/${c.id}/factura`)).json.data.facturada).toBe(false);
    await cobrar(c.id, [{ forma: "efectivo", monto_cents: TOTAL }]);
    await post(`/rest-cobro/${c.id}/factura-un-clic`, { cliente: CLIENTE });
    set_invoice_status_source(async () => ({ estado: "timbrado", uuid: "11111111-2222-3333-4444-555555555555" }));
    const f = (await get(`/rest-cobro/${c.id}/factura`)).json.data;
    expect(f.factura).toMatchObject({ estado: "timbrado", uuid: "11111111-2222-3333-4444-555555555555" });
    expect((await get(`/rest-cobro/${c.id}/resumen`)).json.data.cuenta.cliente.factura.estado).toBe("timbrado");
    set_invoice_status_source(async () => {
      throw new Error("sin red");
    });
    expect((await get(`/rest-cobro/${c.id}/factura`)).json.data.consulta_error).toContain("sin red");
  });
});

describe("reparto de propinas", () => {
  test("reparto_proporcional nunca pierde un centavo", () => {
    for (const [total, pesos] of [[100, [1, 1, 1]], [1, [3, 5]], [999, [7, 11, 13, 17]], [50, [0, 0]], [0, [1, 2]]] as Array<[number, number[]]>) {
      expect(reparto_proporcional(total, pesos).reduce((s, v) => s + v, 0)).toBe(total);
    }
    expect(reparto_proporcional(100, [1, 1, 1])).toEqual([34, 33, 33]);
  });

  async function dia_con_propinas() {
    const c1 = await cuenta(); // Ana y Beto; propina $30 para Ana
    await cobrar(c1.id, [{ forma: "tarjeta", monto_cents: TOTAL, propina_cents: 3000, waiter_id: "e1" }]);
    const c2 = await cuenta({ table: "t2", waiters: [{ employee_id: "e2", employee_name: "Beto" }], lines: [["p_taco", "Tacos", 4, 8500]] }); // solo Beto, $340
    await cobrar(c2.id, [{ forma: "efectivo", monto_cents: 34000, propina_cents: 1000 }]);
    return { c1, c2 };
  }

  test("directa: cada mesero conserva lo suyo; lo sin mesero se parte entre los de la cuenta", async () => {
    await dia_con_propinas();
    const r = (await get(`/rest-cobro/propinas/reparto?desde=${hoy()}&hasta=${hoy()}&regla=directa`)).json.data;
    expect(r.total_cents).toBe(4000);
    const by = Object.fromEntries(r.filas.map((f: any) => [f.nombre, f.propina_cents]));
    expect(by).toEqual({ Ana: 3000, Beto: 1000 });
  });

  test("partes_iguales y por_ventas reparten todo el fondo; la suma siempre coincide", async () => {
    await dia_con_propinas();
    const eq = (await get(`/rest-cobro/propinas/reparto?regla=partes_iguales`)).json.data;
    expect(eq.filas.map((f: any) => f.propina_cents)).toEqual([2000, 2000]);
    const pv = (await get(`/rest-cobro/propinas/reparto?regla=por_ventas`)).json.data;
    // Ventas: Ana 12 250 (mitad de 245) · Beto 12 250 + 34 000 = 46 250
    const by = Object.fromEntries(pv.filas.map((f: any) => [f.nombre, f]));
    expect(by.Ana.ventas_cents).toBe(12250);
    expect(by.Beto.ventas_cents).toBe(46250);
    expect(pv.filas.reduce((s: number, f: any) => s + f.propina_cents, 0)).toBe(4000);
    expect(by.Beto.propina_cents).toBeGreaterThan(by.Ana.propina_cents);
  });

  test("fondo común para apoyo: sale del total, exige personal de apoyo y suma exacta", async () => {
    await dia_con_propinas();
    expect((await get(`/rest-cobro/propinas/reparto?pool_pct=10`)).json.error).toBe("apoyo_requerido");
    const r = (await get(`/rest-cobro/propinas/reparto?regla=directa&pool_pct=10&apoyo=cocina1,cocina2`)).json.data;
    expect(r.fondo_comun_cents).toBe(400);
    const apoyo = r.filas.filter((f: any) => f.rol === "apoyo");
    expect(apoyo.map((f: any) => f.propina_cents)).toEqual([200, 200]);
    expect(r.filas.reduce((s: number, f: any) => s + f.propina_cents, 0)).toBe(4000);
    expect((await get(`/rest-cobro/propinas/reparto?pool_pct=150&apoyo=a`)).json.error).toBe("pool_invalido");
    expect((await get(`/rest-cobro/propinas/reparto?regla=otra`)).json.error).toBe("regla_invalida");
  });

  test("repartir guarda el pago, no se reparte dos veces la misma propina y aparece en el historial", async () => {
    await dia_con_propinas();
    const r = await post("/rest-cobro/propinas/repartir", { regla: "partes_iguales", desde: hoy(), hasta: hoy() });
    expect(r.status).toBe(201);
    expect(r.json.data.total_cents).toBe(4000);
    expect((await post("/rest-cobro/propinas/repartir", { regla: "directa" })).json.error).toBe("sin_propinas");
    const h = (await get("/rest-cobro/propinas/historial")).json;
    expect(h.total).toBe(1);
    // Una cuenta nueva sí entra en el siguiente reparto.
    const c3 = await cuenta({ table: "t3" });
    await cobrar(c3.id, [{ forma: "tarjeta", monto_cents: TOTAL, propina_cents: 500 }]);
    expect((await get("/rest-cobro/propinas/reparto?regla=partes_iguales")).json.data.total_cents).toBe(500);
  });

  test("el ajuste propinas_reparto_regla es la regla por omisión", async () => {
    await dia_con_propinas();
    await settings({ propinas_reparto_regla: "partes_iguales" });
    expect((await get("/rest-cobro/propinas/reparto")).json.data.regla).toBe("partes_iguales");
  });
});

describe("reportes de utilidad", () => {
  async function recetas() {
    // Taco: 2 tortillas de 100 c + 50 g de carne a 20 c/g (merma 10 %), rinde 1 → 100·2 + 50·1.1·20 = 1300
    await api.call("PUT", "/rest-recipe/platillo/p_taco", { lineas: [{ insumo_product_id: "tortilla", insumo_name: "Tortilla", cantidad: 2, costo_unitario_cents: 100 }, { insumo_product_id: "carne", insumo_name: "Carne", cantidad: 50, costo_unitario_cents: 20, merma_pct: 10 }], rendimiento: 1 });
  }

  test("ventas − costo de receta por platillo, categoría y total; sin receta se marca", async () => {
    await recetas();
    const c = await cuenta();
    await cobrar(c.id, [{ forma: "efectivo", monto_cents: TOTAL }]);
    const r = (await get("/rest-cobro/reportes/utilidad?por=platillo")).json.data;
    const taco = r.filas.find((f: any) => f.nombre === "Tacos");
    expect(taco).toMatchObject({ cantidad: 2, ventas_cents: 17000, costo_cents: 2600, utilidad_cents: 14400, sin_receta: false });
    expect(taco.margen_pct).toBeCloseTo(84.7, 1);
    const agua = r.filas.find((f: any) => f.nombre === "Agua");
    expect(agua).toMatchObject({ costo_cents: 0, sin_receta: true });
    expect(r.total).toMatchObject({ ventas_cents: 24500, costo_cents: 2600, utilidad_cents: 21900, ventas_sin_receta_cents: 7500 });
    expect(r.aviso).toContain("sin receta");
    const cat = (await get("/rest-cobro/reportes/utilidad?por=total")).json.data;
    expect(cat.filas).toHaveLength(1);
    expect(cat.filas[0].utilidad_cents).toBe(21900);
  });

  test("filtra por fechas y por periodo; ejes inválidos se rechazan; la propina no cuenta como venta", async () => {
    await recetas();
    const c = await cuenta();
    await cobrar(c.id, [{ forma: "tarjeta", monto_cents: TOTAL, propina_cents: 5000 }]);
    expect((await get("/rest-cobro/reportes/utilidad?desde=2020-01-01&hasta=2020-01-31")).json.data.total.ventas_cents).toBe(0);
    expect((await get(`/rest-cobro/reportes/utilidad?periodo=mes&por=total&desde=${hoy()}`)).json.data.filas[0].periodo).toBe(hoy().slice(0, 7));
    expect((await get("/rest-cobro/reportes/utilidad?por=mesero")).json.error).toBe("eje_invalido");
    expect((await get("/rest-cobro/reportes/utilidad?periodo=hora")).json.error).toBe("periodo_invalido");
    expect((await get("/rest-cobro/reportes/utilidad?por=total")).json.data.total.ventas_cents).toBe(24500);
  });

  test("gastos de caja (salidas) bajan la utilidad operativa; la lista paginada alimenta la página", async () => {
    await recetas();
    await post("/rest-cobro/caja/abrir", { fondo_inicial_cents: 100000 });
    await post("/rest-cobro/caja/movimiento", { tipo: "salida", monto_cents: 4000, concepto: "Gas" });
    const c = await cuenta();
    await cobrar(c.id, [{ forma: "efectivo", monto_cents: TOTAL }]);
    const t = (await get("/rest-cobro/reportes/utilidad?por=total")).json.data.total;
    expect(t.gastos_caja_cents).toBe(4000);
    expect(t.utilidad_operativa_cents).toBe(21900 - 4000);
    const lista = (await get("/rest-cobro/reportes/utilidad/lista?por=platillo")).json;
    expect(lista.total).toBe(3);
    expect(lista.data[0].id).toBeTruthy();
  });
});

describe("lealtad: clientes frecuentes y puntos", () => {
  async function cliente() {
    return (await post("/rest-customer/registrar", { name: "Marta", telefono: "(33) 1111-2222" })).json.data;
  }

  test("alta valida nombre y teléfono, normaliza y no duplica; búsqueda por nombre o teléfono", async () => {
    expect((await post("/rest-customer/registrar", { name: " " })).json.error).toBe("nombre_requerido");
    expect((await post("/rest-customer/registrar", { name: "X", telefono: "123" })).json.error).toBe("telefono_invalido");
    const m = await cliente();
    expect(m.telefono).toBe("3311112222");
    expect((await post("/rest-customer/registrar", { name: "Otra", telefono: "33 1111 2222" })).json.error).toBe("cliente_duplicado");
    expect((await get("/rest-customer/buscar?q=mart")).json.data).toHaveLength(1);
    expect((await get("/rest-customer/buscar?q=11112222")).json.data).toHaveLength(1);
  });

  test("apagado por defecto: no acumula; activo suma 1 punto por cada $10 al pagar y cuenta la visita", async () => {
    const m = await cliente();
    const c0 = await cuenta();
    await post(`/rest-customer/cuenta/${c0.id}`, { customer_id: m.id });
    await cobrar(c0.id, [{ forma: "efectivo", monto_cents: TOTAL }]);
    expect((await get(`/rest-customer/${m.id}/lealtad`)).json.data.cliente.puntos).toBe(0);

    await settings({ lealtad_activa: true });
    const c = await cuenta({ table: "t2" });
    await post(`/rest-customer/cuenta/${c.id}`, { telefono: "3311112222" });
    const r = await cobrar(c.id, [{ forma: "efectivo", monto_cents: TOTAL }]);
    expect(r.json.data.lealtad).toMatchObject({ puntos_ganados: 24, saldo: 24 });
    const e = (await get(`/rest-customer/${m.id}/lealtad`)).json.data;
    expect(e.cliente).toMatchObject({ puntos: 24, visitas: 1, gasto_total_cents: 24500 });
    expect(e.movimientos).toHaveLength(1);
    expect(e.nivel).toBe("Bronce");
    expect(e.siguiente_nivel.falta_cents).toBe(500000 - 24500);
  });

  test("niveles y puntos_de", () => {
    expect(nivel_de(0).clave).toBe("bronce");
    expect(nivel_de(500000).clave).toBe("plata");
    expect(nivel_de(1500000).clave).toBe("oro");
    expect(puntos_de(24500, 10, 1)).toBe(24);
    expect(puntos_de(24500, 10, 1.5)).toBe(36);
  });

  test("canje: paga con puntos (valor del ajuste), exige cliente, mínimo y saldo; los puntos pagados no generan puntos; anular los devuelve", async () => {
    await settings({ lealtad_activa: true, lealtad_canje_minimo: 50, lealtad_valor_punto_cents: 100 });
    const m = await cliente();
    await post(`/rest-customer/${m.id}/ajustar-puntos`, { puntos: 80, motivo: "Bienvenida" });
    const c = await cuenta();
    expect((await cobrar(c.id, [{ forma: "puntos", monto_cents: 5000 }])).json.error).toBe("cliente_lealtad_requerido");
    await post(`/rest-customer/cuenta/${c.id}`, { customer_id: m.id });
    expect((await cobrar(c.id, [{ forma: "puntos", monto_cents: 2000 }])).json.error).toBe("canje_minimo");
    expect((await cobrar(c.id, [{ forma: "puntos", monto_cents: 9000 }])).json.error).toBe("puntos_insuficientes");
    expect((await cobrar(c.id, [{ forma: "puntos", monto_cents: 5000, propina_cents: 100 }])).json.error).toBe("propina_con_puntos");
    const p = await cobrar(c.id, [{ forma: "puntos", monto_cents: 5000 }]);
    expect(p.status).toBe(201);
    expect(p.json.data.pagos[0].puntos_usados).toBe(50);
    expect((await get(`/rest-customer/${m.id}/lealtad`)).json.data.cliente.puntos).toBe(30);
    // Anular el pago devuelve los puntos.
    await post(`/rest-cobro/pago/${p.json.data.pagos[0].id}/anular`, { motivo: "Error de captura" });
    expect((await get(`/rest-customer/${m.id}/lealtad`)).json.data.cliente.puntos).toBe(80);
    // Pagar 5000 con puntos + resto en efectivo: solo el efectivo genera puntos.
    await cobrar(c.id, [{ forma: "puntos", monto_cents: 5000 }]);
    const fin = await cobrar(c.id, [{ forma: "efectivo", monto_cents: TOTAL - 5000 }]);
    expect(fin.json.data.lealtad.puntos_ganados).toBe(19);
    expect((await get(`/rest-cobro/${c.id}/documento?tipo=ticket_venta`)).json.data.pagos.map((x: any) => x.forma)).toContain("puntos");
  });

  test("ajuste manual exige motivo; la corte de caja no cuenta los puntos como efectivo; frecuentes ordena por visitas", async () => {
    await settings({ lealtad_activa: true, lealtad_canje_minimo: 0 });
    const m = await cliente();
    expect((await post(`/rest-customer/${m.id}/ajustar-puntos`, { puntos: 10, motivo: "" })).json.error).toBe("motivo_requerido");
    expect((await post(`/rest-customer/${m.id}/ajustar-puntos`, { puntos: -50, motivo: "Corrección" })).json.error).toBe("puntos_insuficientes");
    await post("/rest-cobro/caja/abrir", { fondo_inicial_cents: 0 });
    await post(`/rest-customer/${m.id}/ajustar-puntos`, { puntos: 200, motivo: "Regalo" });
    for (const t of ["t1", "t2"] as const) {
      const c = await cuenta({ table: t });
      await post(`/rest-customer/cuenta/${c.id}`, { customer_id: m.id });
      await cobrar(c.id, [{ forma: "puntos", monto_cents: 1000 }, { forma: "efectivo", monto_cents: TOTAL - 1000 }]);
    }
    expect((await get("/rest-cobro/caja/actual")).json.data.esperado_efectivo_cents).toBe((TOTAL - 1000) * 2);
    const fr = (await get("/rest-customer/frecuentes?minimo_visitas=2")).json.data;
    expect(fr).toHaveLength(1);
    expect(fr[0].visitas).toBe(2);
  });
});

describe("reservas y lista de espera", () => {
  const en = (min: number) => new Date(Date.now() + min * 60_000).toISOString();

  test("desactivadas por defecto", async () => {
    await seed_floor(api);
    expect((await post("/rest-reservation/reservar", { name: "Ana", personas: 2, fecha_hora: en(60) })).json.error).toBe("reservas_desactivadas");
  });

  test("reserva elige la mesa más chica que alcanza y no choca con otra del mismo horario", async () => {
    await settings({ reservas_activas: true });
    const { t1, t2, t3 } = await seed_floor(api); // capacidades 4, 2, 6
    const a = await post("/rest-reservation/reservar", { name: "Ana", personas: 2, fecha_hora: en(60), telefono: "3312345678" });
    expect(a.status).toBe(201);
    expect(a.json.data.table_id).toBe(t2.id);
    expect(a.json.data.estado).toBe("pendiente");
    expect(a.json.data.folio).toBe("RV-0001");
    const b = await post("/rest-reservation/reservar", { name: "Beto", personas: 2, fecha_hora: en(70) });
    expect(b.json.data.table_id).toBe(t1.id); // t2 ya está apartada
    const d = (await get(`/rest-reservation/disponibilidad?personas=2&fecha_hora=${encodeURIComponent(en(65))}`)).json.data;
    expect(d.map((x: any) => x.id)).toEqual([t3.id]);
    // 3 horas después sí queda libre.
    const later = (await get(`/rest-reservation/disponibilidad?personas=2&fecha_hora=${encodeURIComponent(en(300))}`)).json.data;
    expect(later).toHaveLength(3);
    expect((await post("/rest-reservation/reservar", { name: "Gran grupo", personas: 20, fecha_hora: en(60) })).json.error).toBe("sin_mesa_capacidad");
  });

  test("validaciones: nombre, personas, fecha, pasado y duración", async () => {
    await settings({ reservas_activas: true });
    await seed_floor(api);
    expect((await post("/rest-reservation/reservar", { name: "", personas: 2, fecha_hora: en(60) })).json.error).toBe("nombre_requerido");
    expect((await post("/rest-reservation/reservar", { name: "A", personas: 0, fecha_hora: en(60) })).json.error).toBe("personas_invalidas");
    expect((await post("/rest-reservation/reservar", { name: "A", personas: 2, fecha_hora: "mañana" })).json.error).toBe("fecha_invalida");
    expect((await post("/rest-reservation/reservar", { name: "A", personas: 2, fecha_hora: en(-300) })).json.error).toBe("fecha_pasada");
    expect((await post("/rest-reservation/reservar", { name: "A", personas: 2, fecha_hora: en(60), duracion_min: 5 })).json.error).toBe("duracion_invalida");
  });

  test("sin mesa libre entra a la lista de espera en orden; al cancelar se promueve al primero y se reordena", async () => {
    await settings({ reservas_activas: true });
    await seed_floor(api);
    const at = en(60);
    const llenas = [];
    for (const n of ["A", "B", "C"]) llenas.push((await post("/rest-reservation/reservar", { name: n, personas: 2, fecha_hora: at })).json.data);
    expect(llenas.map((r) => r.estado)).toEqual(["pendiente", "pendiente", "pendiente"]);
    const sin = (await post("/rest-reservation/reservar", { name: "D", personas: 2, fecha_hora: at, lista_espera: false }));
    expect(sin.status).toBe(409);
    const d = await post("/rest-reservation/reservar", { name: "D", personas: 2, fecha_hora: at });
    const e = await post("/rest-reservation/reservar", { name: "E", personas: 2, fecha_hora: at });
    expect([d.json.data.estado, d.json.data.posicion_espera, e.json.data.posicion_espera]).toEqual(["espera", 1, 2]);
    const cola = (await get("/rest-reservation/espera")).json.data;
    expect(cola.map((x: any) => [x.name, x.posicion])).toEqual([["D", 1], ["E", 2]]);
    expect(cola[0].espera_estimada_min).toBeGreaterThan(0);
    const can = await post(`/rest-reservation/${llenas[0].id}/cancelar`, { motivo: "Se enfermó" });
    expect(can.json.data.promovidas.map((p: any) => p.name)).toEqual(["D"]);
    expect(can.json.data.promovidas[0].estado).toBe("confirmada");
    expect((await get("/rest-reservation/espera")).json.data.map((x: any) => [x.name, x.posicion])).toEqual([["E", 1]]);
    expect((await post(`/rest-reservation/${llenas[1].id}/cancelar`, { motivo: "" })).json.error).toBe("motivo_requerido");
  });

  test("llegada sin reserva con mesa ocupada espera; confirmar, sentar abre la cuenta con los comensales y liga el cliente", async () => {
    await settings({ reservas_activas: true });
    const { t1, t2, t3 } = await seed_floor(api);
    const cli = (await post("/rest-customer/registrar", { name: "Rosa", telefono: "3377778888" })).json.data;
    const r = await post("/rest-reservation/reservar", { name: "Rosa", personas: 3, fecha_hora: en(30), customer_id: cli.id });
    expect(r.json.data.table_id).toBe(t1.id);
    expect((await post(`/rest-reservation/${r.json.data.id}/confirmar`)).json.data.estado).toBe("confirmada");
    expect((await post(`/rest-reservation/${r.json.data.id}/confirmar`)).json.error).toBe("estado_invalido");
    const s = await post(`/rest-reservation/${r.json.data.id}/sentar`, { waiters: [{ employee_id: "e1", employee_name: "Ana" }] });
    expect(s.status).toBe(201);
    expect(s.json.data.reserva.estado).toBe("sentada");
    expect(s.json.data.cuenta).toMatchObject({ table_id: t1.id, comensales: 3 });
    expect((await get(`/rest-cobro/${s.json.data.cuenta.id}/resumen`)).json.data.cuenta.customer_id).toBe(cli.id);
    expect((await post(`/rest-reservation/${r.json.data.id}/sentar`)).json.error).toBe("estado_invalido");
    // Con t1 abierta y t2/t3 ocupadas por una cuenta, un walk-in no encuentra lugar ahora.
    for (const t of [t2, t3]) await post("/rest-check/open", { table_id: t.id, comensales: 1 });
    const w = await post("/rest-reservation/reservar", { name: "Walk-in", personas: 2 });
    expect(w.json.data.estado).toBe("espera");
    expect(w.json.data.origen).toBe("sin_reserva");
  });

  test("no llegó: pasada la tolerancia el barrido libera la mesa y promueve a quien espera", async () => {
    await settings({ reservas_activas: true, reservas_tolerancia_min: 0 });
    await seed_floor(api);
    const ya = en(1);
    const filas = [];
    for (const n of ["A", "B", "C"]) filas.push((await post("/rest-reservation/reservar", { name: n, personas: 2, fecha_hora: ya })).json.data);
    const esp = (await post("/rest-reservation/reservar", { name: "Espera", personas: 2, fecha_hora: ya })).json.data;
    expect(esp.estado).toBe("espera");
    const { barrer_no_llegadas } = await import("./domain/reservas.ts");
    const out = await barrer_no_llegadas(api.data, null, Date.now() + 10 * 60_000);
    expect(out).toHaveLength(3);
    expect(out.every((o) => o.estado === "no_llego")).toBe(true);
    const lista = (await get("/rest-reservation")).json.data as any[];
    expect(lista.find((x) => x.name === "Espera").estado).toBe("confirmada");
  });

  test("agenda del día en hora de México", async () => {
    await settings({ reservas_activas: true });
    await seed_floor(api);
    await post("/rest-reservation/reservar", { name: "Cena", personas: 2, fecha_hora: en(120) });
    const a = (await get(`/rest-reservation/agenda?dia=${hoy()}`)).json.data as any[];
    const m = (await get(`/rest-reservation/agenda?dia=${new Date(Date.now() + 86_400_000 * 3).toLocaleDateString("sv-SE", { timeZone: "America/Mexico_City" })}`)).json.data;
    expect(m).toHaveLength(0);
    expect(a.length === 1 || a.length === 0).toBe(true); // 2 h después puede caer en el día siguiente cerca de medianoche
    expect((await get("/rest-reservation/agenda?dia=hoy")).json.error).toBe("dia_invalido");
  });
});

describe("multi-sucursal: menú central y consolidado", () => {
  async function sucursales() {
    const a = (await post("/rest-branch", { clave: "CEN", name: "Centro" })).json.data;
    const b = (await post("/rest-branch", { clave: "NOR", name: "Norte" })).json.data;
    return { a, b };
  }

  test("menú central: el precio base es de Almacén y cada sucursal lo cambia o apaga", async () => {
    const { a, b } = await sucursales();
    expect((await api.call("PUT", `/rest-branch/${a.id}/precios`, { items: [{ product_id: "p_taco", precio_cents: 9500 }, { product_id: "p_flan", disponible: false }] })).status).toBe(200);
    const mA = (await get(`/rest-branch/${a.id}/menu`)).json.data as any[];
    expect(mA.find((x) => x.product_id === "p_taco")).toMatchObject({ precio_central_cents: 8500, precio_sucursal_cents: 9500, distinto: true });
    expect(mA.find((x) => x.product_id === "p_flan").disponible).toBe(false);
    const tactil = (await get(`/rest-comanda/menu?branch_id=${a.id}`)).json.data;
    const platillos = tactil.flatMap((c: any) => c.items ?? c.platillos ?? c.productos ?? []);
    expect(JSON.stringify(tactil)).toContain("9500");
    expect(JSON.stringify(tactil)).not.toContain("Flan");
    expect(platillos).toBeDefined();
    // La otra sucursal conserva el precio central.
    expect(JSON.stringify((await get(`/rest-comanda/menu?branch_id=${b.id}`)).json.data)).toContain("8500");
    // null regresa al precio central.
    await api.call("PUT", `/rest-branch/${a.id}/precios`, { items: [{ product_id: "p_taco", precio_cents: null }] });
    expect(((await get(`/rest-branch/${a.id}/menu`)).json.data as any[]).find((x) => x.product_id === "p_taco").distinto).toBe(false);
  });

  test("validaciones de precios y sucursal; copiar menú a otras sucursales", async () => {
    const { a, b } = await sucursales();
    expect((await api.call("PUT", `/rest-branch/${a.id}/precios`, { items: [{ product_id: "p_taco", precio_cents: -1 }] })).json.error).toBe("precio_invalido");
    expect((await api.call("PUT", `/rest-branch/${a.id}/precios`, { items: [] })).json.error).toBe("items_requeridos");
    expect((await api.call("PUT", `/rest-branch/nadie/precios`, { items: [{ product_id: "p_taco", precio_cents: 1 }] })).json.error).toBe("sucursal_no_encontrada");
    await api.call("PUT", `/rest-branch/${a.id}/precios`, { items: [{ product_id: "p_taco", precio_cents: 9900 }, { product_id: "p_agua", precio_cents: 3500 }] });
    const cp = await post(`/rest-branch/${a.id}/copiar-menu`, { destinos: [b.id] });
    expect(cp.json.data).toEqual({ sucursales: 1, precios_copiados: 2 });
    expect(((await get(`/rest-branch/${b.id}/menu`)).json.data as any[]).find((x) => x.product_id === "p_agua").precio_sucursal_cents).toBe(3500);
    expect((await post(`/rest-branch/${a.id}/copiar-menu`, { destinos: [a.id] })).json.error).toBe("destino_invalido");
  });

  test("el pedido por QR/API usa el precio de la sucursal", async () => {
    const { a } = await sucursales();
    await api.call("PUT", `/rest-branch/${a.id}/precios`, { items: [{ product_id: "p_taco", precio_cents: 9500 }] });
    const { load_menu } = await import("./domain/menu.ts");
    expect((await load_menu(a.id, api.data)).find((m) => m.id === "p_taco")!.price_cents).toBe(9500);
    expect((await load_menu(a.id)).find((m) => m.id === "p_taco")!.price_cents).toBe(8500);
  });

  test("consolidado: ventas, costo, utilidad, propinas y cuenta promedio por sucursal y total de la cadena", async () => {
    const { a, b } = await sucursales();
    await api.call("PUT", "/rest-recipe/platillo/p_taco", { lineas: [{ insumo_product_id: "t", cantidad: 1, costo_unitario_cents: 1000 }], rendimiento: 1 });
    const c1 = await cuenta({ branch_id: a.id });
    await cobrar(c1.id, [{ forma: "efectivo", monto_cents: TOTAL, propina_cents: 1000 }]);
    const c2 = await cuenta({ table: "t2", branch_id: a.id, lines: [["p_agua", "Agua", 1, 3000]] });
    await cobrar(c2.id, [{ forma: "tarjeta", monto_cents: 3000 }]);
    const c3 = await cuenta({ table: "t3", branch_id: b.id, lines: [["p_flan", "Flan", 2, 4500]] });
    await cobrar(c3.id, [{ forma: "tarjeta", monto_cents: 9000, propina_cents: 900 }]);
    const r = (await get("/rest-cobro/reportes/consolidado")).json.data;
    const fa = r.filas.find((f: any) => f.sucursal === "Centro");
    const fb = r.filas.find((f: any) => f.sucursal === "Norte");
    expect(fa).toMatchObject({ tickets: 2, ventas_cents: 27500, costo_cents: 2000, utilidad_cents: 25500, propinas_cents: 1000, ticket_promedio_cents: 13750 });
    expect(fb).toMatchObject({ tickets: 1, ventas_cents: 9000, costo_cents: 0, propinas_cents: 900 });
    expect(r.total).toMatchObject({ tickets: 3, ventas_cents: 36500, costo_cents: 2000, utilidad_cents: 34500, propinas_cents: 1900, ticket_promedio_cents: 12167 });
    expect(r.total.formas).toEqual({ efectivo: 24500, tarjeta: 12000 });
    expect(fa.participacion_pct + fb.participacion_pct).toBeCloseTo(100, 0);
    const solo = (await get(`/rest-cobro/reportes/consolidado?sucursales=${b.id}`)).json.data;
    expect(solo.filas).toHaveLength(1);
    expect((await get("/rest-cobro/reportes/consolidado?periodo=semana")).json.error).toBe("periodo_invalido");
    expect((await get("/rest-cobro/reportes/consolidado/lista")).json.total).toBe(2);
  });

  test("la utilidad se puede ver por sucursal", async () => {
    const { a, b } = await sucursales();
    const c1 = await cuenta({ branch_id: a.id });
    await cobrar(c1.id, [{ forma: "efectivo", monto_cents: TOTAL }]);
    const c2 = await cuenta({ table: "t2", branch_id: b.id, lines: [["p_flan", "Flan", 1, 4500]] });
    await cobrar(c2.id, [{ forma: "efectivo", monto_cents: 4500 }]);
    const u = (await get("/rest-cobro/reportes/utilidad?por=sucursal")).json.data;
    expect(u.filas.map((f: any) => [f.nombre, f.ventas_cents])).toEqual([["Centro", 24500], ["Norte", 4500]]);
  });
});
