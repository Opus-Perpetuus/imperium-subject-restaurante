import type { KirletColumnDecl, KirletTableDecl } from "@opus-perpetuus/imperium-core-kit";

/** Modelo de datos de Restaurante (plan §8 y §15). Postgres; el núcleo aplica el DDL. */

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

export const rest_settings_tables: KirletTableDecl[] = [
  table(
    "rest_settings",
    [{ ...T("branch_id", true), default: "" }, T("key", true), J("value"), ...AUTHOR],
    [{ name: "uq_rest_settings_branch_key", columns: ["branch_id", "key"], unique: true }],
  ),
  table(
    "rest_status_def",
    [{ ...T("branch_id", true), default: "" }, T("tipo", true), T("clave", true), T("nombre", true), T("color"), T("icono"), I("orden", 0), B("activo", true), ...AUTHOR],
    [{ name: "uq_rest_status_def", columns: ["branch_id", "tipo", "clave"], unique: true }],
  ),
];

export const rest_area_tables: KirletTableDecl[] = [
  table(
    "rest_area",
    [T("branch_id"), T("name", true), T("description"), T("color"), I("orden", 0), B("is_active", true), ...AUTHOR],
    [{ name: "idx_rest_area_branch", columns: ["branch_id"] }],
  ),
];

export const rest_table_tables: KirletTableDecl[] = [
  table(
    "rest_table",
    [
      T("branch_id"),
      T("area_id"),
      T("name", true),
      I("capacity", 4),
      { ...T("shape"), default: "cuadrada" },
      N("x"),
      N("y"),
      N("w"),
      N("h"),
      B("is_active", true),
      // Reflejo de la cuenta abierta (se recalcula con cada cambio de la cuenta).
      { ...T("estado_cuenta_actual"), default: "libre" },
      T("current_check_id"),
      T("estado_desde"),
      ...AUTHOR,
    ],
    [
      { name: "idx_rest_table_area", columns: ["area_id"] },
      { name: "idx_rest_table_branch", columns: ["branch_id"] },
    ],
  ),
];

export const rest_check_tables: KirletTableDecl[] = [
  table(
    "rest_check",
    [
      T("branch_id"),
      T("folio", true),
      { ...T("tipo", true), default: "mesa" },
      T("table_id"),
      T("contact_id"),
      T("customer_id"),
      J("cliente"),
      I("comensales", 1),
      T("lista_precios"),
      { ...T("estado_cuenta", true), default: "ocupada" },
      { ...T("estado_servicio", true), default: "sin_atender" },
      T("estado_servicio_desde"),
      T("estado_entrega"),
      { ...T("canal"), default: "mostrador" },
      T("public_order_id"),
      T("abierta_en"),
      T("cerrada_en"),
      I("subtotal_cents", 0),
      I("propina_cents", 0),
      I("total_cents", 0),
      T("pos_session_id"),
      B("lock_preview", false),
      // Tiempos (cursos) ya marchados a cocina: [2, 3…]. El 0 y el 1 salen al confirmar.
      J("cursos_marchados"),
      ...AUTHOR,
    ],
    [
      { name: "uq_rest_check_folio", columns: ["branch_id", "folio"], unique: true },
      { name: "idx_rest_check_table", columns: ["table_id"] },
      { name: "idx_rest_check_estado", columns: ["estado_cuenta"] },
    ],
  ),
  table(
    "rest_check_waiter",
    [T("check_id", true), T("employee_id", true), T("employee_name"), { ...T("rol"), default: "mesero" }, T("desde"), T("hasta"), ...AUTHOR],
    [{ name: "idx_rest_check_waiter_check", columns: ["check_id"] }],
  ),
  table(
    "rest_check_table_history",
    [T("check_id", true), T("table_id"), T("table_name"), T("desde"), T("hasta"), T("motivo"), T("usuario"), ...AUTHOR],
    [{ name: "idx_rest_check_table_history_check", columns: ["check_id"] }],
  ),
];

