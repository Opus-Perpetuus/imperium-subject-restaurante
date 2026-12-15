import { describe, expect, test } from "bun:test";
import { encode_cp858, Ticket } from "./domain/escpos.ts";
import { make_api, seed_floor } from "./test-kit.ts";

const has = (b: Uint8Array, seq: number[]) => {
  for (let i = 0; i + seq.length <= b.length; i++) if (seq.every((v, j) => b[i + j] === v)) return true;
  return false;
};
const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, "base64"));

describe("codificador ESC/POS y Star", () => {
  test("español en CP858 y respaldo sin acentos desconocidos", () => {
    expect(encode_cp858("Piña ¿Té?")).toEqual([0x50, 0x69, 0xa4, 0x61, 0x20, 0xa8, 0x54, 0x82, 0x3f]);
    expect(encode_cp858("→")).toEqual([0x2d, 0x3e]);
    expect(encode_cp858("ç")[0]).toBe(0x63);
  });

  test("ESC/POS genérico: init, página 858, alineación, tamaño GS !, corte GS V", () => {
    const b = new Ticket(42, "generico").align("center").bold().size(2, 2).line("Hola").cut().to_bytes();
    expect(has(b, [0x1b, 0x40, 0x1b, 0x74, 19])).toBe(true);
    expect(has(b, [0x1b, 0x61, 1])).toBe(true);
    expect(has(b, [0x1b, 0x45, 1])).toBe(true);
    expect(has(b, [0x1d, 0x21, 0x11])).toBe(true);
    expect(has(b, [0x1d, 0x56, 66, 3])).toBe(true);
  });

  test("Star Line Mode: ESC GS t 4, ESC GS a, ESC E/F, ESC i, ESC d; sin comandos GS de Epson", () => {
    const b = new Ticket(42, "star_line").align("right").bold().bold(false).size(2, 3).cut().to_bytes();
    expect(has(b, [0x1b, 0x1d, 0x74, 4])).toBe(true);
    expect(has(b, [0x1b, 0x1d, 0x61, 2])).toBe(true);
    expect(has(b, [0x1b, 0x45])).toBe(true);
    expect(has(b, [0x1b, 0x46])).toBe(true);
    expect(has(b, [0x1b, 0x69, 2, 1])).toBe(true); // alto 3 → 2, ancho 2 → 1
    expect(has(b, [0x1b, 0x64, 3])).toBe(true);
    expect(has(b, [0x1d, 0x56])).toBe(false);
    expect(has(b, [0x1b, 0x74, 19])).toBe(false);
  });

  test("Star en modo ESC/POS usa los mismos comandos que ESC/POS", () => {
    const a = new Ticket(32, "star_escpos").bold().line("x").cut().to_bytes();
    const g = new Ticket(32, "generico").bold().line("x").cut().to_bytes();
    expect(Buffer.from(a).equals(Buffer.from(g))).toBe(true);
  });

  test("pair y wrap respetan el ancho; con texto doble caben la mitad de columnas", () => {
    const t = new Ticket(32).pair("2 Tacos", "$170.00").wrap("una nota bastante larga que no cabe en un renglón de treinta y dos", 2);
    for (const l of t.to_text().split("\n")) expect(l.length).toBeLessThanOrEqual(32);
    expect(new Ticket(32).size(2, 2).rule().to_text().length).toBe(16);
  });

  test("QR: ESC/POS GS ( k y Star ESC GS y", () => {
    expect(has(new Ticket(42).qr("https://x.mx").to_bytes(), [0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30])).toBe(true);
    expect(has(new Ticket(42, "star_line").qr("https://x.mx").to_bytes(), [0x1b, 0x1d, 0x79, 0x50])).toBe(true);
  });
});

