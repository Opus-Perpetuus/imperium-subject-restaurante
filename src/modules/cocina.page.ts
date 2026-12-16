import { nox_view_list, type KirletDataClient, type KirletPageBuildArgs, type NoxUiNode } from "@opus-perpetuus/imperium-core-kit";
import { kds_rows, touch_menu, type KdsRow } from "../domain/comanda.ts";
import { expeditor_rows } from "../domain/kds.ts";
import { effective_settings } from "../domain/settings.ts";
import { alerta, boton, columna, fila, insignia, md, pagina, ruta, tabs, tarjeta, stats, vacio } from "../ui/nodes.ts";

// ── Cocina (KDS), Expeditor y Todo el día (#512, UX v2) ─────────────────────────
// Pestañas (nox.tabs) en vez de filas de enlaces: arriba la vista (Cocina, Lista, Expeditor, Todo el día,
// Tiempos) y debajo la estación. Cada cuenta es una tarjeta (nox.card) con una tarjeta por platillo, con su
// foto si Almacén la tiene, y un solo botón (Empezar → Listo). Las listas largas van en view-list paginado.

const ESTADO: Record<string, string> = { pendiente: "Pendiente", en_preparacion: "En preparación", listo: "Listo", entregado: "Entregado", cancelado: "Cancelado" };
const TONE: Record<string, string> = { pendiente: "warning", en_preparacion: "info", listo: "success", entregado: "neutral", cancelado: "danger" };
const AVANZAR: Record<string, string> = { pendiente: "Empezar", en_preparacion: "Listo", listo: "Entregar" };
const curso_txt = (n: number) => (n ? `Tiempo ${n}` : "Sin tiempo");

let fotos_cache: { at: number; map: Map<string, string> } | null = null;
/** Foto de cada platillo (id → URL) según el menú; 30 s de caché. Sin foto no hay entrada. */
export async function fotos_platillos(): Promise<Map<string, string>> {
  if (!fotos_cache || Date.now() - fotos_cache.at > 30_000) {
    const menu = await touch_menu("").catch(() => []);
    fotos_cache = { at: Date.now(), map: new Map(menu.flatMap((c) => c.platillos.filter((p) => p.image).map((p) => [p.id, String(p.image)] as [string, string]))) };
  }
  return fotos_cache.map;
}

/** Pruebas: olvida la caché de fotos (tras cambiar la fuente del menú). */
export function reset_fotos_platillos(): void {
  fotos_cache = null;
}

type Vista = "cocina" | "lista" | "expeditor" | "todo-el-dia" | "tiempos";

/** Pestañas de la cocina: las mismas en las tres páginas para moverse sin enlaces sueltos. */
function vistas(activa: Vista, station_id: string): NoxUiNode {
  const st = station_id || null;
  return tabs(
    "Vistas de cocina",
    [
      { id: "cocina", label: "Tickets", href: ruta("cocina", { station_id: st }), active: activa === "cocina" },
      { id: "lista", label: "Lista", href: ruta("cocina", { station_id: st, vista: "lista" }), active: activa === "lista" },
      { id: "expeditor", label: "Expeditor", href: ruta("expeditor"), active: activa === "expeditor" },
      { id: "todo-el-dia", label: "Todo el día", href: ruta("todo-el-dia", { station_id: st }), active: activa === "todo-el-dia" },
      { id: "tiempos", label: "Tiempos", href: ruta("expeditor", { vista: "tiempos" }), active: activa === "tiempos" },
    ],
    "restaurante-cocina-vistas",
  );
}

/** Pestañas por estación, con cuántos platillos tiene cada una. */
async function estaciones(data: KirletDataClient, path: string, current: string, anchor: string, extra: Record<string, string> = {}, counts?: Map<string, number>): Promise<NoxUiNode> {
  const list = (await data.findMany("rest_station", { limit: 500 })).filter((s) => s.is_active !== false).sort((a, b) => Number(a.orden ?? 0) - Number(b.orden ?? 0));
  const total = counts ? [...counts.values()].reduce((a, b) => a + b, 0) : undefined;
  return tabs(
    "Estaciones",
    [
      { id: "todas", label: "Todas", href: ruta(path, extra), active: !current, ...(total ? { count: total } : {}) },
      ...list.map((s) => ({ id: String(s.id), label: String(s.name), href: ruta(path, { ...extra, station_id: String(s.id) }), active: current === s.id, ...(counts?.get(String(s.id)) ? { count: counts.get(String(s.id)) } : {}) })),
    ],
    `${anchor}s`,
  );
}

