import { build_feature_shell_page, define_module, define_routes, nox_view_list_page, nox_view_list_query } from "@opus-perpetuus/imperium-core-kit";
import { abrir_caja, caja_actual, cerrar_caja, movimiento_caja } from "../domain/caja.ts";
import { anular_pago, aplicar_lista, division, documento, imprimir_documento, pagar, precuenta, price_in_list, resumen, type DivisionModo } from "../domain/cobro.ts";
import { asignar_cliente, solicitar_factura } from "../domain/factura.ts";
import { reporte } from "../domain/reportes.ts";
import { rule_error } from "../domain/errors.ts";
import { rest_cash_tables, rest_price_list_tables } from "../tables.cobro.ts";
import { API, SLUG, SUBJECT_ID, crud_module } from "./helpers.kit.ts";

const tipo_doc = (v: string | null | undefined) => {
  if (v !== "precuenta" && v !== "ticket_venta") throw rule_error("documento_invalido", "Documento: precuenta o ticket_venta", 400);
  return v;
};

const cobro_routes = define_routes({
  "GET /rest-cobro/caja/actual": async (ctx) => ({ data: await caja_actual(ctx.data, ctx.query.get("branch_id") ?? "") }),
  "GET /rest-cobro/caja/historial": async (ctx) => {
    const { page, page_size } = nox_view_list_query(ctx.query);
    const rows = (await ctx.data.findMany("rest_cash_session", { limit: 5000 })).sort((a, b) => String(b.abierta_en).localeCompare(String(a.abierta_en)));
    const out = nox_view_list_page(rows, page, page_size);
    return { data: out.data, total: out.total, total_elementos: out.total };
  },
  "POST /rest-cobro/caja/abrir": async (ctx) => ctx.created(await abrir_caja(ctx.data, ctx.actor, await ctx.body())),
  "POST /rest-cobro/caja/movimiento": async (ctx) => ctx.created(await movimiento_caja(ctx.data, ctx.actor, await ctx.body())),
  "POST /rest-cobro/caja/cerrar": async (ctx) => ({ data: await cerrar_caja(ctx.data, ctx.actor, await ctx.body()) }),
  "GET /rest-cobro/reportes": async (ctx) => ({
    data: await reporte(ctx.data, {
      periodo: ctx.query.get("periodo") ?? undefined,
      por: ctx.query.get("por") ?? undefined,
      desde: ctx.query.get("desde") ?? undefined,
      hasta: ctx.query.get("hasta") ?? undefined,
      branch_id: ctx.query.get("branch_id") ?? undefined,
      tz: ctx.query.get("tz") ?? undefined,
    }),
  }),
  "GET /rest-cobro/precio": async (ctx) => {
    const price = await price_in_list(ctx.data, ctx.query.get("lista") ?? "", ctx.query.get("product_id") ?? "");
    return { data: { precio_cents: price } };
  },
  "POST /rest-cobro/pago/:id/anular": async (ctx) => {
    const b = await ctx.body<{ motivo?: string }>();
    return { data: await anular_pago(ctx.data, ctx.actor, ctx.params.id!, String(b.motivo ?? "")) };
  },
  "GET /rest-cobro/:id/resumen": async (ctx) => {
    const r = await resumen(ctx.data, ctx.params.id!);
    return { data: { cuenta: r.check, partidas: r.lines, pagos: r.pagos, subtotal_cents: r.subtotal_cents, pagado_cents: r.pagado_cents, propina_cents: r.propina_cents, pendiente_cents: r.pendiente_cents, lineas_pagadas: [...r.paid_lines] } };
  },
  "POST /rest-cobro/:id/precuenta": async (ctx) => ({ data: await precuenta(ctx.data, ctx.actor, ctx.params.id!) }),
  "GET /rest-cobro/:id/documento": async (ctx) => ({ data: await documento(ctx.data, ctx.params.id!, tipo_doc(ctx.query.get("tipo")), Number(ctx.query.get("columnas") ?? 42)) }),
  "POST /rest-cobro/:id/imprimir": async (ctx) => {
    const b = await ctx.body<{ documento?: string }>();
    return { data: await imprimir_documento(ctx.data, ctx.actor, ctx.params.id!, tipo_doc(b.documento)) };
  },
  "GET /rest-cobro/:id/division": async (ctx) => {
    const modo = (ctx.query.get("modo") ?? "comensal") as DivisionModo;
    if (!["comensal", "platillo", "partes_iguales"].includes(modo)) throw rule_error("division_invalida", "Modo: comensal, platillo o partes_iguales", 400);
    return { data: await division(ctx.data, ctx.params.id!, modo, Number(ctx.query.get("partes") ?? 2)) };
  },
  "POST /rest-cobro/:id/pagar": async (ctx) => {
    const b = await ctx.body<{ pagos?: never[] }>();
    return ctx.created(await pagar(ctx.data, ctx.actor, ctx.params.id!, b.pagos as never));
  },
  "POST /rest-cobro/:id/lista-precios": async (ctx) => {
    const b = await ctx.body<{ lista_precios?: string | null }>();
    return { data: await aplicar_lista(ctx.data, ctx.actor, ctx.params.id!, b.lista_precios ?? null) };
  },
  "POST /rest-cobro/:id/cliente": async (ctx) => {
    const b = await ctx.body<Record<string, unknown> | null>();
    return { data: await asignar_cliente(ctx.data, ctx.actor, ctx.params.id!, b && Object.keys(b).length ? (b as never) : null) };
  },
  "POST /rest-cobro/:id/facturar": async (ctx) => ctx.created(await solicitar_factura(ctx.data, ctx.actor, ctx.params.id!)),
});

