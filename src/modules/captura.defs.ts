import { define_routes, nox_view_list, nox_view_list_page, nox_view_list_query, type DomainRow, type KirletDataClient, type KirletPageBuildArgs, type NoxUiNode } from "@opus-perpetuus/imperium-core-kit";
import { audit_of_check } from "../domain/audit.ts";
import { agregar_desde_menu, ajustar_cantidad, editar_linea, modifiers_for } from "../domain/captura.ts";
import { clamp_curso, curso_marchado } from "../domain/checks.ts";
import { kds_rows, print_status, touch_menu, type KdsRow } from "../domain/comanda.ts";
import { avanzar_linea, cursos_en_espera, entregar_listos, expeditor_rows, marchar_curso, tiempos_por_estacion, todo_el_dia } from "../domain/kds.ts";
import { effective_settings } from "../domain/settings.ts";
import { API, SLUG, SUBJECT_ID } from "./helpers.kit.ts";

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
const field = (component: string, name: string, label: string, props: Record<string, unknown> = {}): NoxUiNode => ({ component: `nox.${component}`, props: { name, label, anchor: `field-${name}`, ...props } }) as NoxUiNode;
const CURSO_OPTS = [0, 1, 2, 3, 4].map((n) => ({ value: String(n), label: curso_txt(n) }));

const page = (id: string, title: string, subtitle: string, children: NoxUiNode[]) => ({ id, owner: SUBJECT_ID, title, page: { component: "nox.page", props: { title, subtitle }, children } });

// ── Rutas ──────────────────────────────────────────────────────────────────────

async function captura_state(data: KirletDataClient, id: string) {
  const check = await data.findOne("rest_check", { id });
  if (!check) return null;
  const lines = (await data.findMany("rest_check_line", { where: { check_id: id }, limit: 5000 })).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const mods = await data.findMany("rest_line_modifier", { limit: 20000 });
  const with_mods = lines.map((l) => ({ ...l, modificadores: mods.filter((m) => m.line_id === l.id) }));
  return {
    check,
    borrador: with_mods.filter((l) => l.estado_linea === "borrador"),
    comanda: with_mods.filter((l) => l.estado_linea !== "borrador"),
    cursos_en_espera: cursos_en_espera(check, lines),
    estaciones: await print_status(data, id),
  };
}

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

// ── Página: captura de la cuenta ───────────────────────────────────────────────

function line_text(l: DomainRow & { modificadores: DomainRow[] }, check: DomainRow): string {
  const mods = l.modificadores.map((m) => String(m.nombre)).join(", ");
  const curso = Number(l.curso ?? 0);
  const bits = [`**${Number(l.cantidad)} × ${String(l.product_name ?? l.product_id)}**`, money(Number(l.precio_cents) * Number(l.cantidad))];
  if (curso) bits.push(l.estado_linea !== "borrador" && !curso_marchado(check, curso) ? `${curso_txt(curso)} (en espera)` : curso_txt(curso));
  if (mods) bits.push(`+ ${mods}`);
  if (l.notas) bits.push(`_${String(l.notas)}_`);
  if (l.cambio_pendiente) bits.push(l.estado_linea === "cancelado" ? "**CANCELADO sin imprimir**" : "**CAMBIO sin imprimir**");
  return bits.join(" · ");
}

async function edit_form(data: KirletDataClient, l: DomainRow & { modificadores: DomainRow[] }): Promise<NoxUiNode> {
  const opts = await modifiers_for(data, { id: String(l.product_id), category: await category_of(String(l.product_id)) });
  const fields = [
    field("input-number", "cantidad", "Cantidad", { value: Number(l.cantidad), min: 1, max: 999 }),
    field("input-textarea", "notas", "Notas para cocina", { value: String(l.notas ?? "") }),
  ];
  if (opts.length) {
    fields.push(
      field("input-checkbox-group", "modifier_ids", "Modificadores", {
        value: l.modificadores.map((m) => String(m.modifier_id ?? "")).filter(Boolean),
        options: opts.map((m) => ({ value: m.id, label: `${m.grupo}: ${m.nombre}${m.precio_cents ? ` (+${money(m.precio_cents)})` : ""}` })),
      }),
    );
  }
  if (l.estado_linea === "borrador") fields.push(field("input-menu", "curso", "Tiempo", { value: String(Number(l.curso ?? 0)), options: CURSO_OPTS }));
  return form(`rest-comanda/linea/${l.id}/editar`, "restaurante-cuenta-linea-editar", fields, "Guardar cambios");
}

let category_cache: { at: number; map: Map<string, string> } | null = null;
async function category_of(product_id: string): Promise<string> {
  if (!category_cache || Date.now() - category_cache.at > 30_000) {
    category_cache = { at: Date.now(), map: new Map((await touch_menu("")).flatMap((c) => c.platillos.map((p) => [p.id, p.category] as [string, string]))) };
  }
  return category_cache.map.get(product_id) ?? "";
}

