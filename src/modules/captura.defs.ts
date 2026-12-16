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
    const rows = (await audit_of_check(ctx.data, ctx.params.id!)).reverse().map((r) => ({ ...r, cuando: hora_local(r.ocurrio_en), accion: accion_txt(r.accion) }));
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
    const fotos = await fotos_platillos();
    return list(ctx, rows.map((r) => ({ ...r, imagen: fotos.get(r.product_id) ?? "" })), (r) => `${r.producto} ${r.estacion}`);
  },
  "GET /rest-comanda/kds/tiempos": async (ctx) => list(ctx, await tiempos_por_estacion(ctx.data), (r) => r.estacion),
});

// La página de la cuenta (pestañas Menú, Borrador, Comanda…) vive en cuenta.page.ts (#512).

// ── Páginas: KDS por estación, expeditor y «todo el día» ─────────────────────────
// Viven en cocina.page.ts (UX v2 #512: pestañas, tarjetas con foto y view-list).
import { build_expeditor_page, build_kds_page, build_todo_el_dia_page, fotos_platillos } from "./cocina.page.ts";

/** Hora local de México (no ISO en UTC): «15/12/2026 19:15». */
export function hora_local(v: unknown): string {
  const d = new Date(String(v ?? ""));
  if (Number.isNaN(d.getTime())) return String(v ?? "");
  const p = Object.fromEntries(new Intl.DateTimeFormat("es-MX", { timeZone: "America/Mexico_City", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(d).map((x) => [x.type, x.value]));
  return p.day + "/" + p.month + "/" + p.year + " " + (p.hour === "24" ? "00" : p.hour) + ":" + p.minute;
}

const ACCION_TXT: Record<string, string> = { crear: "Cuenta abierta", confirmar: "Pedido confirmado", agregar: "Platillo agregado", modificar: "Platillo modificado", cancelar: "Cancelado", imprimir: "Impreso", cambiar_mesa: "Cambio de mesa", unir: "Cuentas unidas", asignar_mesero: "Mesero asignado", quitar_mesero: "Mesero quitado", precuenta: "Precuenta", cobrar: "Cobro", cerrar: "Cuenta cerrada", facturar: "Facturada", estado: "Cambio de estado", pedido_publico: "Pedido en línea", aceptar_pedido: "Pedido aceptado", rechazar_pedido: "Pedido rechazado", entrega: "Entrega", consumo: "Consumo de insumos", offline: "Sin conexión", lealtad: "Lealtad", propinas: "Propinas", reserva: "Reservación" };
export const accion_txt = (a: unknown): string => ACCION_TXT[String(a)] ?? String(a ?? "").replace(/_/g, " ");

export { build_expeditor_page, build_kds_page, build_todo_el_dia_page };

export const CAPTURA_PAGES = [
  { id: "restaurante.cuenta", path: "cuenta", permission: READ, build: build_cuenta_page },
  { id: "restaurante.expeditor", path: "expeditor", permission: READ, build: build_expeditor_page },
  { id: "restaurante.todo-el-dia", path: "todo-el-dia", permission: READ, build: build_todo_el_dia_page },
];

