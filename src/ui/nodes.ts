import type { NoxUiNode } from "@opus-perpetuus/imperium-core-kit";
import type { MenuCategory } from "../domain/comanda.ts";

// Nodos comunes de la UI v2 de Restaurante (#512). Solo componentes que ya existen en el kit:
// nox.tabs, nox.catalog-grid, nox.search, nox.stats, nox.card, nox.badge, nox.empty…

export const money = (c: number) => `$${(c / 100).toFixed(2)}`;

/** Ruta interna del lanzador (`/internal/<path>?…`). */
export function ruta(path: string, q: Record<string, string | number | null | undefined> = {}): string {
  const s = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => [k, String(v)])).toString();
  return `/internal/${path}${s ? `?${s}` : ""}`;
}

export type TabItem = { id: string; label: string; href: string; active?: boolean; count?: number };

/** Pestañas (enlaces): cada una es una URL; la activa se marca. Mismo patrón que Tienda. */
export function tabs(label: string, items: TabItem[], anchor?: string): NoxUiNode {
  return {
    component: "nox.tabs",
    props: {
      label,
      ...(anchor ? { anchor } : {}),
      items: items.map((i) => ({ id: i.id, label: i.label, href: i.href, active: !!i.active, ...(i.count ? { count: i.count } : {}) })),
    },
  } as NoxUiNode;
}

export function stats(items: Array<{ label: string; value: string }>, anchor?: string): NoxUiNode {
  return { component: "nox.stats", props: { items, ...(anchor ? { anchor } : {}) } } as NoxUiNode;
}

export function vacio(title: string, description: string): NoxUiNode {
  return { component: "nox.empty", props: { title, description }, text: title } as NoxUiNode;
}

export type PlatilloAccion = { path: string; body: Record<string, unknown> };
export type Platillo = MenuCategory["platillos"][number];

/**
 * Tarjetas de platillos con foto, precio y botón (nox.catalog-grid). Sin `agregar` son solo de lectura
 * (menú para mirar). Sin foto, la tarjeta muestra la categoría como insignia. La reutilizan la toma de
 * pedido, la cuenta y el menú QR (Teclada).
 */
export function menu_cards(platillos: Platillo[], opts: { anchor?: string; agregar?: (p: Platillo) => PlatilloAccion | null; categoria?: (p: Platillo) => string; action_label?: string } = {}): NoxUiNode {
  if (!platillos.length) return vacio("Sin platillos", "No hay platillos con ese filtro.");
  return {
    component: "nox.catalog-grid",
    props: {
      anchor: opts.anchor ?? "restaurante-menu-tarjetas",
      items: platillos.map((p) => {
        const a = opts.agregar?.(p) ?? null;
        return {
          id: p.id,
          title: p.name,
          subtitle: p.description ?? "",
          price_label: money(p.price_cents),
          image_url: p.image ?? "",
          ...(!p.image && opts.categoria ? { badge: opts.categoria(p) } : {}),
          ...(a
            ? { action_label: opts.action_label ?? "Agregar", action_anchor: "restaurante-cuenta-platillo", method: "POST", action: `api://${a.path}`, body: a.body }
            : {}),
        };
      }),
    },
  } as NoxUiNode;
}

/** Pestañas de categoría del menú, con conteo de platillos. */
export function menu_tabs(menu: MenuCategory[], activa: string, href_de: (categoria: string) => string): NoxUiNode {
  return tabs("Categorías", menu.map((c) => ({ id: c.nombre, label: c.nombre, href: href_de(c.nombre), active: c.nombre === activa, count: c.platillos.length })), "restaurante-menu-categorias");
}

/** Busca por nombre o descripción en todas las categorías. */
export function buscar_platillos(menu: MenuCategory[], q: string): Platillo[] {
  const t = q.trim().toLowerCase();
  if (!t) return [];
  return menu.flatMap((c) => c.platillos).filter((p) => `${p.name} ${p.description ?? ""} ${p.category}`.toLowerCase().includes(t));
}

export function buscador(href: string, value: string): NoxUiNode {
  return { component: "nox.search", props: { href, name: "q", value, label: "Buscar platillo", button_label: "Buscar", anchor: "restaurante-menu-buscar" } } as NoxUiNode;
}

// ── Bloques básicos (los mismos que usa captura.defs.ts) ────────────────────────

export const SUBJECT_OWNER = "subject-restaurante";
export const md = (content: string): NoxUiNode => ({ component: "nox.markdown-view", props: { content } }) as NoxUiNode;
export const alerta = (text: string, tone = "info"): NoxUiNode => ({ component: "nox.alert", props: { tone, text }, text }) as NoxUiNode;
export const fila = (children: NoxUiNode[], anchor?: string): NoxUiNode => ({ component: "nox.stack", props: { direction: "row", wrap: true, gap: "sm", ...(anchor ? { anchor } : {}) }, children }) as NoxUiNode;
export const columna = (children: NoxUiNode[], anchor?: string): NoxUiNode => ({ component: "nox.stack", props: { direction: "column", gap: "sm", ...(anchor ? { anchor } : {}) }, children }) as NoxUiNode;
export const enlace = (text: string, to: string, anchor: string): NoxUiNode => ({ component: "nox.link", props: { href: to, text, anchor }, text }) as NoxUiNode;
export const insignia = (text: string, tone: string): NoxUiNode => ({ component: "nox.badge", props: { text, tone }, text }) as NoxUiNode;
export const tarjeta = (title: string, description: string, children: NoxUiNode[], anchor: string): NoxUiNode =>
  ({ component: "nox.card", props: { title, description, anchor }, text: title, children }) as NoxUiNode;
export const boton = (text: string, method: string, path: string, anchor: string, extra: { body?: Record<string, unknown>; confirm?: string; then?: string; variant?: string } = {}): NoxUiNode =>
  ({ component: "nox.button", props: { text, method, action: `api://${path}`, anchor, ...extra }, text }) as NoxUiNode;
export const campo = (component: string, name: string, label: string, props: Record<string, unknown> = {}): NoxUiNode => ({ component: `nox.${component}`, props: { name, label, anchor: `field-${name}`, ...props } }) as NoxUiNode;
export const formulario = (path: string, anchor: string, fields: NoxUiNode[], submit: string, extra: { method?: string; confirm?: string; then?: string } = {}): NoxUiNode =>
  ({
    component: "nox.form",
    props: { method: extra.method ?? "POST", action: `api://${path}`, anchor, ...(extra.confirm ? { confirm: extra.confirm } : {}), ...(extra.then ? { then: extra.then } : {}) },
    children: [...fields, { component: "nox.button", props: { text: submit, anchor: `${anchor}-enviar` }, text: submit } as NoxUiNode],
  }) as NoxUiNode;
export const pagina = (id: string, title: string, subtitle: string, children: NoxUiNode[]) => ({ id, owner: SUBJECT_OWNER, title, page: { component: "nox.page", props: { title, subtitle }, children } });