const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** Miniatura 44×44 (nox.html con img): la foto no debe agrandar el ticket de cocina. */
const miniatura = (url: string, alt: string): NoxUiNode => ({ component: "nox.html", props: { html: '<img src="' + esc(url) + '" alt="' + esc(alt) + '" width="44" height="44" loading="lazy">', anchor: "restaurante-kds-miniatura" } }) as NoxUiNode;

function linea_card(r: KdsRow, foto: string | undefined): NoxUiNode {
  const cancelado = r.aviso === "CANCELADO";
  const detalle = [r.curso ? curso_txt(r.curso) : "", r.modificadores ? "+ " + r.modificadores : "", r.notas ? "_" + r.notas + "_" : "", r.aviso && !cancelado ? "**" + r.aviso + "**" : "", r.minutos + " min"].filter(Boolean).join(" · ");
  const btn = cancelado
    ? boton("Enterado", "POST", "rest-comanda/kds/" + r.id + "/descartar", "restaurante-kds-descartar")
    : boton(AVANZAR[r.estado_linea] ?? "Avanzar", "POST", "rest-comanda/linea/" + r.id + "/avanzar", "restaurante-kds-avanzar", { variant: r.estado_linea === "pendiente" ? "primary" : "secondary" });
  return fila(
    [
      ...(foto ? [miniatura(foto, r.producto)] : []),
      md("**" + r.cantidad + " × " + r.producto + "** · " + detalle),
      insignia(cancelado ? "Cancelado" : (ESTADO[r.estado_linea] ?? r.estado_linea), cancelado ? "danger" : (TONE[r.estado_linea] ?? "neutral")),
      btn,
    ],
    "restaurante-kds-linea",
  );
}

function kds_ticket(rows: KdsRow[], fotos: Map<string, string>): NoxUiNode {
  const first = rows[0]!;
  const max = Math.max(...rows.map((r) => r.minutos));
  const title = `${first.mesa ? `Mesa ${first.mesa}` : "Sin mesa"} · ${first.folio} · ${max} min`;
  return tarjeta(title, `${rows.length} platillo${rows.length > 1 ? "s" : ""}`, rows.map((r) => linea_card(r, fotos.get(r.product_id))), "restaurante-kds-ticket");
}

export async function build_kds_page({ url, data }: Pick<KirletPageBuildArgs, "url" | "data">) {
  const station_id = url?.searchParams.get("station_id") ?? "";
  const vista = url?.searchParams.get("vista") === "lista" ? "lista" : "cocina";
  const settings = await effective_settings(data, "");
  const all = await kds_rows(data);
  const counts = new Map<string, number>();
  for (const r of all) if (r.station_id && (r.estado_linea !== "listo" || r.aviso)) counts.set(r.station_id, (counts.get(r.station_id) ?? 0) + 1);
  const children: NoxUiNode[] = [vistas(vista, station_id), await estaciones(data, "cocina", station_id, "restaurante-kds-estacion", vista === "lista" ? { vista } : {}, counts)];
  if (settings.cocina_usa_sistema === "papel") children.push(alerta("La cocina trabaja solo con papel (Ajustes): la pantalla queda vacía.", "warning"));
  if (vista === "lista") {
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
          { key: "estado_linea", label: "Estado", mobile: true, cells: [{ kind: "badge" }] },
          { key: "aviso", label: "Aviso", mobile: true },
          { key: "minutos", label: "Min.", mobile: true },
        ],
      }),
    );
    return pagina("restaurante.kds", "Cocina y barra", "Todas las líneas en cocina, con búsqueda y páginas", children);
  }
  const rows = station_id ? all.filter((r) => String(r.station_id ?? "") === station_id) : all;
  const by = new Map<string, KdsRow[]>();
  for (const r of rows.filter((x) => x.estado_linea !== "listo" || x.aviso)) by.set(r.check_id, [...(by.get(r.check_id) ?? []), r]);
  if (!by.size) children.push(vacio("Nada por preparar", "Cuando se confirme una cuenta, sus platillos salen aquí."));
  const fotos = await fotos_platillos();
  const grupos = [...by.values()].sort((a, b) => Math.max(...b.map((r) => r.minutos)) - Math.max(...a.map((r) => r.minutos)));
  children.push(columna(grupos.map((g) => kds_ticket(g, fotos)), "restaurante-kds-tickets"));
  return pagina("restaurante.kds", "Cocina y barra", "Toca el botón de cada platillo: Empezar → Listo; lo listo pasa al expeditor", children);
}

