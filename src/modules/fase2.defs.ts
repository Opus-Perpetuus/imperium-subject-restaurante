import { define_module, define_routes } from "@opus-perpetuus/imperium-core-kit";
import { add_entry, close_count, count_view, live_theoretical, open_count, set_count_lines, TIPOS_ENTRADA } from "../domain/inventario.ts";
import { apply_import, ORIGENES, preview_import, type ParseInput } from "../domain/importar.ts";
import { list_waste, MOTIVOS_MERMA, record_waste, retry_waste, waste_summary, type WasteInput } from "../domain/mermas.ts";
import { rest_import_tables, rest_stock_tables, rest_waste_tables } from "../tables.integraciones.ts";

/** Fase 2 de #497: mermas, inventario teórico vs físico e importación de menú/productos. */

const waste_routes = define_routes({
  "GET /rest-merma/motivos": async () => ({ data: MOTIVOS_MERMA }),
  "GET /rest-merma/resumen": async (ctx) => ({
    data: await waste_summary(ctx.data, { branch_id: ctx.query.get("branch_id") ?? undefined, desde: ctx.query.get("desde") ?? undefined, hasta: ctx.query.get("hasta") ?? undefined, motivo: ctx.query.get("motivo") ?? undefined }),
  }),
  "GET /rest-merma": async (ctx) => {
    const rows = await list_waste(ctx.data, { branch_id: ctx.query.get("branch_id") ?? undefined, desde: ctx.query.get("desde") ?? undefined, hasta: ctx.query.get("hasta") ?? undefined, motivo: ctx.query.get("motivo") ?? undefined });
    return { data: rows, total_elementos: rows.length };
  },
  "POST /rest-merma": async (ctx) => ctx.created(await record_waste(ctx.data, ctx.actor, await ctx.body<WasteInput>())),
  "POST /rest-merma/reintentar": async (ctx) => ({ data: await retry_waste(ctx.data) }),
});

export const waste_module = define_module({
  resource: "rest-merma",
  labels: { singular: "Merma", plural: "Mermas", read: "Ver mermas", write: "Registrar mermas" },
  routes: waste_routes,
  tables: rest_waste_tables,
  pages: [],
  menu: [],
});

const stock_routes = define_routes({
  "GET /rest-inventario/tipos-entrada": async () => ({ data: TIPOS_ENTRADA }),
  "POST /rest-inventario/entradas": async (ctx) => ctx.created(await add_entry(ctx.data, ctx.actor, await ctx.body())),
  "GET /rest-inventario/entradas": async (ctx) => {
    const rows = await ctx.data.findMany("rest_stock_entry", { orderBy: { created_at: "desc" }, limit: 2000 });
    return { data: rows, total_elementos: rows.length };
  },
  "GET /rest-inventario/teorico": async (ctx) => ({ data: await live_theoretical(ctx.data, ctx.query.get("branch_id") ?? "") }),
  "GET /rest-inventario/conteos": async (ctx) => {
    const rows = await ctx.data.findMany("rest_stock_count", { orderBy: { created_at: "desc" }, limit: 500 });
    return { data: rows, total_elementos: rows.length };
  },
  "POST /rest-inventario/conteos": async (ctx) => {
    const b = await ctx.body<{ branch_id?: string; ciego?: boolean; notas?: string }>();
    return ctx.created(await open_count(ctx.data, ctx.actor, b));
  },
  "GET /rest-inventario/conteos/:id": async (ctx) => ({ data: await count_view(ctx.data, ctx.params.id!) }),
  "PUT /rest-inventario/conteos/:id/lineas": async (ctx) => {
    const b = await ctx.body<{ lineas?: Array<{ insumo_product_id: string; insumo_name?: string; unidad?: string; fisico: number; notas?: string }> }>();
    await set_count_lines(ctx.data, ctx.actor, ctx.params.id!, b.lineas ?? []);
    return { data: await count_view(ctx.data, ctx.params.id!) };
  },
  "POST /rest-inventario/conteos/:id/cerrar": async (ctx) => ({ data: await close_count(ctx.data, ctx.actor, ctx.params.id!) }),
});


export const stock_module = define_module({
  resource: "rest-inventario",
  labels: { singular: "Inventario", plural: "Inventario teórico vs físico", read: "Ver inventario y conteos", write: "Registrar entradas y conteos" },
  routes: stock_routes,
  tables: rest_stock_tables,
  pages: [],
  menu: [],
});

const import_routes = define_routes({
  "GET /rest-importar/origenes": async () => ({ data: ORIGENES }),
  "POST /rest-importar/previsualizar": async (ctx) => {
    const b = await ctx.body<ParseInput & { branch_id?: string }>();
    const { batch, items } = await preview_import(ctx.data, ctx.actor, b);
    return ctx.created({ ...batch, items });
  },
  "GET /rest-importar": async (ctx) => {
    const rows = await ctx.data.findMany("rest_import_batch", { orderBy: { created_at: "desc" }, limit: 200 });
    return { data: rows, total_elementos: rows.length };
  },
  "GET /rest-importar/:id": async (ctx) => {
    const batch = await ctx.data.findOne("rest_import_batch", { id: ctx.params.id! });
    if (!batch) return ctx.json({ error: "lote_no_encontrado", message: "El lote de importación no existe" }, 404);
    const items = (await ctx.data.findMany("rest_import_item", { where: { batch_id: ctx.params.id! }, limit: 10000 })).sort((a, b) => Number(a.fila) - Number(b.fila));
    return { data: { ...batch, items } };
  },
  "POST /rest-importar/:id/aplicar": async (ctx) => ({ data: await apply_import(ctx.data, ctx.actor, ctx.params.id!) }),
});

export const import_module = define_module({
  resource: "rest-importar",
  labels: { singular: "Importación", plural: "Importar menú y productos", read: "Ver importaciones", write: "Importar menú y productos" },
  routes: import_routes,
  tables: rest_import_tables,
  pages: [],
  menu: [],
});
