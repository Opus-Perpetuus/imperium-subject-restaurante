import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { make_api } from "./test-kit.ts";
import { parse_money_cents, detect_mapping } from "./domain/importar.ts";
import { parse_delimited } from "./domain/tabular.ts";
import { read_xlsx } from "./domain/xlsx.ts";
import { set_product_sink } from "./domain/importar.ts";

/** Arma un .xlsx real (zip con XML, hoja 1 y cadenas compartidas) para probar el lector. */
function make_xlsx(rows: Array<Array<string | number>>): Buffer {
  const strings: string[] = [];
  const sidx = (s: string) => {
    let i = strings.indexOf(s);
    if (i < 0) i = strings.push(s) - 1;
    return i;
  };
  const col = (n: number) => String.fromCharCode(65 + n);
  const sheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows
    .map(
      (r, ri) =>
        `<row r="${ri + 1}">${r
          .map((v, ci) => (v === "" ? "" : typeof v === "number" ? `<c r="${col(ci)}${ri + 1}"><v>${v}</v></c>` : `<c r="${col(ci)}${ri + 1}" t="s"><v>${sidx(v)}</v></c>`))
          .join("")}</row>`,
    )
    .join("")}</sheetData></worksheet>`;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const shared = `<?xml version="1.0"?><sst>${strings.map((s) => `<si><t>${esc(s)}</t></si>`).join("")}</sst>`;
  const files: Array<[string, Buffer]> = [
    ["[Content_Types].xml", Buffer.from("<Types/>")],
    ["xl/worksheets/sheet1.xml", Buffer.from(sheet)],
    ["xl/sharedStrings.xml", Buffer.from(shared)],
  ];
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, raw] of files) {
    const data = deflateRawSync(raw);
    const nb = Buffer.from(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nb.length, 26);
    locals.push(lh, nb, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nb.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, nb);
    offset += lh.length + nb.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

describe("importar: lectores y formatos", () => {
  test("lee un .xlsx real (cadenas compartidas, celdas vacías, números, acentos)", () => {
    const rows = read_xlsx(make_xlsx([["Producto", "Precio", "Categoría"], ["Tacos & más", 85.5, "Tacos"], ["Flan", "", "Postres"]]));
    expect(rows).toEqual([["Producto", "Precio", "Categoría"], ["Tacos & más", "85.5", "Tacos"], ["Flan", "", "Postres"]]);
    expect(() => read_xlsx(Buffer.from("no soy un zip"))).toThrow();
  });

  test("CSV con comillas, punto y coma o tabulador", () => {
    expect(parse_delimited('a,b\n"x, y","di ""hola"""\n')).toEqual([["a", "b"], ["x, y", 'di "hola"']]);
    expect(parse_delimited("a;b\r\n1;2\r\n")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parse_delimited("a\tb\n1\t2")).toEqual([["a", "b"], ["1", "2"]]);
  });

  test("precios: pesos con símbolo, miles y coma decimal", () => {
    expect(parse_money_cents("$1,234.50")).toBe(123450);
    expect(parse_money_cents("1.234,50")).toBe(123450);
    expect(parse_money_cents("85")).toBe(8500);
    expect(parse_money_cents("85,5")).toBe(8550);
    expect(parse_money_cents("1,200")).toBe(120000);
    expect(parse_money_cents("")).toBeNull();
    expect(parse_money_cents("abc")).toBeNull();
  });

  test("reconoce encabezados en español, de Excel y de Abacre (inglés), aunque no estén en la fila 1", () => {
    const abacre = [["Abacre Restaurant POS"], [""], ["Menu Item", "Menu Group", "Price 1", "Cost", "Printer"], ["Tacos", "Comida", "85", "30", "Cocina"]];
    const m = detect_mapping(abacre);
    expect(m.header_row).toBe(2);
    expect(m.mapeo).toMatchObject({ nombre: 0, categoria: 1, precio: 2, costo: 3, estacion: 4 });
    expect(detect_mapping([["Código", "Platillo", "Precio de venta", "Categoría"]]).mapeo).toMatchObject({ codigo: 0, nombre: 1, precio: 2, categoria: 3 });
    expect(() => detect_mapping([["a", "b"], ["1", "2"]])).toThrow();
  });
});

describe("importar: previsualizar y aplicar", () => {
  const csv = "Código;Platillo;Precio;Categoría;Activo\nT1;Tacos al pastor;$95.00;Tacos;sí\nB1;Agua de jamaica;30;Bebidas;sí\nB1;Agua de jamaica;30;Bebidas;sí\nX1;;10;Otros;sí\nX2;Mole;abc;Otros;sí\nF1;Flan;45;Postres;no\n";

  test("previsualiza sin escribir en Almacén: nuevos, actualizar (mismo nombre), repetidos y errores", async () => {
    const api = make_api(); // el menú de prueba ya tiene «Tacos al pastor», «Agua de horchata», «Flan»
    const sunk: any[] = [];
    set_product_sink(async (p) => (sunk.push(p), { product_id: "nuevo" }));
    try {
      const r = await api.call("POST", "/rest-importar/previsualizar", { origen: "abacre", archivo: "menu.csv", contenido: csv });
      expect(r.status).toBe(201);
      expect(r.json.data.resumen).toMatchObject({ total: 6, nuevos: 1, actualizar: 2, omitidos: 1, errores: 2 });
      expect(r.json.data.resumen.columnas_reconocidas).toMatchObject({ nombre: "Platillo", precio: "Precio" });
      const by = (n: string) => r.json.data.items.find((i: any) => i.nombre === n);
      expect(by("Tacos al pastor")).toMatchObject({ estado: "actualizar", product_id: "p_taco", precio_cents: 9500 });
      expect(by("Flan")).toMatchObject({ estado: "actualizar", activo: false });
      expect(r.json.data.items.filter((i: any) => i.estado === "error").map((i: any) => i.error)).toEqual(["Falta el nombre", "Precio inválido: «abc»"]);
      expect(r.json.data.items.find((i: any) => i.estado === "omitido").error).toContain("fila 3");
      expect(sunk.length).toBe(0);
    } finally {
      set_product_sink(null);
    }
  });

  test("aplicar manda a Almacén lo importable; si algo falla se reintenta sin repetir lo aplicado", async () => {
    const api = make_api();
    const calls: string[] = [];
    let fail = true;
    set_product_sink(async (p) => {
      calls.push(`${p.product_id ?? "+"}:${p.nombre}`);
      if (fail && p.nombre === "Agua de jamaica") throw new Error("Almacén no responde");
      return { product_id: p.product_id ?? `n_${p.codigo}` };
    });
    try {
      const prev = (await api.call("POST", "/rest-importar/previsualizar", { contenido: csv })).json.data;
      const a = await api.call("POST", `/rest-importar/${prev.id}/aplicar`);
      expect(a.json.data).toMatchObject({ aplicados: 2, errores: 1, pendientes: 3 });
      expect(a.json.data.batch.estado).toBe("con_errores");
      fail = false;
      const b = await api.call("POST", `/rest-importar/${prev.id}/aplicar`);
      expect(b.json.data).toMatchObject({ aplicados: 3, errores: 0 });
      expect(b.json.data.batch.estado).toBe("aplicado");
      expect(calls.filter((c) => c.includes("Tacos")).length).toBe(1); // no se repite lo ya aplicado
      const det = (await api.call("GET", `/rest-importar/${prev.id}`)).json.data;
      expect(det.items.find((i: any) => i.nombre === "Agua de jamaica" && i.estado === "aplicado")).toMatchObject({ product_id: "n_B1" });
      expect((await api.call("GET", "/rest-importar")).json.total_elementos).toBe(1);
    } finally {
      set_product_sink(null);
    }
  });

  test("importa un .xlsx en base64 igual que un CSV y rechaza archivos malos", async () => {
    const api = make_api();
    const xlsx = make_xlsx([["Producto", "Precio venta", "Familia"], ["Chilaquiles", 120, "Desayunos"], ["Café", "35", "Bebidas"]]);
    const r = await api.call("POST", "/rest-importar/previsualizar", { origen: "excel", archivo: "menu.xlsx", contenido_base64: xlsx.toString("base64") });
    expect(r.status).toBe(201);
    expect(r.json.data.formato).toBe("xlsx");
    expect(r.json.data.items.map((i: any) => [i.nombre, i.precio_cents, i.categoria, i.estado])).toEqual([["Chilaquiles", 12000, "Desayunos", "nuevo"], ["Café", 3500, "Bebidas", "nuevo"]]);
    expect((await api.call("POST", "/rest-importar/previsualizar", {})).json.error).toBe("sin_contenido");
    expect((await api.call("POST", "/rest-importar/previsualizar", { contenido: "a,b\n1,2\n" })).json.error).toBe("sin_encabezado");
    expect((await api.call("POST", "/rest-importar/previsualizar", { archivo: "x.xlsx", contenido: "texto" })).json.error).toBe("xlsx_invalido");
    expect((await api.call("POST", "/rest-importar/previsualizar", { contenido: "Producto,Precio\n" })).json.error).toBe("sin_filas");
    expect((await api.call("POST", "/rest-importar/nope/aplicar")).json.error).toBe("lote_no_encontrado");
  });
});
