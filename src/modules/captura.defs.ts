import { define_routes, nox_view_list, nox_view_list_page, nox_view_list_query, type KirletDataClient, type KirletPageBuildArgs, type NoxUiNode } from "@opus-perpetuus/imperium-core-kit";
import { audit_of_check } from "../domain/audit.ts";
import { agregar_desde_menu, ajustar_cantidad, editar_linea } from "../domain/captura.ts";
import { kds_rows, type KdsRow } from "../domain/comanda.ts";
import { avanzar_linea, cursos_en_espera, entregar_listos, expeditor_rows, marchar_curso, tiempos_por_estacion, todo_el_dia } from "../domain/kds.ts";
import { effective_settings } from "../domain/settings.ts";
import { SLUG, SUBJECT_ID } from "./helpers.kit.ts";
import { build_cuenta_page, captura_state } from "./cuenta.page.ts";

export { build_cuenta_page };

// ── Captura de la cuenta (menú táctil, borrador, Confirmar, imprimir) y KDS fase 2 ──

const READ = `subject.${SLUG}.rest-comanda.read`;
const ESTADO: Record<string, string> = { borrador: "Borrador", pendiente: "Pendiente", en_preparacion: "En preparación", listo: "Listo", entregado: "Entregado", cancelado: "Cancelado" };
const TONE: Record<string, string> = { borrador: "neutral", pendiente: "warning", en_preparacion: "info", listo: "success", entregado: "neutral", cancelado: "danger" };
const AVANZAR: Record<string, string> = { pendiente: "Empezar", en_preparacion: "Listo", listo: "Entregar" };
const money = (c: number) => `$${(c / 100).toFixed(2)}`;
const curso_txt = (n: number) => (n ? `Tiempo ${n}` : "Sin tiempo");

/** Ruta interna del lanzador: el segmento es el `path` de la página y el detalle va en `?id=`. */
export const href = (path: string, q: Record<string, string | number | null | undefined> = {}) => {
  const s = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => [k, String(v)])).toString();
  return `/internal/${path}${s ? `?${s}` : ""}`;
};

const md = (content: string): NoxUiNode => ({ component: "nox.markdown-view", props: { content } }) as NoxUiNode;
const alert = (text: string, tone = "info"): NoxUiNode => ({ component: "nox.alert", props: { tone, text }, text }) as NoxUiNode;
const row = (children: NoxUiNode[], anchor?: string): NoxUiNode => ({ component: "nox.stack", props: { direction: "row", wrap: true, gap: "sm", ...(anchor ? { anchor } : {}) }, children }) as NoxUiNode;
const col = (children: NoxUiNode[], anchor?: string): NoxUiNode => ({ component: "nox.stack", props: { direction: "column", gap: "sm", ...(anchor ? { anchor } : {}) }, children }) as NoxUiNode;
const link = (text: string, to: string, anchor: string): NoxUiNode => ({ component: "nox.link", props: { href: to, text, anchor }, text }) as NoxUiNode;
const badge = (text: string, tone: string): NoxUiNode => ({ component: "nox.badge", props: { text, tone }, text }) as NoxUiNode;
/**
 * Botón que escribe. La acción va relativa a la app (`api://rest-comanda/…`): el
 * lanzador le antepone `/m/subject-restaurante`. Sin `then` recarga la página.
 */
export const action = (text: string, method: string, path: string, anchor: string, extra: { body?: Record<string, unknown>; confirm?: string; then?: string; variant?: string } = {}): NoxUiNode =>
  ({ component: "nox.button", props: { text, method, action: `api://${path}`, anchor, ...extra }, text }) as NoxUiNode;
const form = (path: string, anchor: string, fields: NoxUiNode[], submit: string, extra: { method?: string; confirm?: string; then?: string } = {}): NoxUiNode =>
  ({
    component: "nox.form",
    props: { method: extra.method ?? "POST", action: `api://${path}`, anchor, ...(extra.confirm ? { confirm: extra.confirm } : {}), ...(extra.then ? { then: extra.then } : {}) },
    children: [...fields, { component: "nox.button", props: { text: submit, anchor: `${anchor}-enviar` }, text: submit } as NoxUiNode],
  }) as NoxUiNode;

const page = (id: string, title: string, subtitle: string, children: NoxUiNode[]) => ({ id, owner: SUBJECT_ID, title, page: { component: "nox.page", props: { title, subtitle }, children } });

// ── Rutas ──────────────────────────────────────────────────────────────────────

const list = <T>(ctx: { query: URLSearchParams }, rows: T[], text: (r: T) => string) => {
  const { q, page: p, page_size } = nox_view_list_query(ctx.query);
  const filtered = q ? rows.filter((r) => text(r).toLowerCase().includes(q.toLowerCase())) : rows;
  const out = nox_view_list_page(filtered, p, page_size);
  return { data: out.data, total: out.total, total_elementos: out.total };
};