export async function build_expeditor_page({ url, data }: Pick<KirletPageBuildArgs, "url" | "data">) {
  if (url?.searchParams.get("vista") === "tiempos") {
    return pagina("restaurante.expeditor", "Tiempos por estación", "Minutos promedio a listo y a entregado", [
      vistas("tiempos", ""),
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
    ]);
  }
  const rows = await expeditor_rows(data);
  const listos = rows.reduce((s, r) => s + r.listos, 0);
  const children: NoxUiNode[] = [
    vistas("expeditor", ""),
    stats(
      [
        { label: "Cuentas en cocina", value: String(rows.length) },
        { label: "Platillos listos", value: String(listos) },
        { label: "Listas para servir", value: String(rows.filter((r) => r.listo_para_servir).length) },
        { label: "Con tiempos en espera", value: String(rows.filter((r) => r.siguiente_curso).length) },
      ],
      "restaurante-expeditor-resumen",
    ),
  ];
  const actionable = rows.filter((r) => r.listos || r.siguiente_curso);
  if (!actionable.length) children.push(vacio("Nada que entregar", "No hay platillos listos ni tiempos en espera."));
  const cards: NoxUiNode[] = [];
  for (const r of actionable) {
    const btns: NoxUiNode[] = [];
    if (r.listos) btns.push(boton(`Entregar ${r.listos} listo${r.listos > 1 ? "s" : ""}`, "POST", `rest-comanda/${r.check_id}/entregar-listos`, "restaurante-expeditor-entregar", { variant: "primary" }));
    if (r.siguiente_curso) btns.push(boton(`Marchar ${curso_txt(r.siguiente_curso).toLowerCase()}`, "POST", `rest-comanda/${r.check_id}/marchar`, "restaurante-expeditor-marchar", { body: { curso: r.siguiente_curso } }));
    cards.push(
      tarjeta(
        `${r.mesa ? `Mesa ${r.mesa} · ` : ""}${r.folio}`,
        r.estado,
        [fila([insignia(r.listo_para_servir ? "Lista para servir" : r.estado, r.listo_para_servir ? "success" : "info"), md(`${r.estaciones || "—"}${r.cursos_en_espera ? ` · En espera: ${r.cursos_en_espera}` : ""} · ${r.minutos} min`)]), fila(btns)],
        "restaurante-expeditor-cuenta",
      ),
    );
  }
  if (cards.length) children.push(fila(cards, "restaurante-expeditor-cuentas"));
  children.push(
    nox_view_list({
      anchor: "restaurante-expeditor-lista",
      source: `api://rest-comanda/expeditor`,
      page_size: 10,
      search: "Buscar cuenta, mesa o mesero",
      title_key: "folio",
      empty: "No hay cuentas en cocina",
      columns: [
        { key: "folio", label: "Cuenta", mobile: true },
        { key: "mesa", label: "Mesa", mobile: true },
        { key: "estado", label: "Estado", mobile: true, cells: [{ kind: "badge" }] },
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
  return pagina("restaurante.expeditor", "Expeditor", "Qué cuenta está lista para servir, qué falta por estación y qué tiempos esperan", children);
}

export async function build_todo_el_dia_page({ url, data }: Pick<KirletPageBuildArgs, "url" | "data">) {
  const station_id = url?.searchParams.get("station_id") ?? "";
  return pagina("restaurante.todo-el-dia", "Todo el día", "Cuánto hay que preparar de cada platillo, sumando todas las cuentas", [
    vistas("todo-el-dia", station_id),
    await estaciones(data, "todo-el-dia", station_id, "restaurante-todo-el-dia-estacion"),
    nox_view_list({
      anchor: "restaurante-todo-el-dia-lista",
      source: `api://rest-comanda/kds/todo-el-dia${station_id ? `?station_id=${encodeURIComponent(station_id)}` : ""}`,
      page_size: 25,
      search: "Buscar platillo",
      title_key: "producto",
      empty: "Nada por preparar",
      columns: [
        { key: "imagen", label: "Foto", mobile: true, cells: [{ kind: "image" }] },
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
