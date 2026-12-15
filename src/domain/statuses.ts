import type { DomainRow } from "@opus-perpetuus/imperium-core-kit";
import type { EstadoServicio } from "./constants.ts";

export type StatusDef = {
  tipo: "cuenta" | "servicio" | "linea";
  clave: string;
  nombre: string;
  color: string;
  icono: string;
  orden: number;
  activo: boolean;
};

/** Estados por defecto (plan §5); el negocio puede renombrarlos, recolorearlos u ocultarlos. */
export const DEFAULT_STATUS_DEFS: StatusDef[] = [
  { tipo: "cuenta", clave: "libre", nombre: "Libre", color: "#2e9e5b", icono: "circle-check", orden: 0, activo: true },
  { tipo: "cuenta", clave: "ocupada", nombre: "Ocupada", color: "#d9822b", icono: "utensils", orden: 1, activo: true },
  { tipo: "cuenta", clave: "por_cobrar", nombre: "Por cobrar", color: "#c0392b", icono: "receipt", orden: 2, activo: true },
  { tipo: "cuenta", clave: "pagada", nombre: "Pagada", color: "#5b6b7b", icono: "check-double", orden: 3, activo: true },
  { tipo: "cuenta", clave: "cancelada", nombre: "Cancelada", color: "#7f8c8d", icono: "ban", orden: 4, activo: true },
  { tipo: "cuenta", clave: "unida", nombre: "Unida", color: "#8e6bbf", icono: "link", orden: 5, activo: true },
  { tipo: "servicio", clave: "sin_atender", nombre: "Sin atender", color: "#7f8c8d", icono: "hourglass-start", orden: 0, activo: true },
  { tipo: "servicio", clave: "pedido_tomado", nombre: "Pedido tomado", color: "#2980b9", icono: "clipboard-list", orden: 1, activo: true },
  { tipo: "servicio", clave: "en_preparacion", nombre: "En preparación", color: "#e67e22", icono: "fire-burner", orden: 2, activo: true },
  { tipo: "servicio", clave: "con_cambios", nombre: "Con cambios", color: "#e74c3c", icono: "pen-to-square", orden: 3, activo: true },
  { tipo: "servicio", clave: "listo", nombre: "Listo / salió", color: "#27ae60", icono: "bell-concierge", orden: 4, activo: true },
  { tipo: "servicio", clave: "servido", nombre: "Servido", color: "#16a085", icono: "plate-wheat", orden: 5, activo: true },
  { tipo: "linea", clave: "borrador", nombre: "Borrador", color: "#95a5a6", icono: "pencil", orden: 0, activo: true },
  { tipo: "linea", clave: "pendiente", nombre: "Pendiente", color: "#2980b9", icono: "clock", orden: 1, activo: true },
  { tipo: "linea", clave: "en_preparacion", nombre: "En preparación", color: "#e67e22", icono: "fire-burner", orden: 2, activo: true },
  { tipo: "linea", clave: "listo", nombre: "Listo", color: "#27ae60", icono: "bell-concierge", orden: 3, activo: true },
  { tipo: "linea", clave: "entregado", nombre: "Entregado", color: "#16a085", icono: "plate-wheat", orden: 4, activo: true },
  { tipo: "linea", clave: "cancelado", nombre: "Cancelado", color: "#7f8c8d", icono: "ban", orden: 5, activo: true },
];

/** Qué tan "fuerte" es el tono de una insignia según la clave de cuenta. */
export function tone_of_color(color: string): "info" | "success" | "warning" | "danger" | "neutral" {
  const c = color.toLowerCase();
  if (/^#(2e9e5b|27ae60|16a085)$/.test(c)) return "success";
  if (/^#(d9822b|e67e22)$/.test(c)) return "warning";
  if (/^#(c0392b|e74c3c)$/.test(c)) return "danger";
  if (/^#(2980b9)$/.test(c)) return "info";
  return "neutral";
}

/** Línea mínima que necesita la derivación del estado de servicio. */
export type LineForService = {
  estado_linea: string;
  cambio_pendiente?: boolean | null;
};

/**
 * Estado de servicio derivado de las líneas (plan §5):
 * sin líneas confirmadas = sin atender; todas entregadas = servido; todas listas/entregadas = listo;
 * edición sin atender = con cambios; alguna en preparación = en preparación; si no, pedido tomado.
 */
export function derive_service_state(lines: LineForService[]): EstadoServicio {
  const live = lines.filter((l) => l.estado_linea !== "borrador" && l.estado_linea !== "cancelado");
  if (live.length === 0) return "sin_atender";
  if (live.every((l) => l.estado_linea === "entregado")) return "servido";
  if (live.every((l) => l.estado_linea === "listo" || l.estado_linea === "entregado")) return "listo";
  if (live.some((l) => l.cambio_pendiente === true)) return "con_cambios";
  if (live.some((l) => l.estado_linea === "en_preparacion")) return "en_preparacion";
  return "pedido_tomado";
}

export type StatusView = { clave: string; nombre: string; color: string; icono: string; tone: string };

/** Mapa tipo/clave → vista, con las personalizaciones del negocio encima de las de fábrica. */
export function status_view_map(custom: DomainRow[] = []): Map<string, StatusView> {
  const out = new Map<string, StatusView>();
  for (const d of DEFAULT_STATUS_DEFS) {
    out.set(`${d.tipo}:${d.clave}`, { clave: d.clave, nombre: d.nombre, color: d.color, icono: d.icono, tone: tone_of_color(d.color) });
  }
  for (const row of custom) {
    const key = `${row.tipo}:${row.clave}`;
    const base = out.get(key);
    if (!base) continue;
    out.set(key, {
      clave: base.clave,
      nombre: String(row.nombre ?? base.nombre),
      color: String(row.color ?? base.color),
      icono: String(row.icono ?? base.icono),
      tone: tone_of_color(String(row.color ?? base.color)),
    });
  }
  return out;
}

export function status_of(map: Map<string, StatusView>, tipo: string, clave: string): StatusView {
  return (
    map.get(`${tipo}:${clave}`) ?? { clave, nombre: clave, color: "#7f8c8d", icono: "circle", tone: "neutral" }
  );
}
