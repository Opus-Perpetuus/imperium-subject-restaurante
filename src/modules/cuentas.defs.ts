import { define_module, define_routes, build_feature_shell_page, type DomainRow, type KirletCtx } from "@opus-perpetuus/imperium-core-kit";
import { audit_of_check } from "../domain/audit.ts";
import {
  active_waiters,
  add_draft_line,
  add_waiter,
  cancel_line,
  confirm_check,
  get_check,
  merge_checks,
  move_table,
  open_check,
  remove_draft_line,
  remove_waiter,
  set_account_state,
  set_line_state,
  table_history,
  update_line,
} from "../domain/checks.ts";
import { apply_consumption, compute_consumption, recipe_view, retry_consumption, save_recipe, type RecipeInput } from "../domain/recipes.ts";
import { status_of, status_view_map } from "../domain/statuses.ts";
import { rest_check_tables, rest_line_tables, rest_audit_tables, rest_modifier_tables, rest_payment_tables, rest_print_log_tables, rest_recipe_tables, rest_station_tables } from "../tables.ts";
import { API, SLUG, SUBJECT_ID, crud_module, opt, readonly_routes } from "./helpers.kit.ts";

async function views(ctx: KirletCtx, branch_id = "") {
  const rows = (await ctx.data.findMany("rest_status_def", { limit: 1000 })).filter((r) => !r.branch_id || String(r.branch_id) === branch_id);
  return status_view_map(rows);
}

function decorate(check: DomainRow, v: ReturnType<typeof status_view_map>): DomainRow {
  const c = status_of(v, "cuenta", String(check.estado_cuenta));
  const s = status_of(v, "servicio", String(check.estado_servicio));
  return {
    ...check,
    estado_cuenta_nombre: c.nombre,
    estado_cuenta_tone: c.tone,
    estado_cuenta_color: c.color,
    estado_servicio_nombre: s.nombre,
    estado_servicio_tone: s.tone,
    estado_servicio_color: s.color,
    total: Number(check.total_cents ?? 0) / 100,
  };
}

async function detail(ctx: KirletCtx, id: string) {
  const check = await get_check(ctx.data, id);
  const v = await views(ctx, String(check.branch_id ?? ""));
  const lines = (await ctx.data.findMany("rest_check_line", { where: { check_id: id }, limit: 5000 })).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const mods = await ctx.data.findMany("rest_line_modifier", { limit: 20000 });
  const line_ids = new Set(lines.map((l) => String(l.id)));
  const table = check.table_id ? await ctx.data.findOne("rest_table", { id: String(check.table_id) }) : null;
  return {
    ...decorate(check, v),
    mesa: table ? { id: table.id, name: table.name } : null,
    meseros: await active_waiters(ctx.data, id),
    historial_mesas: await table_history(ctx.data, id),
    lineas: lines.map((l) => ({
      ...l,
      estado_linea_nombre: status_of(v, "linea", String(l.estado_linea)).nombre,
      modificadores: mods.filter((m) => line_ids.has(String(m.line_id)) && m.line_id === l.id),
    })),
  };
}

const guard = async <T>(ctx: KirletCtx, fn: () => Promise<T>) => fn();

