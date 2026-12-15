import { define_routes, nox_view_list, nox_view_list_page, nox_view_list_query, type DomainRow, type NoxUiNode } from "@opus-perpetuus/imperium-core-kit";
import { board, type BoardRow } from "../domain/checks.ts";
import { rest_area_tables, rest_table_tables } from "../tables.ts";
import { API, SLUG, SUBJECT_ID, crud_module, opt } from "./helpers.kit.ts";

export const area_module = crud_module({
  resource: "rest-area",
  table: rest_area_tables[0]!,
  singular: "Área",
  plural: "Áreas",
  subtitle: "Terraza, salón, barra… agrupan las mesas del plano",
  id_prefix: "rare",
  default_sort: "orden:asc",
  soft_delete_field: "is_active",
  columns: [
    { key: "name", label: "Área", sortable: true, priority: 1 },
    { key: "orden", label: "Orden", sortable: true, priority: 2 },
    { key: "is_active", label: "Activa", sortable: true, priority: 2 },
  ],
  form: [
    { name: "name", component: "input-text", label: "Nombre", required: true },
    { name: "description", component: "input-textarea", label: "Descripción" },
    { name: "color", component: "input-color", label: "Color" },
    { name: "orden", component: "input-number", label: "Orden" },
    { name: "branch_id", component: "input-text", label: "Sucursal" },
    { name: "is_active", component: "input-switch", label: "Activa" },
  ],
});

/** Texto corto de una fila del plano: «Mesa 4 · Ocupada · Con cambios · 12 min». */
export function board_label(r: BoardRow): string {
  const parts = [r.name, r.estado_cuenta_nombre];
  if (r.estado_servicio_nombre && r.estado_cuenta !== "libre") parts.push(r.estado_servicio_nombre);
  if (r.check_id) parts.push(`${r.minutos_en_estado} min`);
  return parts.join(" · ");
}

function decorate(r: BoardRow): DomainRow {
  return { ...r, etiqueta: board_label(r), total: r.total_cents / 100 };
}

const board_routes = define_routes({
  /** Lista del plano (mismo sobre que la lista de view-list: `data` + `total`). */
  "GET /rest-table/board": async (ctx) => {
    const { q, page, page_size } = nox_view_list_query(ctx.query);
    let rows = await board(ctx.data, { branch_id: ctx.query.get("branch_id") ?? undefined, area_id: ctx.query.get("area_id") ?? undefined });
    const estado = ctx.query.get("estado_cuenta");
    if (estado) rows = rows.filter((r) => r.estado_cuenta === estado);
    if (q) {
      const needle = q.toLowerCase();
      rows = rows.filter((r) => `${r.name} ${r.area ?? ""} ${r.folio ?? ""} ${r.meseros}`.toLowerCase().includes(needle));
    }
    const out = nox_view_list_page(rows.map(decorate), page, page_size);
    return { data: out.data, total: out.total, total_elementos: out.total };
  },
});

export function plano_nodes(rows: BoardRow[]): NoxUiNode[] {
  const by_area = new Map<string, BoardRow[]>();
  for (const r of rows) {
    const k = r.area ?? (r.kind === "cuenta" ? "Mostrador, para llevar y domicilio" : "Sin área");
    by_area.set(k, [...(by_area.get(k) ?? []), r]);
  }
  const out: NoxUiNode[] = [];
  for (const [area, list] of by_area) {
    out.push({ component: "nox.markdown-view", props: { content: `### ${area}` } } as NoxUiNode);
    out.push({
      component: "nox.stack",
      props: { direction: "row", wrap: true, gap: "sm", anchor: "restaurante-plano-area" },
      children: list.map(
        (r) =>
          ({
            component: "nox.badge",
            props: {
              text: board_label(r),
              tone: r.estado_cuenta_tone,
              color: r.estado_cuenta_color,
              icon: r.estado_cuenta_icono,
              anchor: `restaurante-plano-mesa`,
              title: r.meseros ? `Meseros: ${r.meseros}` : undefined,
            },
            text: board_label(r),
          }) as NoxUiNode,
      ),
    } as NoxUiNode);
  }
  return out;
}

