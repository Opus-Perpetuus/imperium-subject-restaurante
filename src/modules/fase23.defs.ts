import { define_routes, nox_view_list_page, nox_view_list_query } from "@opus-perpetuus/imperium-core-kit";

import { ajustar_puntos, buscar_clientes, crear_cliente, estado_cliente, frecuentes, ligar_cliente } from "../domain/lealtad.ts";
import { agenda, cancelar_reserva, confirmar_reserva, crear_reserva, barrer_no_llegadas, lista_espera, mesas_libres, sentar_reserva } from "../domain/reservas.ts";
import { copiar_menu, fijar_precios, menu_sucursal } from "../domain/sucursales.ts";
import { rule_error } from "../domain/errors.ts";
import { effective_settings } from "../domain/settings.ts";
import { rest_branch_tables, rest_customer_tables, rest_reservation_tables } from "../tables.fase23.ts";
import { SLUG, crud_module } from "./helpers.kit.ts";


// ── Clientes y lealtad ─────────────────────────────────────────────────────────

const customer_routes = define_routes({
  "GET /rest-customer/buscar": async (ctx) => ({ data: await buscar_clientes(ctx.data, ctx.query.get("q") ?? "") }),
  "GET /rest-customer/frecuentes": async (ctx) => ({ data: await frecuentes(ctx.data, Number(ctx.query.get("minimo_visitas") ?? 2), Number(ctx.query.get("limite") ?? 50)) }),
  "POST /rest-customer/registrar": async (ctx) => ctx.created(await crear_cliente(ctx.data, ctx.actor, await ctx.body())),
  "GET /rest-customer/:id/lealtad": async (ctx) => ({ data: await estado_cliente(ctx.data, ctx.params.id!) }),
  "POST /rest-customer/:id/ajustar-puntos": async (ctx) => {
    const b = await ctx.body<{ puntos?: number; motivo?: string }>();
    return { data: await ajustar_puntos(ctx.data, ctx.actor, ctx.params.id!, Number(b.puntos), String(b.motivo ?? "")) };
  },
  "POST /rest-customer/cuenta/:check_id": async (ctx) => {
    const b = await ctx.body<{ customer_id?: string; telefono?: string } | null>();
    return { data: await ligar_cliente(ctx.data, ctx.actor, ctx.params.check_id!, b && (b.customer_id || b.telefono) ? b : null) };
  },
});

export const customer_module = crud_module({
  resource: "rest-customer",
  table: rest_customer_tables[0]!,
  tables: rest_customer_tables,
  singular: "Cliente frecuente",
  plural: "Clientes frecuentes",
  subtitle: "Puntos, visitas y nivel de lealtad",
  id_prefix: "rcus",
  soft_delete_field: "is_active",
  default_sort: "name:asc",
  routes: customer_routes,
  readonly_fields: ["puntos", "puntos_ganados_total", "visitas", "gasto_total_cents", "nivel", "ultima_visita"],
  columns: [
    { key: "name", label: "Cliente", sortable: true, priority: 1 },
    { key: "telefono", label: "Teléfono", priority: 1 },
    { key: "puntos", label: "Puntos", priority: 1 },
    { key: "nivel", label: "Nivel", priority: 2 },
    { key: "visitas", label: "Visitas", priority: 2 },
    { key: "gasto_total_cents", label: "Consumo total (centavos)", priority: 2 },
    { key: "ultima_visita", label: "Última visita", priority: 3 },
  ],
  form: [
    { name: "name", component: "input-text", label: "Nombre", required: true },
    { name: "telefono", component: "input-text", label: "Teléfono" },
    { name: "email", component: "input-text", label: "Correo", autocomplete: "off" },
    { name: "notas", component: "input-text", label: "Notas" },
  ],
  menu: [{ id: "menu-restaurante-clientes", label: "Clientes frecuentes", pageId: "restaurante.rest-customer", path: "rest-customer", permission: `subject.${SLUG}.rest-customer.read`, order: 11 }],
});