export const captura_routes = define_routes({
  "GET /rest-comanda/cuentas": async (ctx) => {
    const checks = (await ctx.data.findMany("rest_check", { where: { estado_cuenta: { in: ["ocupada", "por_cobrar"] } }, limit: 5000 })).sort((a, b) => String(b.abierta_en ?? b.created_at).localeCompare(String(a.abierta_en ?? a.created_at)));
    const tables = new Map((await ctx.data.findMany("rest_table", { limit: 5000 })).map((t) => [String(t.id), String(t.name)]));
    const lines = await ctx.data.findMany("rest_check_line", { limit: 20000 });
    const rows = checks.map((c) => ({
      _id: String(c.id),
      _href: href("cuenta", { id: String(c.id) }),
      id: String(c.id),
      folio: String(c.folio),
      mesa: c.table_id ? (tables.get(String(c.table_id)) ?? "") : String(c.tipo ?? "").replace("_", " "),
      estado: String(c.estado_cuenta),
      servicio: String(c.estado_servicio ?? ""),
      borrador: lines.filter((l) => l.check_id === c.id && l.estado_linea === "borrador").length,
      subtotal: money(Number(c.subtotal_cents ?? 0)),
    }));
    return list(ctx, rows, (r) => `${r.folio} ${r.mesa}`);
  },
  "GET /rest-comanda/:id/captura": async (ctx) => {
    const st = await captura_state(ctx.data, ctx.params.id!);
    if (!st) return ctx.json({ error: "cuenta_no_encontrada", message: "La cuenta no existe" }, 404);
    return { data: st };
  },
  "GET /rest-comanda/:id/bitacora": async (ctx) => {
    const rows = (await audit_of_check(ctx.data, ctx.params.id!)).reverse().map((r) => ({ ...r, cuando: String(r.ocurrio_en ?? "") }));
    return list(ctx, rows, (r) => `${r.accion} ${r.usuario ?? ""} ${r.motivo ?? ""}`);
  },
  "POST /rest-comanda/:id/agregar": async (ctx) => ctx.created(await agregar_desde_menu(ctx.data, ctx.actor, ctx.params.id!, await ctx.body())),
  "POST /rest-comanda/linea/:id/editar": async (ctx) => ({ data: await editar_linea(ctx.data, ctx.actor, ctx.params.id!, await ctx.body()) }),
  "POST /rest-comanda/linea/:id/mas": async (ctx) => ({ data: await ajustar_cantidad(ctx.data, ctx.actor, ctx.params.id!, 1) }),
  "POST /rest-comanda/linea/:id/menos": async (ctx) => ({ data: await ajustar_cantidad(ctx.data, ctx.actor, ctx.params.id!, -1) }),
  "POST /rest-comanda/linea/:id/avanzar": async (ctx) => ({ data: await avanzar_linea(ctx.data, ctx.actor, ctx.params.id!) }),
  "POST /rest-comanda/:id/marchar": async (ctx) => {
    const b = await ctx.body<{ curso?: unknown }>();
    return { data: await marchar_curso(ctx.data, ctx.actor, ctx.params.id!, b.curso) };
  },
  "POST /rest-comanda/:id/entregar-listos": async (ctx) => ({ data: await entregar_listos(ctx.data, ctx.actor, ctx.params.id!) }),
  "GET /rest-comanda/expeditor": async (ctx) => {
    const rows = await expeditor_rows(ctx.data, { branch_id: ctx.query.get("branch_id") || undefined });
    return list(ctx, rows.map((r) => ({ ...r, _id: r.id, _href: href("cuenta", { id: r.id }) })), (r) => `${r.folio} ${r.mesa} ${r.meseros}`);
  },
  "GET /rest-comanda/kds/todo-el-dia": async (ctx) => {
    const rows = await todo_el_dia(ctx.data, { station_id: ctx.query.get("station_id") || undefined, branch_id: ctx.query.get("branch_id") || undefined });
    return list(ctx, rows, (r) => `${r.producto} ${r.estacion}`);
  },
  "GET /rest-comanda/kds/tiempos": async (ctx) => list(ctx, await tiempos_por_estacion(ctx.data), (r) => r.estacion),
});

// La página de la cuenta (pestañas Menú, Borrador, Comanda…) vive en cuenta.page.ts (#512).

// ── Páginas: KDS por estación, expeditor y «todo el día» ─────────────────────────