const CAJA_PAGE = {
  id: "restaurante.cortes-caja",
  path: "cortes-de-caja",
  permission: `subject.${SLUG}.rest-cobro.read`,
  build: () =>
    build_feature_shell_page({
      id: "restaurante.cortes-caja",
      owner: SUBJECT_ID,
      title: "Cortes de caja",
      props: {
        basePath: "cortes-de-caja",
        idKey: "id",
        nameKey: "folio",
        view: { title: "Cortes de caja", subtitle: "Restaurante · fondo inicial, efectivo esperado, contado y diferencia", pluralLabel: "cortes", singularLabel: "corte", emptyTitle: "Sin cortes" },
        data: { list: `${API}/rest-cobro/caja/historial` },
        table: {
          columns: [
            { key: "folio", label: "Caja", sortable: true, priority: 1 },
            { key: "estado", label: "Estado", priority: 1 },
            { key: "abierta_en", label: "Apertura", priority: 2 },
            { key: "fondo_inicial_cents", label: "Fondo (centavos)", priority: 2 },
            { key: "esperado_efectivo_cents", label: "Esperado (centavos)", priority: 2 },
            { key: "contado_cents", label: "Contado (centavos)", priority: 2 },
            { key: "diferencia_cents", label: "Diferencia (centavos)", priority: 1 },
          ],
          fillHeight: true,
          serverQuery: true,
          mobileCards: true,
        },
      },
    }),
};

export const cobro_module = define_module({
  resource: "rest-cobro",
  labels: { singular: "Cobro", plural: "Cobro y caja", read: "Ver cobro, caja y reportes", write: "Cobrar, abrir y cerrar caja, facturar" },
  routes: cobro_routes,
  tables: rest_cash_tables,
  pages: [CAJA_PAGE],
  menu: [{ id: "menu-restaurante-cortes-caja", label: "Cortes de caja", pageId: "restaurante.cortes-caja", path: "cortes-de-caja", permission: `subject.${SLUG}.rest-cobro.read`, order: 7 }],
});

export const price_list_module = crud_module({
  resource: "rest-price-list",
  table: rest_price_list_tables[0]!,
  tables: rest_price_list_tables,
  singular: "Lista de precios",
  plural: "Listas de precios",
  subtitle: "Precios distintos por tipo de cliente, horario o canal",
  id_prefix: "rpls",
  soft_delete_field: "is_active",
  columns: [
    { key: "name", label: "Lista", sortable: true, priority: 1 },
    { key: "es_default", label: "Predeterminada", priority: 2 },
    { key: "branch_id", label: "Sucursal", priority: 3 },
  ],
  form: [
    { name: "name", component: "input-text", label: "Nombre", required: true },
    { name: "branch_id", component: "input-text", label: "Sucursal" },
    { name: "es_default", component: "input-checkbox", label: "Predeterminada" },
  ],
});

export const price_list_item_module = crud_module({
  resource: "rest-price-list-item",
  table: rest_price_list_tables[1]!,
  tables: [],
  singular: "Precio de lista",
  plural: "Precios de listas",
  id_prefix: "rpli",
  columns: [
    { key: "list_id", label: "Lista", priority: 1 },
    { key: "product_name", label: "Platillo", priority: 1 },
    { key: "precio_cents", label: "Precio (centavos)", priority: 1 },
  ],
  form: [
    { name: "list_id", component: "input-datalist", label: "Lista", required: true, optionsSource: `${API}/rest-price-list?as=options` },
    { name: "product_id", component: "input-text", label: "Producto", required: true },
    { name: "product_name", component: "input-text", label: "Platillo" },
    { name: "precio_cents", component: "input-number", label: "Precio (centavos)", required: true },
  ],
});