// ── Reservas y lista de espera ─────────────────────────────────────────────────

const reservation_routes = define_routes({
  "GET /rest-reservation": async (ctx) => {
    const { page, page_size } = nox_view_list_query(ctx.query);
    const estado = ctx.query.get("estado");
    const rows = (await ctx.data.findMany("rest_reservation", { limit: 100000 }))
      .filter((r) => (!estado || r.estado === estado) && (!ctx.query.get("branch_id") || String(r.branch_id ?? "") === ctx.query.get("branch_id")))
      .sort((a, b) => String(a.fecha_hora).localeCompare(String(b.fecha_hora)));
    const out = nox_view_list_page(rows, page, page_size);
    return { data: out.data, total: out.total, total_elementos: out.total };
  },
  "POST /rest-reservation/reservar": async (ctx) => ctx.created(await crear_reserva(ctx.data, ctx.actor, await ctx.body())),
  "GET /rest-reservation/espera": async (ctx) => ({ data: await lista_espera(ctx.data, ctx.query.get("branch_id") ?? "") }),
  "GET /rest-reservation/agenda": async (ctx) => {
    const dia = ctx.query.get("dia");
    if (!dia || !/^\d{4}-\d{2}-\d{2}$/.test(dia)) throw rule_error("dia_invalido", "Indica el día como AAAA-MM-DD", 400);
    return { data: await agenda(ctx.data, ctx.query.get("branch_id") ?? "", dia) };
  },
  "GET /rest-reservation/disponibilidad": async (ctx) => {
    const branch = ctx.query.get("branch_id") ?? "";
    const s = await effective_settings(ctx.data, branch);
    const fecha = ctx.query.get("fecha_hora") ?? new Date().toISOString();
    const libres = await mesas_libres(ctx.data, branch, Number(ctx.query.get("personas") ?? 1), new Date(fecha).getTime(), Number(ctx.query.get("duracion_min") ?? s.reservas_duracion_min));
    return { data: libres.map((t) => ({ id: t.id, nombre: t.name, capacidad: t.capacity })) };
  },
  "POST /rest-reservation/barrer": async (ctx) => ({ data: await barrer_no_llegadas(ctx.data, ctx.actor) }),
  "GET /rest-reservation/:id": async (ctx) => {
    const row = await ctx.data.findOne("rest_reservation", { id: ctx.params.id! });
    return row ? { data: row } : ctx.not_found();
  },
  "POST /rest-reservation/:id/confirmar": async (ctx) => ({ data: await confirmar_reserva(ctx.data, ctx.actor, ctx.params.id!) }),
  "POST /rest-reservation/:id/cancelar": async (ctx) => {
    const b = await ctx.body<{ motivo?: string }>();
    return { data: await cancelar_reserva(ctx.data, ctx.actor, ctx.params.id!, String(b.motivo ?? "")) };
  },
  "POST /rest-reservation/:id/no-llego": async (ctx) => ({ data: await cancelar_reserva(ctx.data, ctx.actor, ctx.params.id!, "No llegó", "no_llego") }),
  "POST /rest-reservation/:id/sentar": async (ctx) => {
    const b = await ctx.body<{ waiters?: Array<{ employee_id: string; employee_name?: string }> }>();
    return ctx.created(await sentar_reserva(ctx.data, ctx.actor, ctx.params.id!, b.waiters ?? []));
  },
});

export const reservation_module = crud_module({
  resource: "rest-reservation",
  table: rest_reservation_tables[0]!,
  tables: rest_reservation_tables,
  singular: "Reserva",
  plural: "Reservas y lista de espera",
  subtitle: "Reservas del día y quienes esperan mesa",
  id_prefix: "rrsv",
  default_sort: "fecha_hora:asc",
  routes: reservation_routes,
  list_only: true,
  crud: false,
  columns: [
    { key: "folio", label: "Folio", sortable: true, priority: 1 },
    { key: "name", label: "A nombre de", priority: 1 },
    { key: "personas", label: "Personas", priority: 1 },
    { key: "fecha_hora", label: "Fecha y hora", priority: 1 },
    { key: "estado", label: "Estado", priority: 1 },
    { key: "orden_espera", label: "Lugar en espera", priority: 2 },
    { key: "telefono", label: "Teléfono", priority: 3 },
  ],
  form: [],
  menu: [{ id: "menu-restaurante-reservas", label: "Reservas", pageId: "restaurante.rest-reservation", path: "rest-reservation", permission: `subject.${SLUG}.rest-reservation.read`, order: 3 }],
});