async function setup() {
  const api = make_api();
  const { t1 } = await seed_floor(api);
  const cocina = (await api.call("POST", "/rest-station", { name: "Cocina" })).json.data;
  await api.call("PUT", "/rest-settings/values", { values: { negocio_nombre: "Tacos Alba", propinas_sugeridas: [10, 15] } });
  const check = (await api.call("POST", "/rest-check/open", { table_id: t1.id, waiters: [{ employee_id: "e1", employee_name: "Ana" }] })).json.data;
  const l1 = (await api.call("POST", "/rest-check-line", { check_id: check.id, product_id: "p_taco", product_name: "Tacos al pastor", cantidad: 2, precio_cents: 8500, station_id: cocina.id, notas: "sin piña" })).json.data;
  await api.call("POST", "/rest-check-line", { check_id: check.id, product_id: "p_agua", product_name: "Agua de horchata", cantidad: 1, precio_cents: 3000 });
  await api.call("POST", `/rest-check/${check.id}/confirm`);
  return { api, check, cocina, l1 };
}
const imprimir = (api: any, id: string, body: unknown) => api.call("POST", `/rest-impresion/${id}/imprimir`, body);

describe("plantillas de impresión", () => {
  test("perfiles: Star trae el VID USB 0x0519", async () => {
    const { api } = await setup();
    const r = await api.call("GET", "/rest-impresion/perfiles");
    expect(r.json.data.map((p: any) => p.id)).toEqual(["generico", "star_escpos", "star_line"]);
    expect(r.json.data[2].usb_vendor_id).toBe(0x0519);
    expect(r.json.documentos).toEqual(["orden_cocina", "precuenta", "ticket_venta", "comprobante"]);
  });

  test("orden de cocina: sin precios, con marca y notas; imprimir registra; la vista previa no", async () => {
    const { api, check, cocina } = await setup();
    const prev = await api.call("GET", `/rest-impresion/${check.id}/vista-previa?documento=orden_cocina&station_id=${cocina.id}&columnas=32`);
    expect(prev.status).toBe(200);
    expect((await api.call("GET", "/rest-print-log")).json.data.length).toBe(0);
    const r = await imprimir(api, check.id, { documento: "orden_cocina", station_id: cocina.id, perfil: "star_line", columnas: 32 });
    expect(r.status).toBe(200);
    const d = r.json.data;
    expect(d.perfil).toBe("star_line");
    expect(d.columnas).toBe(32);
    expect(d.texto).toContain("*** NUEVO ***");
    expect(d.texto).toContain("2 x Tacos al pastor");
    expect(d.texto).toContain("* sin piña");
    expect(d.texto).not.toContain("$");
    expect(has(bytes(d.bytes_base64), [0x1b, 0x1d, 0x74, 4])).toBe(true);
    for (const l of d.texto.split("\n")) expect(l.length).toBeLessThanOrEqual(32);
    expect((await api.call("GET", "/rest-print-log")).json.data.length).toBe(1);
    // reimprimir: sale completo, marcado como reimpresión y sin etiquetas NUEVO
    const again = (await imprimir(api, check.id, { documento: "orden_cocina", station_id: cocina.id })).json.data;
    expect(again.reimpresion).toBe(true);
    expect(again.texto).toContain("REIMPRESIÓN");
    expect(again.texto).not.toContain("***");
  });

  test("la estación fija su perfil y ancho; el parámetro los pisa", async () => {
    const { api, check, cocina } = await setup();
    await api.call("PATCH", `/rest-station/${cocina.id}`, { printer_perfil: "star_escpos", printer_columnas: 32 });
    const a = (await api.call("GET", `/rest-impresion/${check.id}/vista-previa?documento=orden_cocina&station_id=${cocina.id}`)).json.data;
    expect([a.perfil, a.columnas]).toEqual(["star_escpos", 32]);
    const b = (await api.call("GET", `/rest-impresion/${check.id}/vista-previa?documento=orden_cocina&station_id=${cocina.id}&perfil=generico&columnas=48`)).json.data;
    expect([b.perfil, b.columnas]).toEqual(["generico", 48]);
    await api.call("PUT", "/rest-settings/values", { values: { impresora_perfil: "star_line", impresora_columnas: 48 } });
    const c = (await api.call("GET", `/rest-impresion/${check.id}/vista-previa?documento=precuenta`)).json.data;
    expect([c.perfil, c.columnas]).toEqual(["star_line", 48]);
  });

  test("precuenta: consumo, subtotal, propinas sugeridas y leyenda; reimpresión marcada", async () => {
    const { api, check } = await setup();
    const r = await imprimir(api, check.id, { documento: "precuenta" });
    const t = r.json.data.texto;
    expect(t).toContain("Tacos Alba");
    expect(t).toContain("PRECUENTA");
    expect(t).toContain("2 Tacos al pastor");
    expect(t).toContain("$170.00");
    expect(t).toContain("SUBTOTAL");
    expect(t).toContain("$200.00");
    expect(t).toContain("10%");
    expect(t).toContain("$20.00");
    expect(t).toContain("15%");
    expect(t).toContain("NO ES COMPROBANTE DE PAGO");
    expect(r.json.data.reimpresion).toBe(false);
    expect((await imprimir(api, check.id, { documento: "precuenta" })).json.data.reimpresion).toBe(true);
    const aud = (await api.call("GET", `/rest-check/${check.id}/audit`)).json.data.filter((a: any) => a.accion === "precuenta");
    expect(aud.length).toBe(2);
  });

  test("ticket de venta: solo con cuenta pagada; pagos mixtos, propina y cambio; cajón opcional", async () => {
    const { api, check } = await setup();
    expect((await imprimir(api, check.id, { documento: "ticket_venta" })).json.error).toBe("cuenta_sin_cobrar");
    await api.call("POST", "/rest-payment", { check_id: check.id, forma: "efectivo", monto_cents: 10000 });
    await api.call("POST", "/rest-payment", { check_id: check.id, forma: "tarjeta", monto_cents: 12000, propina_cents: 2000 });
    await api.call("POST", `/rest-check/${check.id}/state`, { estado: "por_cobrar" });
    await api.call("POST", `/rest-check/${check.id}/state`, { estado: "pagada" });
    await api.call("PUT", "/rest-settings/values", { values: { abrir_cajon_al_cobrar: true } });
    const r = (await imprimir(api, check.id, { documento: "ticket_venta" })).json.data;
    expect(r.texto).toContain("TICKET DE VENTA");
    expect(r.texto).toMatch(/Propina\s+\$20\.00/);
    expect(r.texto).toMatch(/TOTAL\s+\$220\.00/);
    expect(r.texto).toMatch(/efectivo\s+\$100\.00/);
    expect(r.texto).toMatch(/tarjeta\s+\$120\.00/);
    expect(r.texto).not.toContain("Cambio");
    expect(has(bytes(r.bytes_base64), [0x1b, 0x70, 0, 25, 250])).toBe(true);
    expect(r.texto).toContain("Gracias por su visita");
  });

  test("comprobante: pide uuid; imprime datos del CFDI y QR", async () => {
    const { api, check } = await setup();
    expect((await imprimir(api, check.id, { documento: "comprobante" })).json.error).toBe("sin_cfdi");
    const cfdi = { uuid: "6128396F-C09B-4EC6-8699-43C5F7E3B230", rfc_emisor: "AAA010101AAA", rfc_receptor: "XAXX010101000", nombre_receptor: "Público en general", total: 220, qr_url: "https://verificacfdi.facturaelectronica.sat.gob.mx/" };
    const r = (await imprimir(api, check.id, { documento: "comprobante", cfdi, perfil: "star_line" })).json.data;
    expect(r.texto).toContain("CFDI 4.0");
    expect(r.texto).toContain(cfdi.uuid.slice(0, 20));
    expect(r.texto).toContain("$220.00");
    expect(has(bytes(r.bytes_base64), [0x1b, 0x1d, 0x79, 0x50])).toBe(true);
  });

  test("documento inválido: 400", async () => {
    const { api, check } = await setup();
    expect((await imprimir(api, check.id, { documento: "nada" })).status).toBe(400);
  });
});
