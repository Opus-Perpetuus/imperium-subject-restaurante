import { define_module, define_routes, nox_view_list_page, nox_view_list_query } from "@opus-perpetuus/imperium-core-kit";
import { audit_of_check } from "../domain/audit.ts";
import { kds_dismiss_cancelled, kds_rows, preview_order, print_order, print_status, touch_menu } from "../domain/comanda.ts";
import { SLUG } from "./helpers.kit.ts";
import { build_kds_page, CAPTURA_PAGES, captura_routes } from "./captura.defs.ts";
import { build_tomar_pedido_page } from "./cuenta.page.ts";

const comanda_routes = define_routes({
  "GET /rest-comanda/menu": async (ctx) => ({ data: await touch_menu(ctx.query.get("branch_id") ?? "", ctx.data) }),
  "GET /rest-comanda/:id/estaciones": async (ctx) => ({ data: await print_status(ctx.data, ctx.params.id!) }),
  "GET /rest-comanda/:id/vista-previa": async (ctx) => ({ data: await preview_order(ctx.data, ctx.params.id!, ctx.query.get("station_id") || null) }),
  "POST /rest-comanda/:id/imprimir": async (ctx) => {
    const b = await ctx.body<{ station_id?: string | null }>();
    return { data: await print_order(ctx.data, ctx.actor, ctx.params.id!, b.station_id || null) };
  },
  "GET /rest-comanda/linea/:id/bitacora": async (ctx) => {
    const line = await ctx.data.findOne("rest_check_line", { id: ctx.params.id! });
    if (!line) return ctx.json({ error: "linea_no_encontrada", message: "La línea no existe" }, 404);
    const rows = (await audit_of_check(ctx.data, String(line.check_id))).filter((r) => r.line_id === line.id);
    return { data: rows, total_elementos: rows.length };
  },
  "GET /rest-comanda/kds": async (ctx) => {
    const { q, page, page_size } = nox_view_list_query(ctx.query);
    let rows = await kds_rows(ctx.data, { station_id: ctx.query.get("station_id") || undefined, branch_id: ctx.query.get("branch_id") || undefined });
    const estado = ctx.query.get("estado_linea");
    if (estado) rows = rows.filter((r) => r.estado_linea === estado);
    if (q) rows = rows.filter((r) => `${r.folio} ${r.mesa ?? ""} ${r.producto} ${r.notas}`.toLowerCase().includes(q.toLowerCase()));
    const out = nox_view_list_page(rows, page, page_size);
    return { data: out.data, total: out.total, total_elementos: out.total };
  },
  "POST /rest-comanda/kds/:id/descartar": async (ctx) => ({ data: await kds_dismiss_cancelled(ctx.data, ctx.actor, ctx.params.id!) }),
});

const MENU_PAGE = {
  id: "restaurante.menu-tactil",
  path: "tomar-pedido",
  permission: `subject.${SLUG}.rest-comanda.read`,
  // UX v2 (#512): sin cuenta, elegir o abrir una (pestañas) y ver el menú con fotos; con `?id=`, la captura
  // de esa cuenta abierta en el menú (tarjetas con foto y «Agregar»). Vive en cuenta.page.ts.
  build: build_tomar_pedido_page,
};

const KDS_PAGE = {
  id: "restaurante.kds",
  path: "cocina",
  permission: `subject.${SLUG}.rest-comanda.read`,
  build: build_kds_page,
};

export const comanda_module = define_module({
  resource: "rest-comanda",
  labels: { singular: "Comanda", plural: "Comandas", read: "Ver comandas y cocina", write: "Imprimir y atender comandas" },
  routes: [...captura_routes, ...comanda_routes],
  tables: [],
  pages: [MENU_PAGE, KDS_PAGE, ...CAPTURA_PAGES],
  menu: [
    { id: "menu-restaurante-tomar-pedido", label: "Tomar pedido", pageId: "restaurante.menu-tactil", path: "tomar-pedido", permission: `subject.${SLUG}.rest-comanda.read`, order: 5 },
    { id: "menu-restaurante-cuentas", label: "Cuentas abiertas", pageId: "restaurante.cuenta", path: "cuenta", permission: `subject.${SLUG}.rest-comanda.read`, order: 4 },
    { id: "menu-restaurante-cocina", label: "Cocina y barra", pageId: "restaurante.kds", path: "cocina", permission: `subject.${SLUG}.rest-comanda.read`, order: 6 },
    { id: "menu-restaurante-expeditor", label: "Expeditor", pageId: "restaurante.expeditor", path: "expeditor", permission: `subject.${SLUG}.rest-comanda.read`, order: 7 },
    { id: "menu-restaurante-todo-el-dia", label: "Todo el día", pageId: "restaurante.todo-el-dia", path: "todo-el-dia", permission: `subject.${SLUG}.rest-comanda.read`, order: 8 },
  ],
});
