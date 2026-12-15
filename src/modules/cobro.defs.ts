import { build_feature_shell_page, define_module, define_routes, nox_view_list_page, nox_view_list_query } from "@opus-perpetuus/imperium-core-kit";
import { abrir_caja, caja_actual, cerrar_caja, movimiento_caja } from "../domain/caja.ts";
import { anular_pago, aplicar_lista, division, documento, imprimir_documento, pagar, precuenta, price_in_list, resumen, type DivisionModo } from "../domain/cobro.ts";
import { asignar_cliente, cobrar_y_facturar, estado_factura, facturar_un_clic, solicitar_factura } from "../domain/factura.ts";
import { calcular_reparto, repartir } from "../domain/propinas.ts";
import { utilidad } from "../domain/utilidad.ts";
import { consolidado } from "../domain/sucursales.ts";
import { reporte } from "../domain/reportes.ts";
import { rule_error } from "../domain/errors.ts";
import { rest_cash_tables, rest_price_list_tables } from "../tables.cobro.ts";
import { rest_tip_tables } from "../tables.fase23.ts";
import { API, SLUG, SUBJECT_ID, crud_module } from "./helpers.kit.ts";

const tipo_doc = (v: string | null | undefined) => {
  if (v !== "precuenta" && v !== "ticket_venta") throw rule_error("documento_invalido", "Documento: precuenta o ticket_venta", 400);
  return v;
};

const rango = (ctx: { query: URLSearchParams }) => ({
  periodo: ctx.query.get("periodo") ?? undefined,
  por: ctx.query.get("por") ?? undefined,
  desde: ctx.query.get("desde") ?? undefined,
  hasta: ctx.query.get("hasta") ?? undefined,
  branch_id: ctx.query.get("branch_id") ?? undefined,
  tz: ctx.query.get("tz") ?? undefined,
});