async function station_links(data: KirletDataClient, path: string, current: string, anchor: string): Promise<NoxUiNode> {
  const stations = (await data.findMany("rest_station", { limit: 500 })).filter((s) => s.is_active !== false).sort((a, b) => Number(a.orden ?? 0) - Number(b.orden ?? 0));
  return row(
    [link(current ? "Todas" : "● Todas", href(path), anchor), ...stations.map((s) => link(current === s.id ? `● ${s.name}` : String(s.name), href(path, { station_id: String(s.id) }), anchor))],
    `${anchor}s`,
  );
}

function kds_ticket(rows: KdsRow[]): NoxUiNode {
  const first = rows[0]!;
  const max = Math.max(...rows.map((r) => r.minutos));
  const kids: NoxUiNode[] = [md(`#### ${first.mesa ? `Mesa ${first.mesa}` : "Sin mesa"} · ${first.folio} · ${max} min`)];
  for (const r of rows) {
    const text = [`**${r.cantidad} × ${r.producto}**`, r.curso ? curso_txt(r.curso) : "", r.modificadores ? `+ ${r.modificadores}` : "", r.notas ? `_${r.notas}_` : "", r.aviso ? `**${r.aviso}**` : "", `${r.minutos} min`].filter(Boolean).join(" · ");
    const btn = r.aviso === "CANCELADO" ? action("Enterado", "POST", `rest-comanda/kds/${r.id}/descartar`, "restaurante-kds-descartar") : action(AVANZAR[r.estado_linea] ?? "Avanzar", "POST", `rest-comanda/linea/${r.id}/avanzar`, "restaurante-kds-avanzar");
    kids.push(row([badge(r.aviso === "CANCELADO" ? "Cancelado" : (ESTADO[r.estado_linea] ?? r.estado_linea), r.aviso === "CANCELADO" ? "danger" : (TONE[r.estado_linea] ?? "neutral")), md(text), btn], "restaurante-kds-linea"));
  }
  return col(kids, "restaurante-kds-ticket");
}

export async function build_kds_page({ url, data }: Pick<KirletPageBuildArgs, "url" | "data">) {
  const station_id = url?.searchParams.get("station_id") ?? "";
  const settings = await effective_settings(data, "");
  const children: NoxUiNode[] = [
    row([link("Expeditor", href("expeditor"), "restaurante-ir-expeditor"), link("Todo el día", href("todo-el-dia", { station_id: station_id || null }), "restaurante-ir-todo-el-dia"), link("Cuentas", href("cuenta"), "restaurante-ir-cuentas")]),
    await station_links(data, "cocina", station_id, "restaurante-kds-estacion"),
  ];
  if (settings.cocina_usa_sistema === "papel") children.push(alert("La cocina trabaja solo con papel (Ajustes): la pantalla queda vacía.", "warning"));
  const rows = await kds_rows(data, { station_id: station_id || undefined });
  const by = new Map<string, KdsRow[]>();
  for (const r of rows.filter((x) => x.estado_linea !== "listo" || x.aviso)) by.set(r.check_id, [...(by.get(r.check_id) ?? []), r]);
  if (!by.size) children.push(md("_Nada por preparar._"));
  for (const group of [...by.values()].sort((a, b) => Math.max(...b.map((r) => r.minutos)) - Math.max(...a.map((r) => r.minutos)))) children.push(kds_ticket(group));
  children.push(md("### Todas las líneas"));
  children.push(
    nox_view_list({
      anchor: "restaurante-kds-lista",
      source: `api://rest-comanda/kds${station_id ? `?station_id=${encodeURIComponent(station_id)}` : ""}`,
      page_size: 25,
      search: "Buscar cuenta, mesa o platillo",
      title_key: "producto",
      empty: "No hay platillos pendientes",
      columns: [
        { key: "folio", label: "Cuenta", mobile: true },
        { key: "mesa", label: "Mesa", mobile: true },
        { key: "producto", label: "Platillo", mobile: true },
        { key: "cantidad", label: "Cant.", mobile: true },
        { key: "curso", label: "Tiempo" },
        { key: "notas", label: "Notas" },
        { key: "modificadores", label: "Modificadores" },
        { key: "estacion", label: "Estación" },
        { key: "estado_linea", label: "Estado", mobile: true },
        { key: "aviso", label: "Aviso", mobile: true },
        { key: "minutos", label: "Min.", mobile: true },
      ],
    }),
  );
  return page("restaurante.kds", "Cocina y barra", "Toca el botón de cada platillo: Empezar → Listo; lo listo pasa al expeditor", children);
}