const check_routes = define_routes({
  "GET /rest-check": async (ctx) => {
    const lq = ctx.list_query();
    const where: Record<string, string> = {};
    for (const k of ["estado_cuenta", "estado_servicio", "tipo", "branch_id", "table_id", "canal"]) {
      const v = ctx.query.get(k);
      if (v) where[k] = v;
    }
    const search = lq.q ? { fields: ["folio"], q: lq.q } : undefined;
    const rows = await ctx.data.findMany("rest_check", { where, orderBy: { created_at: "desc" }, limit: lq.take, offset: lq.skip, ...(search ? { search } : {}) });
    const total = await ctx.data.count("rest_check", where, search);
    const v = await views(ctx, ctx.query.get("branch_id") ?? "");
    return { data: rows.map((r) => decorate(r, v)), total, total_elementos: total, message: "Ruta encontrada" };
  },
  "POST /rest-check/open": async (ctx) => {
    const b = await ctx.body<Record<string, unknown>>();
    const check = await open_check(ctx.data, ctx.actor, {
      branch_id: String(b.branch_id ?? ""),
      tipo: b.tipo as never,
      table_id: (b.table_id as string) ?? null,
      comensales: b.comensales === undefined ? undefined : Number(b.comensales),
      waiters: Array.isArray(b.waiters) ? (b.waiters as never) : [],
      cliente: (b.cliente as never) ?? null,
      canal: (b.canal as string) ?? "mostrador",
    });
    return ctx.created(await detail(ctx, String(check.id)));
  },
  "GET /rest-check/:id/detail": async (ctx) => ({ data: await detail(ctx, ctx.params.id!) }),
  "GET /rest-check/:id/audit": async (ctx) => {
    const rows = await audit_of_check(ctx.data, ctx.params.id!);
    return { data: rows, total_elementos: rows.length };
  },
  "POST /rest-check/:id/waiters": async (ctx) => {
    const b = await ctx.body<{ employee_id?: string; employee_name?: string; rol?: string }>();
    const row = await add_waiter(ctx.data, ctx.actor, ctx.params.id!, { employee_id: String(b.employee_id ?? ""), employee_name: b.employee_name, rol: b.rol });
    return ctx.created(row);
  },
  "DELETE /rest-check/:id/waiters/:employee_id": async (ctx) => ({ data: await remove_waiter(ctx.data, ctx.actor, ctx.params.id!, ctx.params.employee_id!) }),
  "POST /rest-check/:id/move-table": async (ctx) => {
    const b = await ctx.body<{ table_id?: string; motivo?: string }>();
    await move_table(ctx.data, ctx.actor, ctx.params.id!, String(b.table_id ?? ""), b.motivo);
    return { data: await detail(ctx, ctx.params.id!) };
  },
  "POST /rest-check/:id/merge": async (ctx) => {
    const b = await ctx.body<{ source_check_id?: string }>();
    await merge_checks(ctx.data, ctx.actor, ctx.params.id!, String(b.source_check_id ?? ""));
    return { data: await detail(ctx, ctx.params.id!) };
  },
  "POST /rest-check/:id/confirm": async (ctx) => {
    const r = await confirm_check(ctx.data, ctx.actor, ctx.params.id!);
    return { data: { ...(await detail(ctx, ctx.params.id!)), confirmadas: r.confirmadas } };
  },
  "POST /rest-check/:id/state": async (ctx) => {
    const b = await ctx.body<{ estado?: string; motivo?: string }>();
    await set_account_state(ctx.data, ctx.actor, ctx.params.id!, String(b.estado ?? ""), b.motivo);
    return { data: await detail(ctx, ctx.params.id!) };
  },
});

export const check_module = crud_module({
  resource: "rest-check",
  table: rest_check_tables[0]!,
  tables: rest_check_tables,
  singular: "Cuenta",
  plural: "Cuentas",
  subtitle: "Una sola comanda por cuenta; el estado cambia por acciones con reglas y bitácora",
  id_prefix: "rchk",
  crud: false,
  list_only: true,
  routes: check_routes,
  columns: [
    { key: "folio", label: "Folio", sortable: true, priority: 1 },
    { key: "tipo", label: "Tipo", sortable: true, priority: 2 },
    { key: "estado_cuenta_nombre", label: "Cuenta", cell: "badge", badgeToneKey: "estado_cuenta_tone", priority: 1 },
    { key: "estado_servicio_nombre", label: "Servicio", cell: "badge", badgeToneKey: "estado_servicio_tone", priority: 1 },
    { key: "total", label: "Total", priority: 2 },
    { key: "abierta_en", label: "Abierta", sortable: true, priority: 3 },
  ],
  form: [],
});

// ── Líneas (borrador → confirmada), con permiso para cancelar ──────────────────