export const rest_line_tables: KirletTableDecl[] = [
  table(
    "rest_check_line",
    [
      T("check_id", true),
      T("product_id", true),
      T("product_name"),
      N("cantidad"),
      I("precio_cents", 0),
      I("comensal", 0),
      T("notas"),
      T("station_id"),
      { ...T("estado_linea", true), default: "borrador" },
      T("confirmada_en"),
      B("cambio_pendiente", false),
      // Lo último impreso por estación: { [station_id]: { cantidad, notas, estado } }.
      J("last_printed_snapshot"),
      T("cancelada_por"),
      T("cancel_motivo"),
      T("autorizo"),
      T("origen"),
      T("public_order_id"),
      // Fase 2 KDS: tiempo (curso) y marcas de hora por estado.
      I("curso", 0),
      T("marchada_en"),
      T("preparacion_en"),
      T("listo_en"),
      T("entregado_en"),
      ...AUTHOR,
    ],
    [
      { name: "idx_rest_check_line_check", columns: ["check_id"] },
      { name: "idx_rest_check_line_public", columns: ["public_order_id"] },
    ],
  ),
  table("rest_line_modifier", [T("line_id", true), T("modifier_id"), T("nombre"), I("precio_cents", 0), ...AUTHOR], [
    { name: "idx_rest_line_modifier_line", columns: ["line_id"] },
  ]),
];

export const rest_modifier_tables: KirletTableDecl[] = [
  table("rest_modifier_group", [T("name", true), T("product_id"), T("category"), B("requerido", false), I("min", 0), I("max", 0), B("is_active", true), ...AUTHOR]),
  table("rest_modifier", [T("group_id", true), T("name", true), I("precio_cents", 0), I("orden", 0), B("is_active", true), ...AUTHOR], [
    { name: "idx_rest_modifier_group", columns: ["group_id"] },
  ]),
];

export const rest_station_tables: KirletTableDecl[] = [
  table("rest_station", [T("branch_id"), T("name", true), T("printer"), T("printer_perfil"), I("printer_columnas", 0), B("pantalla", false), I("orden", 0), B("is_active", true), ...AUTHOR]),
  table("rest_category_station", [T("branch_id"), T("category"), T("product_id"), T("station_id", true), ...AUTHOR], [
    { name: "idx_rest_category_station_cat", columns: ["category"] },
  ]),
];

export const rest_print_log_tables: KirletTableDecl[] = [
  table("rest_print_log", [T("check_id", true), T("documento", true), T("station_id"), T("usuario"), B("reimpresion", false), J("snapshot"), T("impreso_en"), ...AUTHOR], [
    { name: "idx_rest_print_log_check", columns: ["check_id"] },
  ]),
];

export const rest_payment_tables: KirletTableDecl[] = [
  table("rest_payment", [T("check_id", true), T("forma", true), I("monto_cents", 0), I("propina_cents", 0), T("parte"), T("waiter_id"), T("pos_session_id"), T("pagado_en"), I("recibido_cents", 0), I("cambio_cents", 0), J("line_ids"), I("comensal", 0), I("puntos_usados", 0), { ...T("estado", true), default: "valida" }, T("anulado_en"), T("anulado_por"), T("anulado_motivo"), ...AUTHOR], [
    { name: "idx_rest_payment_check", columns: ["check_id"] },
  ]),
];

export const rest_audit_tables: KirletTableDecl[] = [
  table("rest_audit_log", [T("check_id"), T("line_id"), T("accion", true), T("usuario"), T("autorizo"), T("motivo"), J("antes"), J("despues"), T("ocurrio_en", true)], [
    { name: "idx_rest_audit_log_check", columns: ["check_id"] },
    { name: "idx_rest_audit_log_ocurrio", columns: ["ocurrio_en"] },
  ]),
];