const reparto_query = (ctx: { query: URLSearchParams }) => ({
  desde: ctx.query.get("desde") ?? undefined,
  hasta: ctx.query.get("hasta") ?? undefined,
  branch_id: ctx.query.get("branch_id") ?? undefined,
  regla: ctx.query.get("regla") ?? undefined,
  pool_pct: ctx.query.get("pool_pct") ? Number(ctx.query.get("pool_pct")) : undefined,
  apoyo: (ctx.query.get("apoyo") ?? "").split(",").filter(Boolean).map((id) => ({ employee_id: id })),
  tz: ctx.query.get("tz") ?? undefined,
});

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
  "GET /rest-cobro/reportes/utilidad": async (ctx) => ({ data: await utilidad(ctx.data, rango(ctx)) }),
  "GET /rest-cobro/reportes/consolidado": async (ctx) => ({
    data: await consolidado(ctx.data, { periodo: ctx.query.get("periodo") ?? undefined, desde: ctx.query.get("desde") ?? undefined, hasta: ctx.query.get("hasta") ?? undefined, tz: ctx.query.get("tz") ?? undefined, branch_ids: (ctx.query.get("sucursales") ?? "").split(",").filter(Boolean) }),
  }),
  "GET /rest-cobro/reportes/utilidad/lista": async (ctx) => {
    const { page, page_size } = nox_view_list_query(ctx.query);
    const out = nox_view_list_page((await utilidad(ctx.data, rango(ctx))).filas.map((f, i) => ({ id: `${f.periodo}|${f.clave}|${i}`, ...f })), page, page_size);
    return { data: out.data, total: out.total, total_elementos: out.total };
  },
  "GET /rest-cobro/reportes/consolidado/lista": async (ctx) => {
    const { page, page_size } = nox_view_list_query(ctx.query);
    const rows = (await consolidado(ctx.data, { periodo: ctx.query.get("periodo") ?? undefined, desde: ctx.query.get("desde") ?? undefined, hasta: ctx.query.get("hasta") ?? undefined })).filas.map((f, i) => ({ id: `${f.periodo}|${f.branch_id}|${i}`, ...f, formas: undefined }));
    const out = nox_view_list_page(rows, page, page_size);
    return { data: out.data, total: out.total, total_elementos: out.total };
  },
  "GET /rest-cobro/propinas/reparto": async (ctx) => ({ data: await calcular_reparto(ctx.data, reparto_query(ctx)) }),
  "POST /rest-cobro/propinas/repartir": async (ctx) => ctx.created(await repartir(ctx.data, ctx.actor, await ctx.body())),
  "GET /rest-cobro/propinas/historial": async (ctx) => {
    const { page, page_size } = nox_view_list_query(ctx.query);
    const rows = (await ctx.data.findMany("rest_tip_payout", { limit: 5000 })).sort((a, b) => String(b.pagado_en).localeCompare(String(a.pagado_en))).map((r) => ({ ...r, payment_ids: undefined }));
    const out = nox_view_list_page(rows, page, page_size);
    return { data: out.data, total: out.total, total_elementos: out.total };
  },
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
  "POST /rest-cobro/:id/factura-un-clic": async (ctx) => {
    const b = await ctx.body<Record<string, unknown>>();
    return ctx.created(await facturar_un_clic(ctx.data, ctx.actor, ctx.params.id!, { cliente: (b.cliente ?? null) as never, customer_id: b.customer_id as string | undefined, guardar_en_cliente: b.guardar_en_cliente === true }));
  },
  "GET /rest-cobro/:id/factura": async (ctx) => ({ data: await estado_factura(ctx.data, ctx.params.id!) }),
  "POST /rest-cobro/:id/cobrar-y-facturar": async (ctx) => {
    const b = await ctx.body<Record<string, unknown>>();
    return ctx.created(await cobrar_y_facturar(ctx.data, ctx.actor, ctx.params.id!, b.pagos as never, { cliente: (b.cliente ?? null) as never, customer_id: b.customer_id as string | undefined, guardar_en_cliente: b.guardar_en_cliente === true }));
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

function lista_page(o: { id: string; path: string; title: string; subtitle: string; list: string; name_key: string; columns: Array<{ key: string; label: string; priority?: number; sortable?: boolean }> }) {
  return {
    id: o.id,
    path: o.path,
    permission: `subject.${SLUG}.rest-cobro.read`,
    build: () =>
      build_feature_shell_page({
        id: o.id,
        owner: SUBJECT_ID,
        title: o.title,
        props: {
          basePath: o.path,
          idKey: "id",
          nameKey: o.name_key,
          view: { title: o.title, subtitle: o.subtitle, pluralLabel: "filas", singularLabel: "fila", emptyTitle: "Sin datos", emptyDescription: "No hay ventas en el periodo" },
          data: { list: o.list },
          table: { columns: o.columns.map((c) => ({ priority: 2, ...c })), fillHeight: true, serverQuery: true, mobileCards: true },
        },
      }),
  };
}

const UTILIDAD_PAGE = lista_page({
  id: "restaurante.utilidad",
  path: "utilidad",
  title: "Utilidad",
  subtitle: "Restaurante · ventas menos costo de receta, por platillo",
  list: `${API}/rest-cobro/reportes/utilidad/lista`,
  name_key: "nombre",
  columns: [
    { key: "periodo", label: "Periodo", sortable: true, priority: 1 },
    { key: "nombre", label: "Platillo", priority: 1 },
    { key: "cantidad", label: "Cantidad", priority: 2 },
    { key: "ventas_cents", label: "Ventas (centavos)", priority: 2 },
    { key: "costo_cents", label: "Costo (centavos)", priority: 2 },
    { key: "utilidad_cents", label: "Utilidad (centavos)", priority: 1 },
    { key: "margen_pct", label: "Margen %", priority: 1 },
  ],
});

const CONSOLIDADO_PAGE = lista_page({
  id: "restaurante.consolidado",
  path: "consolidado",
  title: "Consolidado de sucursales",
  subtitle: "Restaurante · ventas, costo, utilidad y propinas por sucursal",
  list: `${API}/rest-cobro/reportes/consolidado/lista`,
  name_key: "sucursal",
  columns: [
    { key: "periodo", label: "Periodo", sortable: true, priority: 1 },
    { key: "sucursal", label: "Sucursal", priority: 1 },
    { key: "tickets", label: "Cuentas", priority: 2 },
    { key: "ventas_cents", label: "Ventas (centavos)", priority: 1 },
    { key: "costo_cents", label: "Costo (centavos)", priority: 2 },
    { key: "utilidad_cents", label: "Utilidad (centavos)", priority: 1 },
    { key: "ticket_promedio_cents", label: "Cuenta promedio (centavos)", priority: 2 },
    { key: "propinas_cents", label: "Propinas (centavos)", priority: 2 },
    { key: "participacion_pct", label: "% de ventas", priority: 2 },
  ],
});

const REPARTO_PAGE = lista_page({
  id: "restaurante.reparto-propinas",
  path: "reparto-de-propinas",
  title: "Reparto de propinas",
  subtitle: "Restaurante · repartos de propinas ya hechos",
  list: `${API}/rest-cobro/propinas/historial`,
  name_key: "regla",
  columns: [
    { key: "pagado_en", label: "Fecha", sortable: true, priority: 1 },
    { key: "regla", label: "Regla", priority: 1 },
    { key: "desde", label: "Desde", priority: 2 },
    { key: "hasta", label: "Hasta", priority: 2 },
    { key: "cuentas", label: "Cuentas", priority: 2 },
    { key: "total_cents", label: "Total (centavos)", priority: 1 },
  ],
});

export const cobro_module = define_module({
  resource: "rest-cobro",
  labels: { singular: "Cobro", plural: "Cobro y caja", read: "Ver cobro, caja y reportes", write: "Cobrar, abrir y cerrar caja, facturar" },
  routes: cobro_routes,
  tables: [...rest_cash_tables, ...rest_tip_tables],
  pages: [CAJA_PAGE, UTILIDAD_PAGE, CONSOLIDADO_PAGE, REPARTO_PAGE],
  menu: [
    { id: "menu-restaurante-cortes-caja", label: "Cortes de caja", pageId: "restaurante.cortes-caja", path: "cortes-de-caja", permission: `subject.${SLUG}.rest-cobro.read`, order: 7 },
    { id: "menu-restaurante-utilidad", label: "Utilidad", pageId: "restaurante.utilidad", path: "utilidad", permission: `subject.${SLUG}.rest-cobro.read`, order: 8 },
    { id: "menu-restaurante-reparto-propinas", label: "Reparto de propinas", pageId: "restaurante.reparto-propinas", path: "reparto-de-propinas", permission: `subject.${SLUG}.rest-cobro.read`, order: 9 },
    { id: "menu-restaurante-consolidado", label: "Consolidado de sucursales", pageId: "restaurante.consolidado", path: "consolidado", permission: `subject.${SLUG}.rest-cobro.read`, order: 20 },
  ],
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