const line_routes = define_routes({
  "GET /rest-check-line": async (ctx) => {
    const where: Record<string, string> = {};
    for (const k of ["check_id", "estado_linea", "station_id"]) {
      const v = ctx.query.get(k);
      if (v) where[k] = v;
    }
    const lq = ctx.list_query();
    const rows = await ctx.data.findMany("rest_check_line", { where, orderBy: { created_at: "asc" }, limit: lq.take, offset: lq.skip });
    return { data: rows, total_elementos: await ctx.data.count("rest_check_line", where) };
  },
  "POST /rest-check-line": async (ctx) => {
    const b = await ctx.body<Record<string, unknown>>();
    const line = await add_draft_line(ctx.data, ctx.actor, String(b.check_id ?? ""), {
      product_id: String(b.product_id ?? ""),
      product_name: b.product_name as string | undefined,
      cantidad: Number(b.cantidad),
      precio_cents: Number(b.precio_cents),
      notas: b.notas as string | undefined,
      comensal: b.comensal === undefined ? undefined : Number(b.comensal),
      station_id: (b.station_id as string) ?? null,
      modifiers: Array.isArray(b.modifiers) ? (b.modifiers as never) : [],
    });
    return ctx.created(line);
  },
  "PATCH /rest-check-line/:id": async (ctx) => ({ data: await update_line(ctx.data, ctx.actor, ctx.params.id!, await ctx.body()) }),
  "DELETE /rest-check-line/:id": async (ctx) => {
    await remove_draft_line(ctx.data, ctx.actor, ctx.params.id!);
    return { data: { id: ctx.params.id, eliminada: true } };
  },
  "POST /rest-check-line/:id/cancel": async (ctx) => {
    const b = await ctx.body<{ motivo?: string; autorizo?: string }>();
    return { data: await cancel_line(ctx.data, ctx.actor, ctx.params.id!, b) };
  },
  "POST /rest-check-line/:id/state": async (ctx) => {
    const b = await ctx.body<{ estado?: string }>();
    return { data: await set_line_state(ctx.data, ctx.actor, ctx.params.id!, String(b.estado ?? "")) };
  },
});

export const line_module = define_module({
  resource: "rest-check-line",
  labels: { singular: "Línea de comanda", plural: "Líneas de comanda", read: "Ver líneas de comanda", write: "Editar líneas de comanda" },
  routes: line_routes,
  tables: rest_line_tables,
  pages: [],
  menu: [],
});

// ── Catálogos y registros de apoyo ─────────────────────────────────────────────

export const modifier_group_module = crud_module({
  resource: "rest-modifier-group",
  table: rest_modifier_tables[0]!,
  tables: rest_modifier_tables,
  singular: "Grupo de modificadores",
  plural: "Modificadores",
  subtitle: "Término de la carne, extras, salsas…",
  id_prefix: "rmgr",
  soft_delete_field: "is_active",
  default_sort: "name:asc",
  columns: [
    { key: "name", label: "Grupo", sortable: true, priority: 1 },
    { key: "category", label: "Categoría", priority: 2 },
    { key: "requerido", label: "Requerido", priority: 3 },
    { key: "is_active", label: "Activo", priority: 3 },
  ],
  form: [
    { name: "name", component: "input-text", label: "Nombre", required: true },
    { name: "product_id", component: "input-text", label: "Producto (opcional)" },
    { name: "category", component: "input-text", label: "Categoría (opcional)" },
    { name: "requerido", component: "input-switch", label: "Obligatorio" },
    { name: "min", component: "input-number", label: "Mínimo" },
    { name: "max", component: "input-number", label: "Máximo" },
    { name: "is_active", component: "input-switch", label: "Activo" },
  ],
});

export const modifier_module = crud_module({
  resource: "rest-modifier",
  table: rest_modifier_tables[1]!,
  tables: [],
  singular: "Modificador",
  plural: "Opciones de modificadores",
  id_prefix: "rmod",
  soft_delete_field: "is_active",
  default_sort: "orden:asc",
  columns: [
    { key: "name", label: "Opción", sortable: true, priority: 1 },
    { key: "group_id", label: "Grupo", priority: 2 },
    { key: "precio_cents", label: "Precio (centavos)", priority: 2 },
  ],
  form: [
    { name: "group_id", component: "input-datalist", label: "Grupo", required: true, optionsSource: `${API}/rest-modifier-group?as=options` },
    { name: "name", component: "input-text", label: "Nombre", required: true },
    { name: "precio_cents", component: "input-number", label: "Precio extra (centavos)" },
    { name: "orden", component: "input-number", label: "Orden" },
    { name: "is_active", component: "input-switch", label: "Activo" },
  ],
});

export const station_module = crud_module({
  resource: "rest-station",
  table: rest_station_tables[0]!,
  tables: rest_station_tables,
  singular: "Estación",
  plural: "Estaciones",
  subtitle: "Cocina, barra, postres: impresora y/o pantalla",
  id_prefix: "rstn",
  soft_delete_field: "is_active",
  default_sort: "orden:asc",
  columns: [
    { key: "name", label: "Estación", sortable: true, priority: 1 },
    { key: "printer", label: "Impresora", priority: 2 },
    { key: "pantalla", label: "Pantalla (KDS)", priority: 2 },
    { key: "is_active", label: "Activa", priority: 3 },
  ],
  form: [
    { name: "name", component: "input-text", label: "Nombre", required: true },
    { name: "printer", component: "input-text", label: "Impresora" },
    { name: "pantalla", component: "input-switch", label: "Usa pantalla (KDS)" },
    { name: "orden", component: "input-number", label: "Orden" },
    { name: "branch_id", component: "input-text", label: "Sucursal" },
    { name: "is_active", component: "input-switch", label: "Activa" },
  ],
});