export const rest_recipe_tables: KirletTableDecl[] = [
  table("rest_recipe", [T("product_id", true), T("name"), N("rendimiento"), B("is_active", true), ...AUTHOR], [
    { name: "uq_rest_recipe_product", columns: ["product_id"], unique: true },
  ]),
  table("rest_recipe_line", [T("recipe_id", true), T("insumo_product_id", true), T("insumo_name"), N("cantidad"), T("unidad"), I("costo_unitario_cents", 0), N("merma_pct"), ...AUTHOR], [
    { name: "idx_rest_recipe_line_recipe", columns: ["recipe_id"] },
  ]),
  // Descuento de insumos por cuenta cobrada: uno por cuenta e insumo (idempotente).
  table(
    "rest_recipe_consumption",
    [T("check_id", true), T("insumo_product_id", true), T("insumo_name"), N("cantidad"), T("unidad"), I("costo_cents", 0), { ...T("estado", true), default: "pendiente" }, T("aplicado_en"), T("error"), ...AUTHOR],
    [
      { name: "uq_rest_recipe_consumption", columns: ["check_id", "insumo_product_id"], unique: true },
      { name: "idx_rest_recipe_consumption_estado", columns: ["estado"] },
    ],
  ),
];

// ── Modo sin conexión: operaciones recibidas de un dispositivo (idempotentes por op_id) ──

export const rest_offline_tables: KirletTableDecl[] = [
  table(
    "rest_offline_op",
    [T("op_id", true), T("device_id", true), T("folio_local"), T("tipo", true), J("payload"), J("resultado"), { ...T("estado", true), default: "aplicada" }, T("hecho_en"), T("aplicado_en"), ...AUTHOR],
    [
      { name: "uq_rest_offline_op", columns: ["device_id", "op_id"], unique: true },
      { name: "idx_rest_offline_op_estado", columns: ["estado"] },
    ],
  ),
];

// ── Pedidos públicos (plan §15) ────────────────────────────────────────────────

export const rest_public_order_tables: KirletTableDecl[] = [
  table(
    "rest_public_order",
    [
      T("branch_id"),
      T("folio", true),
      T("canal", true),
      T("tipo", true),
      T("table_id"),
      J("contacto"),
      J("direccion"),
      T("notas"),
      { ...T("revision", true), default: "pendiente" },
      T("motivo_rechazo"),
      T("check_id"),
      T("api_key_id"),
      T("seguimiento_hash"),
      I("total_cents", 0),
      { ...T("estado_entrega"), default: "recibido" },
      T("revisado_por"),
      T("revisado_en"),
      ...AUTHOR,
    ],
    [
      { name: "uq_rest_public_order_folio", columns: ["folio"], unique: true },
      { name: "idx_rest_public_order_revision", columns: ["revision"] },
    ],
  ),
];

export const rest_qr_tables: KirletTableDecl[] = [
  table("rest_qr_token", [T("branch_id"), T("table_id"), T("tipo"), T("token_hash", true), T("label"), B("is_active", true), ...AUTHOR], [
    { name: "uq_rest_qr_token_hash", columns: ["token_hash"], unique: true },
  ]),
];

export const rest_api_key_tables: KirletTableDecl[] = [
  table("rest_api_key", [T("branch_id"), T("name", true), T("key_prefix", true), T("key_hash", true), J("scopes"), B("is_active", true), T("last_used_at"), T("revoked_at"), ...AUTHOR], [
    { name: "uq_rest_api_key_hash", columns: ["key_hash"], unique: true },
    { name: "idx_rest_api_key_prefix", columns: ["key_prefix"] },
  ]),
  table("rest_idempotency", [T("api_key_id", true), T("idem_key", true), T("request_hash", true), I("status", 200), J("response"), T("public_order_id")], [
    { name: "uq_rest_idempotency", columns: ["api_key_id", "idem_key"], unique: true },
  ]),
];

export const rest_webhook_tables: KirletTableDecl[] = [
  table("rest_webhook", [T("branch_id"), T("api_key_id"), T("url", true), T("secret", true), J("eventos"), B("is_active", true), ...AUTHOR]),
  table(
    "rest_webhook_delivery",
    [T("webhook_id", true), T("evento", true), T("public_order_id"), J("payload"), { ...T("estado", true), default: "pendiente" }, I("intentos", 0), I("http_status"), T("ultimo_error"), T("proximo_intento"), T("entregado_en")],
    [{ name: "idx_rest_webhook_delivery_estado", columns: ["estado", "proximo_intento"] }],
  ),
];
