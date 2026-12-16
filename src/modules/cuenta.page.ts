import { nox_view_list, type DomainRow, type KirletDataClient, type KirletPageBuildArgs, type NoxUiNode } from "@opus-perpetuus/imperium-core-kit";
import { modifiers_for } from "../domain/captura.ts";
import { clamp_curso, curso_marchado } from "../domain/checks.ts";
import { print_status, touch_menu } from "../domain/comanda.ts";
import { cursos_en_espera } from "../domain/kds.ts";
import { alerta, boton, buscador, buscar_platillos, campo, columna, enlace, fila, formulario, insignia, md, menu_cards, menu_tabs, money, pagina, ruta, stats, tabs, tarjeta, vacio, type TabItem } from "../ui/nodes.ts";

// ── Cuenta / toma de pedido (UX v2, #512) ──────────────────────────────────────
// Una pantalla corta con pestañas (Menú · Borrador · Comanda · Más · Cobrar). El menú son tarjetas con
// foto (nox.catalog-grid) y el botón «Agregar» manda el platillo al borrador de la cuenta.

const ESTADO: Record<string, string> = { ocupada: "Ocupada", por_cobrar: "Por cobrar", pagada: "Pagada", cancelada: "Cancelada", unida: "Unida", borrador: "Borrador", pendiente: "Pendiente", en_preparacion: "En preparación", listo: "Listo", entregado: "Entregado", cancelado: "Cancelado" };
const TONE: Record<string, string> = { borrador: "neutral", pendiente: "warning", en_preparacion: "info", listo: "success", entregado: "neutral", cancelado: "danger" };
const AVANZAR: Record<string, string> = { pendiente: "Empezar", en_preparacion: "Listo", listo: "Entregar" };
const curso_txt = (n: number) => (n ? `Tiempo ${n}` : "Sin tiempo");
const CURSO_OPTS = [0, 1, 2, 3, 4].map((n) => ({ value: String(n), label: curso_txt(n) }));

export type Linea = DomainRow & { modificadores: DomainRow[] };