export const category_station_module = crud_module({
  resource: "rest-category-station",
  table: rest_station_tables[1]!,
  tables: [],
  singular: "Categoría por estación",
  plural: "Categorías por estación",
  subtitle: "Dónde se prepara cada categoría o producto",
  id_prefix: "rcst",
  columns: [
    { key: "category", label: "Categoría", sortable: true, priority: 1 },
    { key: "product_id", label: "Producto", priority: 2 },
    { key: "station_id", label: "Estación", priority: 1 },
  ],
  form: [
    { name: "category", component: "input-text", label: "Categoría" },
    { name: "product_id", component: "input-text", label: "Producto (opcional)" },
    { name: "station_id", component: "input-datalist", label: "Estación", required: true, optionsSource: `${API}/rest-station?as=options` },
    { name: "branch_id", component: "input-text", label: "Sucursal" },
  ],
});

export const payment_module = crud_module({
  resource: "rest-payment",
  table: rest_payment_tables[0]!,
  singular: "Pago",
  plural: "Pagos",
  subtitle: "Registro de pagos de las cuentas (el cobro completo lo agrega Cobro)",
  id_prefix: "rpay",
  columns: [
    { key: "check_id", label: "Cuenta", priority: 1 },
    { key: "forma", label: "Forma", sortable: true, priority: 1 },
    { key: "monto_cents", label: "Monto (centavos)", priority: 1 },
    { key: "propina_cents", label: "Propina (centavos)", priority: 2 },
    { key: "pagado_en", label: "Fecha", sortable: true, priority: 3 },
  ],
  form: [
    { name: "check_id", component: "input-text", label: "Cuenta", required: true },
    { name: "forma", component: "input-menu", label: "Forma", required: true, options: [opt("efectivo", "Efectivo"), opt("tarjeta", "Tarjeta"), opt("transferencia", "Transferencia")] },
    { name: "monto_cents", component: "input-number", label: "Monto (centavos)" },
    { name: "propina_cents", component: "input-number", label: "Propina (centavos)" },
    { name: "parte", component: "input-text", label: "Parte de la división" },
    { name: "waiter_id", component: "input-text", label: "Mesero atribuido" },
    { name: "pagado_en", component: "input-datetime", label: "Pagado en" },
  ],
});

const recipe_routes = define_routes({
  "PUT /rest-recipe/platillo/:product_id": async (ctx) => {
    const b = await ctx.body<Omit<RecipeInput, "product_id">>();
    return { data: await save_recipe(ctx.data, ctx.actor, { ...b, product_id: ctx.params.product_id!, lineas: b.lineas ?? [] }) };
  },
  "GET /rest-recipe/platillo/:product_id": async (ctx) => {
    const r = await ctx.data.findOne("rest_recipe", { product_id: ctx.params.product_id! });
    if (!r) return ctx.json({ error: "receta_no_encontrada", message: "El platillo no tiene receta" }, 404);
    const price = Number(ctx.query.get("precio_cents"));
    return { data: await recipe_view(ctx.data, String(r.id), Number.isFinite(price) && price > 0 ? price : undefined) };
  },
  "GET /rest-recipe/cuenta/:check_id/consumo": async (ctx) => ({ data: await compute_consumption(ctx.data, ctx.params.check_id!) }),
  "GET /rest-recipe/consumos": async (ctx) => {
    const estado = ctx.query.get("estado");
    const rows = (await ctx.data.findMany("rest_recipe_consumption", { limit: 5000 })).filter((r) => !estado || r.estado === estado);
    return { data: rows, total_elementos: rows.length };
  },
  "POST /rest-recipe/cuenta/:check_id/descontar": async (ctx) => ({ data: await apply_consumption(ctx.data, ctx.actor, ctx.params.check_id!) }),
  "POST /rest-recipe/consumos/reintentar": async (ctx) => ({ data: await retry_consumption(ctx.data) }),
});