async function cuentas_index(data: KirletDataClient) {
  const tables = (await data.findMany("rest_table", { limit: 5000 })).filter((t) => t.is_active !== false);
  const busy = new Set((await data.findMany("rest_check", { where: { estado_cuenta: { in: ["ocupada", "por_cobrar"] } }, limit: 5000 })).map((c) => String(c.table_id ?? "")));
  const free = tables.filter((t) => !busy.has(String(t.id))).sort((a, b) => String(a.name).localeCompare(String(b.name), "es", { numeric: true }));
  return page("restaurante.cuenta", "Cuentas abiertas", "Abre una cuenta o entra a una para tomar el pedido", [
    form(
      "rest-check/open",
      "restaurante-cuenta-abrir",
      [
        field("input-menu", "tipo", "Tipo", { value: "mesa", options: [{ value: "mesa", label: "Mesa" }, { value: "mostrador", label: "Mostrador" }, { value: "para_llevar", label: "Para llevar" }, { value: "delivery", label: "A domicilio" }] }),
        field("input-menu", "table_id", "Mesa libre", { options: free.map((t) => ({ value: String(t.id), label: String(t.name) })) }),
        field("input-number", "comensales", "Comensales", { value: 1, min: 1, max: 200 }),
      ],
      "Abrir cuenta",
      { then: "restaurante.cuenta?id={id}" },
    ),
    nox_view_list({
      anchor: "restaurante-cuentas-lista",
      source: `${API}/rest-comanda/cuentas`,
      page_size: 25,
      search: "Buscar cuenta o mesa",
      title_key: "folio",
      empty: "No hay cuentas abiertas",
      columns: [
        { key: "folio", label: "Cuenta", mobile: true },
        { key: "mesa", label: "Mesa", mobile: true },
        { key: "estado", label: "Estado", mobile: true },
        { key: "servicio", label: "Servicio" },
        { key: "borrador", label: "En borrador", mobile: true },
        { key: "subtotal", label: "Subtotal", mobile: true },
      ],
    }),
  ]);
}

