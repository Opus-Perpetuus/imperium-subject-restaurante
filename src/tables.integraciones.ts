import type { KirletColumnDecl, KirletTableDecl } from "@opus-perpetuus/imperium-core-kit";

/** Tablas de la fase 2 (mermas, inventario, importación) y fase 3 (bot de WhatsApp, agregadores) de #497. */

const T = (name: string, notNull = false): KirletColumnDecl => ({ name, type: "text", ...(notNull ? { notNull: true } : {}) });
const N = (name: string): KirletColumnDecl => ({ name, type: "real" });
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

// ── Fase 2: mermas ─────────────────────────────────────────────────────────────
export const rest_waste_tables: KirletTableDecl[] = [
  table(
    "rest_waste",
    [
      T("branch_id"),
      T("folio", true),
      T("product_id", true),
      T("product_name"),
      B("es_platillo", false),
      N("cantidad"),
      T("unidad"),
      T("motivo", true),
      T("notas"),
      I("costo_cents", 0),
      J("insumos"),
      { ...T("estado", true), default: "pendiente" },
      T("aplicado_en"),
      T("error"),
      T("hecho_en"),
      T("usuario"),
      T("autorizo"),
      ...AUTHOR,
    ],
    [
      { name: "uq_rest_waste_folio", columns: ["folio"], unique: true },
      { name: "idx_rest_waste_estado", columns: ["estado"] },
    ],
  ),
];

// ── Fase 2: inventario teórico vs físico ───────────────────────────────────────
export const rest_stock_tables: KirletTableDecl[] = [
  table("rest_stock_entry", [T("branch_id"), T("tipo", true), T("insumo_product_id", true), T("insumo_name"), N("cantidad"), T("unidad"), I("costo_unitario_cents", 0), T("referencia"), T("hecho_en"), T("usuario"), ...AUTHOR], [
    { name: "idx_rest_stock_entry_insumo", columns: ["insumo_product_id"] },
  ]),
  table(
    "rest_stock_count",
    [T("branch_id"), T("folio", true), { ...T("estado", true), default: "abierto" }, B("ciego", true), T("abierto_en"), T("abierto_por"), T("cerrado_en"), T("cerrado_por"), T("desde"), T("notas"), J("resumen"), ...AUTHOR],
    [
      { name: "uq_rest_stock_count_folio", columns: ["folio"], unique: true },
      { name: "idx_rest_stock_count_estado", columns: ["estado"] },
    ],
  ),
  table(
    "rest_stock_count_line",
    [T("count_id", true), T("insumo_product_id", true), T("insumo_name"), T("unidad"), N("base"), N("entradas"), N("consumo"), N("mermas"), N("teorico"), N("fisico"), N("diferencia"), I("costo_unitario_cents", 0), I("valor_diferencia_cents", 0), T("notas"), ...AUTHOR],
    [{ name: "uq_rest_stock_count_line", columns: ["count_id", "insumo_product_id"], unique: true }],
  ),
];

// ── Fase 2: importación de menú/productos ──────────────────────────────────────
export const rest_import_tables: KirletTableDecl[] = [
  table("rest_import_batch", [T("branch_id"), T("folio", true), T("origen", true), T("formato"), T("archivo"), { ...T("estado", true), default: "previsualizado" }, J("mapeo"), J("resumen"), T("aplicado_en"), ...AUTHOR], [
    { name: "uq_rest_import_batch_folio", columns: ["folio"], unique: true },
  ]),
  table(
    "rest_import_item",
    [T("batch_id", true), I("fila"), T("codigo"), T("nombre"), T("descripcion"), T("categoria"), I("precio_cents"), I("costo_cents"), T("unidad"), T("estacion"), B("activo", true), { ...T("estado", true), default: "nuevo" }, T("error"), T("product_id"), T("aplicado_en")],
    [{ name: "idx_rest_import_item_batch", columns: ["batch_id"] }],
  ),
];

// ── Fase 3: bot de WhatsApp ────────────────────────────────────────────────────
export const rest_wa_tables: KirletTableDecl[] = [
  table(
    "rest_wa_session",
    [T("branch_id"), T("telefono", true), { ...T("paso", true), default: "inicio" }, J("carrito"), T("tipo"), J("cliente"), J("direccion"), T("ultimo_folio"), T("ultimo_mensaje_id"), T("ultimo_mensaje_en")],
    [{ name: "uq_rest_wa_session", columns: ["branch_id", "telefono"], unique: true }],
  ),
  table("rest_wa_message", [T("branch_id"), T("telefono", true), T("direccion", true), T("texto"), T("provider_id"), T("proveedor")], [
    { name: "idx_rest_wa_message_tel", columns: ["telefono"] },
    { name: "uq_rest_wa_message_in", columns: ["proveedor", "provider_id", "direccion"], unique: true },
  ]),
];

// ── Fase 3: agregadores (Rappi, Uber Eats, DiDi Food) ──────────────────────────
export const rest_aggregator_tables: KirletTableDecl[] = [
  table("rest_aggregator_account", [T("branch_id"), T("proveedor", true), T("nombre", true), T("store_id"), B("is_active", false), B("sincronizar_estado", true), J("opciones"), ...AUTHOR], [
    { name: "uq_rest_aggregator_account", columns: ["branch_id", "proveedor", "nombre"], unique: true },
  ]),
  table("rest_aggregator_item_map", [T("account_id", true), T("external_id", true), T("product_id", true), T("external_name"), ...AUTHOR], [
    { name: "uq_rest_aggregator_item_map", columns: ["account_id", "external_id"], unique: true },
  ]),
  table(
    "rest_aggregator_order",
    [T("account_id", true), T("proveedor", true), T("external_id", true), T("public_order_id"), T("folio"), I("total_externo_cents"), { ...T("estado", true), default: "recibido" }, J("payload"), T("error"), I("intentos_estado", 0), T("estado_enviado")],
    [{ name: "uq_rest_aggregator_order", columns: ["proveedor", "external_id"], unique: true }],
  ),
];

export const rest_fase23_tables: KirletTableDecl[] = [
  ...rest_waste_tables,
  ...rest_stock_tables,
  ...rest_import_tables,
  ...rest_wa_tables,
  ...rest_aggregator_tables,
];