export const recipe_module = crud_module({
  resource: "rest-recipe",
  routes: recipe_routes,
  table: rest_recipe_tables[0]!,
  tables: rest_recipe_tables,
  singular: "Receta",
  plural: "Recetas",
  subtitle: "Platillo → insumos de Almacén que se descuentan al cobrar",
  id_prefix: "rrec",
  soft_delete_field: "is_active",
  columns: [
    { key: "name", label: "Receta", sortable: true, priority: 1 },
    { key: "product_id", label: "Platillo (producto)", priority: 2 },
    { key: "rendimiento", label: "Rinde", priority: 3 },
  ],
  form: [
    { name: "product_id", component: "input-text", label: "Platillo (producto de Almacén)", required: true },
    { name: "name", component: "input-text", label: "Nombre" },
    { name: "rendimiento", component: "input-number", label: "Rinde (porciones)" },
    { name: "is_active", component: "input-switch", label: "Activa" },
  ],
});

export const recipe_line_module = crud_module({
  resource: "rest-recipe-line",
  table: rest_recipe_tables[1]!,
  tables: [],
  singular: "Insumo de receta",
  plural: "Insumos de recetas",
  id_prefix: "rrel",
  columns: [
    { key: "recipe_id", label: "Receta", priority: 1 },
    { key: "insumo_name", label: "Insumo", priority: 1 },
    { key: "cantidad", label: "Cantidad", priority: 2 },
    { key: "unidad", label: "Unidad", priority: 3 },
  ],
  form: [
    { name: "recipe_id", component: "input-datalist", label: "Receta", required: true, optionsSource: `${API}/rest-recipe?as=options` },
    { name: "insumo_product_id", component: "input-text", label: "Insumo (producto de Almacén)", required: true },
    { name: "insumo_name", component: "input-text", label: "Nombre del insumo" },
    { name: "cantidad", component: "input-number", label: "Cantidad" },
    { name: "unidad", component: "input-text", label: "Unidad" },
  ],
});

function readonly_module(resource: string, table: Parameters<typeof define_module>[0]["tables"], singular: string, plural: string, columns: Parameters<typeof build_feature_shell_page>[0]["props"]["table"]["columns"], sort = "created_at:desc", search: string[] = []) {
  const name = (table as { name: string }[])[0]!.name;
  return define_module({
    resource,
    labels: { singular, plural, read: `Ver ${plural}`, write: `Editar ${plural}` },
    routes: readonly_routes(resource, name, sort, search),
    tables: table,
    pages: [
      {
        id: `restaurante.${resource}`,
        path: resource,
        permission: `subject.${SLUG}.${resource}.read`,
        build: () =>
          build_feature_shell_page({
            id: `restaurante.${resource}`,
            owner: SUBJECT_ID,
            title: plural,
            props: {
              basePath: resource,
              idKey: "id",
              nameKey: "accion",
              view: { title: plural, subtitle: `Restaurante · ${plural}`, pluralLabel: plural.toLowerCase(), singularLabel: singular.toLowerCase(), emptyTitle: "Sin registros" },
              data: { list: `${API}/${resource}`, record: `${API}/${resource}/:id` },
              table: { columns, fillHeight: true, serverQuery: true, mobileCards: true },
            },
          }),
      },
    ],
  });
}

export const audit_module = readonly_module(
  "rest-audit-log",
  rest_audit_tables,
  "Bitácora",
  "Bitácora",
  [
    { key: "ocurrio_en", label: "Cuándo", sortable: true, priority: 1 },
    { key: "accion", label: "Acción", sortable: true, priority: 1 },
    { key: "usuario", label: "Quién", sortable: true, priority: 1 },
    { key: "autorizo", label: "Autorizó", priority: 2 },
    { key: "motivo", label: "Motivo", priority: 2 },
    { key: "check_id", label: "Cuenta", priority: 3 },
  ],
  "ocurrio_en:desc",
  ["accion", "usuario"],
);

export const print_log_module = readonly_module(
  "rest-print-log",
  rest_print_log_tables,
  "Impresión",
  "Impresiones",
  [
    { key: "impreso_en", label: "Cuándo", sortable: true, priority: 1 },
    { key: "documento", label: "Documento", priority: 1 },
    { key: "usuario", label: "Quién", priority: 1 },
    { key: "reimpresion", label: "Reimpresión", priority: 2 },
    { key: "check_id", label: "Cuenta", priority: 3 },
  ],
  "impreso_en:desc",
);

void guard;