export async function captura_state(data: KirletDataClient, id: string) {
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

function line_text(l: Linea, check: DomainRow): string {
  const mods = l.modificadores.map((m) => String(m.nombre)).join(", ");
  const curso = Number(l.curso ?? 0);
  const bits = [`${Number(l.cantidad)} × ${String(l.product_name ?? l.product_id)}`, money(Number(l.precio_cents) * Number(l.cantidad))];
  if (curso) bits.push(l.estado_linea !== "borrador" && !curso_marchado(check, curso) ? `${curso_txt(curso)} (en espera)` : curso_txt(curso));
  if (mods) bits.push(`+ ${mods}`);
  if (l.notas) bits.push(`«${String(l.notas)}»`);
  if (l.cambio_pendiente) bits.push(l.estado_linea === "cancelado" ? "CANCELADO sin imprimir" : "CAMBIO sin imprimir");
  return bits.join(" · ");
}

let category_cache: { at: number; map: Map<string, string> } | null = null;
async function category_of(product_id: string): Promise<string> {
  if (!category_cache || Date.now() - category_cache.at > 30_000) {
    category_cache = { at: Date.now(), map: new Map((await touch_menu("")).flatMap((c) => c.platillos.map((p) => [p.id, p.category] as [string, string]))) };
  }
  return category_cache.map.get(product_id) ?? "";
}

async function edit_form(data: KirletDataClient, l: Linea): Promise<NoxUiNode> {
  const opts = await modifiers_for(data, { id: String(l.product_id), category: await category_of(String(l.product_id)) });
  const fields = [
    campo("input-number", "cantidad", "Cantidad", { value: Number(l.cantidad), min: 1, max: 999 }),
    campo("input-textarea", "notas", "Notas para cocina", { value: String(l.notas ?? "") }),
  ];
  if (opts.length) {
    fields.push(
      campo("input-checkbox-group", "modifier_ids", "Modificadores", {
        value: l.modificadores.map((m) => String(m.modifier_id ?? "")).filter(Boolean),
        options: opts.map((m) => ({ value: m.id, label: `${m.grupo}: ${m.nombre}${m.precio_cents ? ` (+${money(m.precio_cents)})` : ""}` })),
      }),
    );
  }
  if (l.estado_linea === "borrador") fields.push(campo("input-menu", "curso", "Tiempo", { value: String(Number(l.curso ?? 0)), options: CURSO_OPTS }));
  return formulario(`rest-comanda/linea/${l.id}/editar`, "restaurante-cuenta-linea-editar", fields, "Guardar cambios");
}

// ── Índice: abrir cuenta + cuentas abiertas ────────────────────────────────────

export type Destino = { page_id: string; path: string; title: string };
const CUENTA: Destino = { page_id: "restaurante.cuenta", path: "cuenta", title: "Cuentas abiertas" };
export const TOMAR: Destino = { page_id: "restaurante.menu-tactil", path: "tomar-pedido", title: "Tomar pedido" };

export async function cuentas_index(data: KirletDataClient, url: URL | null, dest: Destino = CUENTA) {
  const tables = (await data.findMany("rest_table", { limit: 5000 })).filter((t) => t.is_active !== false);
  const abiertas = await data.findMany("rest_check", { where: { estado_cuenta: { in: ["ocupada", "por_cobrar"] } }, limit: 5000 });
  const busy = new Set(abiertas.map((c) => String(c.table_id ?? "")));
  const free = tables.filter((t) => !busy.has(String(t.id))).sort((a, b) => String(a.name).localeCompare(String(b.name), "es", { numeric: true }));
  const tab = url?.searchParams.get("tab") === "abrir" ? "abrir" : url?.searchParams.get("tab") === "menu" && dest === TOMAR ? "menu" : "cuentas";
  const items: TabItem[] = [
    { id: "cuentas", label: "Cuentas abiertas", href: ruta(dest.path), active: tab === "cuentas", count: abiertas.length },
    { id: "abrir", label: "Abrir cuenta", href: ruta(dest.path, { tab: "abrir" }), active: tab === "abrir" },
    ...(dest === TOMAR ? [{ id: "menu", label: "Ver menú", href: ruta(dest.path, { tab: "menu", cat: null }), active: tab === "menu" }] : []),
  ];
  const children: NoxUiNode[] = [
    stats([
      { label: "Cuentas abiertas", value: String(abiertas.filter((c) => c.estado_cuenta === "ocupada").length) },
      { label: "Por cobrar", value: String(abiertas.filter((c) => c.estado_cuenta === "por_cobrar").length) },
      { label: "Mesas libres", value: String(free.length) },
    ], "restaurante-cuentas-resumen"),
    tabs("Cuentas", items, "restaurante-cuentas-pestanas"),
  ];
  if (tab === "abrir") {
    children.push(
      formulario(
        "rest-check/open",
        "restaurante-cuenta-abrir",
        [
          campo("input-menu", "tipo", "Tipo", { value: "mesa", options: [{ value: "mesa", label: "Mesa" }, { value: "mostrador", label: "Mostrador" }, { value: "para_llevar", label: "Para llevar" }, { value: "delivery", label: "A domicilio" }] }),
          campo("input-menu", "table_id", "Mesa libre", { options: free.map((t) => ({ value: String(t.id), label: String(t.name) })) }),
          campo("input-number", "comensales", "Comensales", { value: 1, min: 1, max: 200 }),
        ],
        "Abrir cuenta",
        { then: `${dest.page_id}?id={id}` },
      ),
    );
  } else if (tab === "menu") {
    const menu = await touch_menu("");
    const cat = url?.searchParams.get("cat") || menu[0]?.nombre || "";
    const q = url?.searchParams.get("q") ?? "";
    const base = ruta(dest.path, { tab: "menu", cat: cat || null });
    children.push(buscador(base, q));
    if (q) children.push(menu_cards(buscar_platillos(menu, q), { categoria: (p) => p.category }));
    else if (menu.length) {
      children.push(menu_tabs(menu, cat, (c) => ruta(dest.path, { tab: "menu", cat: c })));
      const c = menu.find((x) => x.nombre === cat) ?? menu[0]!;
      children.push(menu_cards(c.platillos, { categoria: () => c.nombre }));
    } else children.push(vacio("Menú vacío", "Agrega productos en Almacén para verlos aquí."));
    children.push(alerta("Para agregar platillos abre o elige una cuenta.", "info"));
  } else {
    children.push(
      nox_view_list({
        anchor: "restaurante-cuentas-lista",
        source: `api://rest-comanda/cuentas`,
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
    );
  }
  return pagina(dest.page_id, dest.title, dest === TOMAR ? "Elige o abre una cuenta y toma el pedido desde el menú con fotos" : "Abre una cuenta o entra a una para tomar el pedido", children);
}

// ── Una cuenta ─────────────────────────────────────────────────────────────────

type Tab = "menu" | "borrador" | "comanda" | "mas" | "cobrar";

async function cobrar_nodes(data: KirletDataClient, check: DomainRow): Promise<NoxUiNode[] | null> {
  try {
    const mod_path = "./cobrar-tab.page.ts";
    const mod = (await import(mod_path)) as { build_cobrar_tab?: (data: KirletDataClient, check: DomainRow) => Promise<NoxUiNode[]> };
    return mod.build_cobrar_tab ? await mod.build_cobrar_tab(data, check) : null;
  } catch {
    return null;
  }
}

export async function build_cuenta_page({ url, data }: Pick<KirletPageBuildArgs, "url" | "data">, dest: Destino = CUENTA) {
  const sp = url?.searchParams;
  const id = sp?.get("id") ?? "";
  if (!id) return cuentas_index(data, url, dest);
  const st = await captura_state(data, id);
  if (!st) return pagina(dest.page_id, "Cuenta", "", [alerta("La cuenta no existe.", "danger"), enlace("Ver cuentas abiertas", ruta(dest.path), "restaurante-cuenta-volver")]);
  const { check, borrador, comanda } = st;
  const open = check.estado_cuenta === "ocupada" || check.estado_cuenta === "por_cobrar";
  const table = check.table_id ? await data.findOne("rest_table", { id: String(check.table_id) }) : null;
  const curso = clamp_curso(sp?.get("curso") ?? 0);
  const cat = sp?.get("cat") ?? "";
  const q = sp?.get("q") ?? "";
  const edit = sp?.get("edit") ?? "";
  const cobrar = open ? await cobrar_nodes(data, check) : null;
  const wanted = (sp?.get("tab") ?? (dest === TOMAR ? "menu" : "")) as Tab | "";
  const valid: Tab[] = [...(open ? (["menu", "borrador"] as Tab[]) : []), "comanda", "mas", ...(cobrar ? (["cobrar"] as Tab[]) : [])];
  const tab: Tab = wanted && valid.includes(wanted) ? wanted : open ? (borrador.length && !comanda.length ? "borrador" : "menu") : "comanda";
  const vivas = comanda.filter((l) => l.estado_linea !== "cancelado");
  const title = `Cuenta ${check.folio}${table ? ` · Mesa ${table.name}` : ""}`;
  const to = (t: Tab, extra: Record<string, string | number | null> = {}) => ruta(dest.path, { id, tab: t, curso: curso || null, ...extra });
  const items: TabItem[] = [
    ...(open ? [{ id: "menu", label: "Menú", href: to("menu"), active: tab === "menu" }, { id: "borrador", label: "Borrador", href: to("borrador"), active: tab === "borrador", count: borrador.length }] : []),
    { id: "comanda", label: "Comanda", href: to("comanda"), active: tab === "comanda", count: vivas.length },
    { id: "mas", label: "Imprimir y bitácora", href: to("mas"), active: tab === "mas" },
    ...(cobrar ? [{ id: "cobrar", label: "Cobrar", href: to("cobrar"), active: tab === "cobrar" }] : []),
  ];
  const children: NoxUiNode[] = [
    enlace("← Cuentas abiertas", ruta(dest.path), "restaurante-cuenta-volver"),
    stats(
      [
        { label: "Estado", value: ESTADO[String(check.estado_cuenta)] ?? String(check.estado_cuenta).replace(/_/g, " ") },
        { label: "Subtotal", value: money(Number(check.subtotal_cents ?? 0)) },
        { label: "En borrador", value: String(borrador.length) },
        { label: "En comanda", value: String(vivas.length) },
      ],
      "restaurante-cuenta-resumen",
    ),
    tabs("Secciones de la cuenta", items, "restaurante-cuenta-pestanas"),
  ];
  if (!open) children.push(alerta("La cuenta ya está cerrada: solo lectura.", "warning"));

  if (tab === "menu") {
    const menu = await touch_menu(String(check.branch_id ?? ""));
    const agregar = (p: { id: string }) => ({ path: `rest-comanda/${id}/agregar`, body: { product_id: p.id, curso } });
    children.push(tabs("Tiempo", [0, 1, 2, 3].map((n) => ({ id: `t${n}`, label: curso_txt(n), href: ruta(dest.path, { id, tab: "menu", cat: cat || null, curso: n || null }), active: n === curso })), "restaurante-cuenta-tiempos"));
    children.push(buscador(ruta(dest.path, { id, tab: "menu", cat: cat || null, curso: curso || null }), q));
    if (q) children.push(menu_cards(buscar_platillos(menu, q), { agregar, categoria: (p) => p.category }));
    else if (menu.length) {
      const activa = menu.find((c) => c.nombre === cat) ?? menu[0]!;
      children.push(menu_tabs(menu, activa.nombre, (c) => ruta(dest.path, { id, tab: "menu", cat: c, curso: curso || null })));
      children.push(menu_cards(activa.platillos, { agregar, categoria: () => activa.nombre }));
    } else children.push(vacio("Menú vacío", "Agrega productos en Almacén para verlos aquí."));
  } else if (tab === "borrador") {
    if (!borrador.length) children.push(vacio("Borrador vacío", "Elige platillos en la pestaña Menú y aparecerán aquí."));
    else children.push(boton(`Confirmar (${borrador.length})`, "POST", `rest-check/${id}/confirm`, "restaurante-cuenta-confirmar", { variant: "primary" }));
    for (const l of borrador) {
      const kids: NoxUiNode[] = [
        fila([
          boton("+", "POST", `rest-comanda/linea/${l.id}/mas`, "restaurante-cuenta-linea-mas"),
          boton("−", "POST", `rest-comanda/linea/${l.id}/menos`, "restaurante-cuenta-linea-menos"),
          boton("Quitar", "DELETE", `rest-check-line/${l.id}`, "restaurante-cuenta-linea-quitar", { confirm: "¿Quitar este platillo del borrador?" }),
          enlace(edit === l.id ? "Cerrar" : "Editar", to("borrador", { edit: edit === l.id ? null : String(l.id) }), "restaurante-cuenta-linea-editar-abrir"),
        ]),
      ];
      if (edit === l.id) kids.push(await edit_form(data, l));
      children.push(tarjeta(String(l.product_name ?? l.product_id), line_text(l, check), kids, "restaurante-cuenta-borrador-linea"));
    }
    if (borrador.length) children.push(md("_Confirmar manda el pedido a la comanda y a la pantalla de cocina. No imprime: imprime desde «Imprimir y bitácora»._"));
  } else if (tab === "comanda") {
    if (!comanda.length) children.push(vacio("Sin comanda", "Cuando confirmes el borrador, los platillos aparecen aquí."));
    if (open && st.cursos_en_espera.length) {
      children.push(fila(st.cursos_en_espera.map((n) => boton(`Marchar ${curso_txt(n).toLowerCase()}`, "POST", `rest-comanda/${id}/marchar`, "restaurante-cuenta-marchar", { body: { curso: n } })), "restaurante-cuenta-tiempos-espera"));
    }
    for (const l of comanda) {
      const st_l = String(l.estado_linea);
      const kids: NoxUiNode[] = [insignia(ESTADO[st_l] ?? st_l, TONE[st_l] ?? "neutral")];
      if (open && st_l !== "cancelado") {
        kids.push(
          fila([
            boton("+", "POST", `rest-comanda/linea/${l.id}/mas`, "restaurante-cuenta-linea-mas"),
            ...(Number(l.cantidad) > 1 ? [boton("−", "POST", `rest-comanda/linea/${l.id}/menos`, "restaurante-cuenta-linea-menos")] : []),
            ...(AVANZAR[st_l] ? [boton(AVANZAR[st_l]!, "POST", `rest-comanda/linea/${l.id}/avanzar`, "restaurante-cuenta-linea-avanzar")] : []),
            ...(st_l !== "entregado" ? [enlace(edit === l.id ? "Cerrar" : "Editar o cancelar", to("comanda", { edit: edit === l.id ? null : String(l.id) }), "restaurante-cuenta-linea-editar-abrir")] : []),
          ]),
        );
        if (st_l !== "entregado" && edit === l.id) {
          kids.push(await edit_form(data, l));
          kids.push(
            formulario(
              `rest-check-line/${l.id}/cancel`,
              "restaurante-cuenta-linea-cancelar",
              [campo("input-text", "motivo", "Motivo de cancelación", { required: true }), campo("input-text", "autorizo", "Autorizó (si lo pide el ajuste)")],
              "Cancelar platillo",
              { confirm: "¿Cancelar este platillo? Queda en la bitácora." },
            ),
          );
        }
      }
      children.push(tarjeta(String(l.product_name ?? l.product_id), line_text(l, check), kids, "restaurante-cuenta-comanda-linea"));
    }
  } else if (tab === "mas") {
    // Solo estaciones con algo por imprimir o ya impresas (reimprimir); el borrador no cuenta.
    const printable = st.estaciones.filter((e) => e.pendientes > 0 || e.reimpresion);
    if (printable.length) {
      children.push(
        fila(
          printable.map((e) => boton(e.pendientes ? `Imprimir ${e.estacion} (${e.pendientes})` : `Reimprimir ${e.estacion}`, "POST", `rest-comanda/${id}/imprimir`, "restaurante-cuenta-imprimir", { body: { station_id: e.estacion_id } })),
          "restaurante-cuenta-estaciones",
        ),
      );
    } else children.push(md("_Nada por imprimir._"));
    children.push(md("### Bitácora"));
    children.push(
      nox_view_list({
        anchor: "restaurante-cuenta-bitacora",
        source: `api://rest-comanda/${id}/bitacora`,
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
  } else if (tab === "cobrar" && cobrar) {
    children.push(...cobrar);
  }
  return pagina(dest.page_id, title, "Elige platillos con foto, ajusta el borrador y confirma; imprime a mano por estación", children);
}

/** «Tomar pedido»: sin cuenta, elegir o abrir una; con cuenta, la misma captura abierta en el menú. */
export const build_tomar_pedido_page = (args: Pick<KirletPageBuildArgs, "url" | "data">) => build_cuenta_page(args, TOMAR);