const table_module_base = crud_module({
  resource: "rest-table",
  table: rest_table_tables[0]!,
  singular: "Mesa",
  plural: "Mesas",
  subtitle: "Mesas del restaurante; el plano y la lista viven en «Plano de mesas»",
  id_prefix: "rtab",
  default_sort: "name:asc",
  soft_delete_field: "is_active",
  readonly_fields: ["estado_cuenta_actual", "current_check_id", "estado_desde"],
  routes: board_routes,
  columns: [
    { key: "name", label: "Mesa", sortable: true, priority: 1 },
    { key: "capacity", label: "Lugares", sortable: true, priority: 2 },
    { key: "estado_cuenta_actual", label: "Estado", sortable: true, priority: 1 },
    { key: "is_active", label: "Activa", sortable: true, priority: 3 },
  ],
  form: [
    { name: "name", component: "input-text", label: "Nombre o número", required: true },
    { name: "area_id", component: "input-datalist", label: "Área", optionsSource: `${API}/rest-area?as=options` },
    { name: "capacity", component: "input-number", label: "Lugares", min: 1, max: 200 },
    { name: "shape", component: "input-menu", label: "Forma", options: [opt("cuadrada", "Cuadrada"), opt("redonda", "Redonda"), opt("rectangular", "Rectangular")] },
    { name: "x", component: "input-number", label: "Posición X" },
    { name: "y", component: "input-number", label: "Posición Y" },
    { name: "w", component: "input-number", label: "Ancho" },
    { name: "h", component: "input-number", label: "Alto" },
    { name: "branch_id", component: "input-text", label: "Sucursal" },
    { name: "is_active", component: "input-switch", label: "Activa" },
  ],
});

/** Página «Plano de mesas»: plano por área arriba y lista paginada (view-list) con estados y tiempos. */
export const PLANO_PAGE = {
  id: "restaurante.plano",
  path: "plano",
  permission: `subject.${SLUG}.rest-table.read`,
  build: async ({ data }: { data: import("@opus-perpetuus/imperium-core-kit").KirletDataClient }) => {
    const rows = await board(data, {});
    return {
      id: "restaurante.plano",
      owner: SUBJECT_ID,
      title: "Plano de mesas",
      page: {
        component: "nox.page",
        props: { title: "Plano de mesas", subtitle: "Estado de cuenta, estado de servicio y minutos en cada mesa" },
        children: [
          ...plano_nodes(rows),
          nox_view_list({
            anchor: "restaurante-plano-lista",
            source: `${API}/rest-table/board`,
            page_size: 25,
            search: "Buscar mesa, folio o mesero",
            title_key: "name",
            empty: "No hay mesas todavía",
            columns: [
              { key: "name", label: "Mesa / cuenta", mobile: true },
              { key: "area", label: "Área" },
              {
                key: "estado_cuenta_nombre",
                label: "Cuenta",
                mobile: true,
                cells: [{ kind: "badge", key: "estado_cuenta_nombre", props: { toneKey: "estado_cuenta_tone", iconKey: "estado_cuenta_icono" } }],
              },
              {
                key: "estado_servicio_nombre",
                label: "Servicio",
                mobile: true,
                cells: [{ kind: "badge", key: "estado_servicio_nombre", props: { toneKey: "estado_servicio_tone", iconKey: "estado_servicio_icono" } }],
              },
              { key: "minutos_en_estado", label: "Min.", mobile: true },
              { key: "total", label: "Total" },
              { key: "meseros", label: "Meseros" },
            ],
          }),
        ],
      },
    };
  },
};

export const table_module = {
  ...table_module_base,
  pages: [PLANO_PAGE, ...(table_module_base.pages ?? [])],
  menu: [
    { id: "menu-restaurante-plano", label: "Plano de mesas", pageId: "restaurante.plano", path: "plano", permission: `subject.${SLUG}.rest-table.read`, order: 0 },
    { id: "menu-restaurante-mesas", label: "Mesas", pageId: "restaurante.rest-table", path: "rest-table", permission: `subject.${SLUG}.rest-table.read`, order: 10 },
  ],
};