export async function build_cuenta_page({ url, data }: Pick<KirletPageBuildArgs, "url" | "data">) {
  const id = url?.searchParams.get("id") ?? "";
  if (!id) return cuentas_index(data);
  const st = await captura_state(data, id);
  if (!st) return page("restaurante.cuenta", "Cuenta", "", [alert("La cuenta no existe.", "danger"), link("Ver cuentas abiertas", href("cuenta"), "restaurante-cuenta-volver")]);
  const { check, borrador, comanda } = st;
  const open = check.estado_cuenta === "ocupada" || check.estado_cuenta === "por_cobrar";
  const table = check.table_id ? await data.findOne("rest_table", { id: String(check.table_id) }) : null;
  const curso = clamp_curso(url?.searchParams.get("curso") ?? 0);
  const title = `Cuenta ${check.folio}${table ? ` · Mesa ${table.name}` : ""}`;
  const children: NoxUiNode[] = [
    row([link("← Cuentas abiertas", href("cuenta"), "restaurante-cuenta-volver"), link("Cocina", href("cocina"), "restaurante-ir-cocina"), link("Expeditor", href("expeditor"), "restaurante-ir-expeditor")]),
    md(`**${ESTADO[String(check.estado_cuenta)] ?? String(check.estado_cuenta).replace("_", " ")}** · Subtotal **${money(Number(check.subtotal_cents ?? 0))}** · ${borrador.length} en borrador · ${comanda.filter((l) => l.estado_linea !== "cancelado").length} en comanda`),
  ];
  if (!open) {
    children.push(alert("La cuenta ya está cerrada: solo lectura.", "warning"));
  } else {
    // Menú táctil: un toque agrega 1 al borrador en el tiempo elegido.
    children.push(md("### Menú"));
    children.push(
      row(
        [0, 1, 2, 3].map((n) => link(n === curso ? `● ${curso_txt(n)}` : curso_txt(n), href("cuenta", { id, curso: n || null }), "restaurante-cuenta-tiempo")),
        "restaurante-cuenta-tiempos",
      ),
    );
    for (const c of await touch_menu(String(check.branch_id ?? ""))) {
      children.push(md(`#### ${c.nombre}`));
      children.push(
        row(
          c.platillos.map((p) => action(`${p.name} · ${money(p.price_cents)}`, "POST", `rest-comanda/${id}/agregar`, "restaurante-cuenta-platillo", { body: { product_id: p.id, curso } })),
          "restaurante-cuenta-menu",
        ),
      );
    }
  }
  children.push(md(`### Borrador (${borrador.length})`));
  if (!borrador.length) children.push(md("_Toca un platillo del menú para agregarlo._"));
  for (const l of borrador) {
    children.push(
      col(
        [
          md(line_text(l, check)),
          row([
            action("+", "POST", `rest-comanda/linea/${l.id}/mas`, "restaurante-cuenta-linea-mas"),
            action("−", "POST", `rest-comanda/linea/${l.id}/menos`, "restaurante-cuenta-linea-menos"),
            action("Quitar", "DELETE", `rest-check-line/${l.id}`, "restaurante-cuenta-linea-quitar", { confirm: "¿Quitar este platillo del borrador?" }),
          ]),
          ...(open ? [await edit_form(data, l)] : []),
        ],
        "restaurante-cuenta-borrador-linea",
      ),
    );
  }
  if (open && borrador.length) {
    children.push(action(`Confirmar (${borrador.length})`, "POST", `rest-check/${id}/confirm`, "restaurante-cuenta-confirmar", { variant: "primary" }));
    children.push(md("_Confirmar manda el pedido a la comanda y a la pantalla de cocina. No imprime: imprime con los botones de abajo._"));
  }
  children.push(md(`### Comanda (${comanda.length})`));
  for (const l of comanda) {
    const st_l = String(l.estado_linea);
    const kids: NoxUiNode[] = [row([badge(ESTADO[st_l] ?? st_l, TONE[st_l] ?? "neutral"), md(line_text(l, check))])];
    if (open && st_l !== "cancelado") {
      kids.push(
        row([
          action("+", "POST", `rest-comanda/linea/${l.id}/mas`, "restaurante-cuenta-linea-mas"),
          ...(Number(l.cantidad) > 1 ? [action("−", "POST", `rest-comanda/linea/${l.id}/menos`, "restaurante-cuenta-linea-menos")] : []),
          ...(AVANZAR[st_l] ? [action(AVANZAR[st_l]!, "POST", `rest-comanda/linea/${l.id}/avanzar`, "restaurante-cuenta-linea-avanzar")] : []),
        ]),
      );
      if (st_l !== "entregado") {
        kids.push(await edit_form(data, l));
        kids.push(
          form(
            `rest-check-line/${l.id}/cancel`,
            "restaurante-cuenta-linea-cancelar",
            [field("input-text", "motivo", "Motivo de cancelación", { required: true }), field("input-text", "autorizo", "Autorizó (si lo pide el ajuste)")],
            "Cancelar platillo",
            { confirm: "¿Cancelar este platillo? Queda en la bitácora." },
          ),
        );
      }
    }
    children.push(col(kids, "restaurante-cuenta-comanda-linea"));
  }
  if (open && st.cursos_en_espera.length) {
    children.push(md("### Tiempos en espera"));
    children.push(row(st.cursos_en_espera.map((n) => action(`Marchar ${curso_txt(n).toLowerCase()}`, "POST", `rest-comanda/${id}/marchar`, "restaurante-cuenta-marchar", { body: { curso: n } }))));
  }
  // Solo estaciones con algo por imprimir o ya impresas (reimprimir); el borrador no cuenta.
  const printable = st.estaciones.filter((e) => e.pendientes > 0 || e.reimpresion);
  if (printable.length) {
    children.push(md("### Imprimir por estación"));
    children.push(
      row(
        printable.map((e) =>
          action(
            e.pendientes ? `Imprimir ${e.estacion} (${e.pendientes})` : `Reimprimir ${e.estacion}`,
            "POST",
            `rest-comanda/${id}/imprimir`,
            "restaurante-cuenta-imprimir",
            { body: { station_id: e.estacion_id } },
          ),
        ),
        "restaurante-cuenta-estaciones",
      ),
    );
  }
  children.push(md("### Bitácora"));
  children.push(
    nox_view_list({
      anchor: "restaurante-cuenta-bitacora",
      source: `${API}/rest-comanda/${id}/bitacora`,
      page_size: 10,
      search: false,
      empty: "Sin movimientos",
      columns: [
        { key: "cuando", label: "Cuándo", mobile: true },
        { key: "accion", label: "Acción", mobile: true },
        { key: "usuario", label: "Usuario", mobile: true },
        { key: "motivo", label: "Motivo" },
        { key: "autorizo", label: "Autorizó" },
      ],
    }),
  );
  return page("restaurante.cuenta", title, "Toca platillos, ajusta el borrador y confirma; imprime a mano por estación", children);
}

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
      source: `${API}/rest-comanda/kds${station_id ? `?station_id=${encodeURIComponent(station_id)}` : ""}`,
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
      source: `${API}/rest-comanda/expeditor`,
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
      source: `${API}/rest-comanda/kds/tiempos`,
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
      source: `${API}/rest-comanda/kds/todo-el-dia${station_id ? `?station_id=${encodeURIComponent(station_id)}` : ""}`,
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