export async function build_expeditor_page({ data }: Pick<KirletPageBuildArgs, "url" | "data">) {
  const rows = await expeditor_rows(data);
  const children: NoxUiNode[] = [row([link("Cocina", href("cocina"), "restaurante-ir-cocina"), link("Todo el día", href("todo-el-dia"), "restaurante-ir-todo-el-dia"), link("Cuentas", href("cuenta"), "restaurante-ir-cuentas")])];
  const actionable = rows.filter((r) => r.listos || r.siguiente_curso);
  if (!actionable.length) children.push(md("_Nada que entregar ni tiempos en espera._"));
  for (const r of actionable) {
    const btns: NoxUiNode[] = [];
    if (r.listos) btns.push(action(`Entregar ${r.listos} listo${r.listos > 1 ? "s" : ""}`, "POST", `rest-comanda/${r.check_id}/entregar-listos`, "restaurante-expeditor-entregar"));
    if (r.siguiente_curso) btns.push(action(`Marchar ${curso_txt(r.siguiente_curso).toLowerCase()}`, "POST", `rest-comanda/${r.check_id}/marchar`, "restaurante-expeditor-marchar", { body: { curso: r.siguiente_curso } }));
    children.push(
      col([md(`#### ${r.mesa ? `Mesa ${r.mesa}` : ""} · ${r.folio} · ${r.estado}${r.listo_para_servir ? " ✔" : ""}`), md(`${r.estaciones || "—"}${r.cursos_en_espera ? ` · En espera: ${r.cursos_en_espera}` : ""} · ${r.minutos} min`), row(btns)], "restaurante-expeditor-cuenta"),
    );
  }
  children.push(
    nox_view_list({
      anchor: "restaurante-expeditor-lista",
      source: `api://rest-comanda/expeditor`,
      page_size: 25,
      search: "Buscar cuenta, mesa o mesero",
      title_key: "folio",
      empty: "No hay cuentas en cocina",
      columns: [
        { key: "folio", label: "Cuenta", mobile: true },
        { key: "mesa", label: "Mesa", mobile: true },
        { key: "estado", label: "Estado", mobile: true },
        { key: "estaciones", label: "Por estación" },
        { key: "pendientes", label: "Pend." },
        { key: "en_preparacion", label: "Prep." },
        { key: "listos", label: "Listos", mobile: true },
        { key: "cursos_en_espera", label: "Tiempos en espera", mobile: true },
        { key: "meseros", label: "Meseros" },
        { key: "minutos", label: "Min.", mobile: true },
      ],
    }),
  );
  children.push(md("### Tiempos promedio por estación"));
  children.push(
    nox_view_list({
      anchor: "restaurante-expeditor-tiempos",
      source: `api://rest-comanda/kds/tiempos`,
      page_size: 25,
      search: false,
      empty: "Aún no hay platillos entregados",
      columns: [
        { key: "estacion", label: "Estación", mobile: true },
        { key: "platillos", label: "Platillos", mobile: true },
        { key: "min_preparacion", label: "Min. a listo", mobile: true },
        { key: "min_entrega", label: "Min. a entregado", mobile: true },
      ],
    }),
  );
  return page("restaurante.expeditor", "Expeditor", "Qué cuenta está lista para servir, qué falta por estación y qué tiempos esperan", children);
}

export async function build_todo_el_dia_page({ url, data }: Pick<KirletPageBuildArgs, "url" | "data">) {
  const station_id = url?.searchParams.get("station_id") ?? "";
  return page("restaurante.todo-el-dia", "Todo el día", "Cuánto hay que preparar de cada platillo, sumando todas las cuentas", [
    row([link("Cocina", href("cocina", { station_id: station_id || null }), "restaurante-ir-cocina"), link("Expeditor", href("expeditor"), "restaurante-ir-expeditor")]),
    await station_links(data, "todo-el-dia", station_id, "restaurante-todo-el-dia-estacion"),
    nox_view_list({
      anchor: "restaurante-todo-el-dia-lista",
      source: `api://rest-comanda/kds/todo-el-dia${station_id ? `?station_id=${encodeURIComponent(station_id)}` : ""}`,
      page_size: 50,
      search: "Buscar platillo",
      title_key: "producto",
      empty: "Nada por preparar",
      columns: [
        { key: "producto", label: "Platillo", mobile: true },
        { key: "por_hacer", label: "Por hacer", mobile: true },
        { key: "pendientes", label: "Sin empezar" },
        { key: "en_preparacion", label: "En preparación" },
        { key: "en_espera", label: "En espera (tiempos)", mobile: true },
        { key: "estacion", label: "Estación" },
        { key: "cuentas", label: "Cuentas" },
      ],
    }),
  ]);
}

export const CAPTURA_PAGES = [
  { id: "restaurante.cuenta", path: "cuenta", permission: READ, build: build_cuenta_page },
  { id: "restaurante.expeditor", path: "expeditor", permission: READ, build: build_expeditor_page },
  { id: "restaurante.todo-el-dia", path: "todo-el-dia", permission: READ, build: build_todo_el_dia_page },
];

