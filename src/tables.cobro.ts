import type { KirletColumnDecl, KirletTableDecl } from "@opus-perpetuus/imperium-core-kit";

/** Tablas del módulo de cobro (#497): listas de precios, caja (corte) y solicitudes de factura. */

const T = (name: string, notNull = false): KirletColumnDecl => ({ name, type: "text", ...(notNull ? { notNull: true } : {}) });
const I = (name: string, def?: number): KirletColumnDecl => ({ name, type: "integer", ...(def !== undefined ? { default: def } : {}) });
const B = (name: string, def?: boolean): KirletColumnDecl => ({ name, type: "boolean", ...(def !== undefined ? { default: def } : {}) });
const J = (name: string): KirletColumnDecl => ({ name, type: "json" });
const ID: KirletColumnDecl = { name: "id", type: "text", primaryKey: true };
const STAMPS: KirletColumnDecl[] = [
  { name: "created_at", type: "text", notNull: true },
  { name: "updated_at", type: "text", notNull: true },
];
const AUTHOR: KirletColumnDecl[] = [T("created_by"), T("updated_by")];

function table(name: string, columns: KirletColumnDecl[], indexes: KirletTableDecl["indexes"] = []): KirletTableDecl {
  return { name, columns: [ID, ...columns, ...STAMPS], indexes };
}

export const rest_price_list_tables: KirletTableDecl[] = [
  table("rest_price_list", [T("branch_id"), T("name", true), B("es_default", false), B("is_active", true), ...AUTHOR], [
    { name: "uq_rest_price_list_name", columns: ["branch_id", "name"], unique: true },
  ]),
  table("rest_price_list_item", [T("list_id", true), T("product_id", true), T("product_name"), I("precio_cents", 0), ...AUTHOR], [
    { name: "uq_rest_price_list_item", columns: ["list_id", "product_id"], unique: true },
  ]),
];

export const rest_cash_tables: KirletTableDecl[] = [
  table(
    "rest_cash_session",
    [
      T("branch_id"),
      T("folio", true),
      { ...T("estado", true), default: "abierta" },
      I("fondo_inicial_cents", 0),
      J("conteo_apertura"),
      T("pos_session_id"),
      T("abierta_en"),
      T("abierta_por"),
      T("cerrada_en"),
      T("cerrada_por"),
      J("conteo_cierre"),
      I("esperado_efectivo_cents", 0),
      I("contado_cents", 0),
      I("diferencia_cents", 0),
      J("resumen"),
      T("notas"),
      ...AUTHOR,
    ],
    [
      { name: "uq_rest_cash_session_folio", columns: ["branch_id", "folio"], unique: true },
      { name: "idx_rest_cash_session_estado", columns: ["estado"] },
    ],
  ),
  table("rest_cash_movement", [T("session_id", true), T("tipo", true), I("monto_cents", 0), T("concepto", true), T("usuario"), T("hecho_en"), ...AUTHOR], [
    { name: "idx_rest_cash_movement_session", columns: ["session_id"] },
  ]),
];
