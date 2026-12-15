import { define_module, define_routes, nox_view_list, nox_view_list_page, nox_view_list_query, type NoxUiNode } from "@opus-perpetuus/imperium-core-kit";
import { audit_of_check } from "../domain/audit.ts";
import { kds_dismiss_cancelled, kds_rows, preview_order, print_order, print_status, touch_menu, type MenuCategory } from "../domain/comanda.ts";
import { API, SLUG, SUBJECT_ID } from "./helpers.kit.ts";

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

export function menu_nodes(menu: MenuCategory[]): NoxUiNode[] {
  const out: NoxUiNode[] = [];
  for (const c of menu) {
    out.push({ component: "nox.markdown-view", props: { content: `### ${c.nombre}` } } as NoxUiNode);
    out.push({
      component: "nox.stack",
      props: { direction: "row", wrap: true, gap: "sm", anchor: "restaurante-menu-categoria" },
      children: c.platillos.map(
        (p) =>
          ({
            component: "nox.badge",
            props: { text: `${p.name} · $${(p.price_cents / 100).toFixed(2)}`, color: c.color, anchor: "restaurante-menu-platillo" },
            text: `${p.name} · $${(p.price_cents / 100).toFixed(2)}`,
          }) as NoxUiNode,
      ),
    } as NoxUiNode);
  }
  return out;
}

const MENU_PAGE = {
  id: "restaurante.menu-tactil",
  path: "tomar-pedido",
  permission: `subject.${SLUG}.rest-comanda.read`,
  build: async () => ({
    id: "restaurante.menu-tactil",
    owner: SUBJECT_ID,
    title: "Tomar pedido",
    page: {
      component: "nox.page",
      props: { title: "Tomar pedido", subtitle: "Menú por categorías: agrega al borrador y confirma para mandar a cocina (no imprime solo)" },
      children: menu_nodes(await touch_menu("")),
    },
  }),
};

const KDS_PAGE = {
  id: "restaurante.kds",
  path: "cocina",
  permission: `subject.${SLUG}.rest-comanda.read`,
  build: async () => ({
    id: "restaurante.kds",
    owner: SUBJECT_ID,
    title: "Cocina y barra",
    page: {
      component: "nox.page",
      props: { title: "Cocina y barra", subtitle: "Platillos confirmados por estación, con su estado por línea" },
      children: [
        nox_view_list({
          anchor: "restaurante-kds-lista",
          source: `${API}/rest-comanda/kds`,
          page_size: 25,
          search: "Buscar cuenta, mesa o platillo",
          title_key: "producto",
          empty: "No hay platillos pendientes",
          columns: [
            { key: "folio", label: "Cuenta", mobile: true },
            { key: "mesa", label: "Mesa", mobile: true },
            { key: "producto", label: "Platillo", mobile: true },
            { key: "cantidad", label: "Cant.", mobile: true },
            { key: "notas", label: "Notas" },
            { key: "modificadores", label: "Modificadores" },
            { key: "estacion", label: "Estación" },
            { key: "estado_linea", label: "Estado", mobile: true },
            { key: "aviso", label: "Aviso", mobile: true },
            { key: "minutos", label: "Min.", mobile: true },
          ],
        }),
      ],
    },
  }),
};

export const comanda_module = define_module({
  resource: "rest-comanda",
  labels: { singular: "Comanda", plural: "Comandas", read: "Ver comandas y cocina", write: "Imprimir y atender comandas" },
  routes: comanda_routes,
  tables: [],
  pages: [MENU_PAGE, KDS_PAGE],
  menu: [
    { id: "menu-restaurante-tomar-pedido", label: "Tomar pedido", pageId: "restaurante.menu-tactil", path: "tomar-pedido", permission: `subject.${SLUG}.rest-comanda.read`, order: 5 },
    { id: "menu-restaurante-cocina", label: "Cocina y barra", pageId: "restaurante.kds", path: "cocina", permission: `subject.${SLUG}.rest-comanda.read`, order: 6 },
  ],
});