// ── Sucursales y menú central ──────────────────────────────────────────────────

const branch_routes = define_routes({
  "GET /rest-branch/:id/menu": async (ctx) => ({ data: await menu_sucursal(ctx.data, ctx.params.id!) }),
  "PUT /rest-branch/:id/precios": async (ctx) => {
    const b = await ctx.body<{ items?: never[] }>();
    return { data: await fijar_precios(ctx.data, ctx.actor, ctx.params.id!, b.items ?? []) };
  },
  "POST /rest-branch/:id/copiar-menu": async (ctx) => {
    const b = await ctx.body<{ destinos?: string[] }>();
    return { data: await copiar_menu(ctx.data, ctx.actor, ctx.params.id!, b.destinos ?? []) };
  },
});

export const branch_module = crud_module({
  resource: "rest-branch",
  table: rest_branch_tables[0]!,
  tables: [rest_branch_tables[0]!],
  singular: "Sucursal",
  plural: "Sucursales",
  subtitle: "Sucursales de la cadena; el menú es central con precio por sucursal",
  id_prefix: "rbrn",
  soft_delete_field: "is_active",
  default_sort: "name:asc",
  routes: branch_routes,
  columns: [
    { key: "clave", label: "Clave", sortable: true, priority: 1 },
    { key: "name", label: "Sucursal", priority: 1 },
    { key: "direccion", label: "Dirección", priority: 2 },
    { key: "telefono", label: "Teléfono", priority: 3 },
  ],
  form: [
    { name: "clave", component: "input-text", label: "Clave", required: true },
    { name: "name", component: "input-text", label: "Nombre", required: true },
    { name: "direccion", component: "input-text", label: "Dirección" },
    { name: "telefono", component: "input-text", label: "Teléfono" },
  ],
  menu: [{ id: "menu-restaurante-sucursales", label: "Sucursales", pageId: "restaurante.rest-branch", path: "rest-branch", permission: `subject.${SLUG}.rest-branch.read`, order: 18 }],
});

export const branch_menu_module = crud_module({
  resource: "rest-branch-menu",
  table: rest_branch_tables[1]!,
  tables: [rest_branch_tables[1]!],
  singular: "Precio por sucursal",
  plural: "Precios por sucursal",
  subtitle: "Precio y disponibilidad de cada platillo en cada sucursal",
  id_prefix: "rbmn",
  soft_delete_field: "is_active",
  columns: [
    { key: "branch_id", label: "Sucursal", priority: 1 },
    { key: "product_name", label: "Platillo", priority: 1 },
    { key: "precio_cents", label: "Precio (centavos)", priority: 1 },
    { key: "disponible", label: "Disponible", priority: 2 },
  ],
  form: [
    { name: "branch_id", component: "input-datalist", label: "Sucursal", required: true, optionsSource: "api://m/subject-restaurante/rest-branch?as=options" },
    { name: "product_id", component: "input-text", label: "Producto", required: true },
    { name: "product_name", component: "input-text", label: "Platillo" },
    { name: "precio_cents", component: "input-number", label: "Precio (centavos)" },
    { name: "disponible", component: "input-checkbox", label: "Disponible" },
  ],
  menu: [{ id: "menu-restaurante-precios-sucursal", label: "Precios por sucursal", pageId: "restaurante.rest-branch-menu", path: "rest-branch-menu", permission: `subject.${SLUG}.rest-branch-menu.read`, order: 19 }],
});

