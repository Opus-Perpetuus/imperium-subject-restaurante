import { define_module, define_routes } from "@opus-perpetuus/imperium-core-kit";
import { DOCUMENTOS, printer_profiles, render_document, type Cfdi, type Documento } from "../domain/documents.ts";

/** Impresión de documentos (plan §7): bytes ESC/POS / Star para el puente nativo de escritorio. */
const routes = define_routes({
  "GET /rest-impresion/perfiles": async () => ({ data: printer_profiles(), documentos: DOCUMENTOS }),
  "GET /rest-impresion/:id/vista-previa": async (ctx) => {
    const documento = (ctx.query.get("documento") ?? "orden_cocina") as Documento;
    return { data: await render_document(ctx.data, ctx.actor, ctx.params.id!, { documento, station_id: ctx.query.get("station_id") || null, perfil: ctx.query.get("perfil"), columnas: ctx.query.get("columnas") }, false) };
  },
  "POST /rest-impresion/:id/imprimir": async (ctx) => {
    const b = await ctx.body<{ documento?: Documento; station_id?: string | null; perfil?: string; columnas?: number; cfdi?: Cfdi | null }>();
    return { data: await render_document(ctx.data, ctx.actor, ctx.params.id!, { documento: b.documento ?? "orden_cocina", station_id: b.station_id, perfil: b.perfil, columnas: b.columnas, cfdi: b.cfdi }, true) };
  },
});

export const impresion_module = define_module({
  resource: "rest-impresion",
  labels: { singular: "Impresión", plural: "Impresiones", read: "Ver plantillas de impresión", write: "Imprimir documentos" },
  routes,
  tables: [],
  pages: [],
  menu: [],
});
