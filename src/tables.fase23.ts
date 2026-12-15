import type { KirletColumnDecl, KirletTableDecl } from "@opus-perpetuus/imperium-core-kit";

/** Tablas de las fases 2 y 3 (#499): clientes y lealtad, reparto de propinas, reservas, sucursales y menú central. */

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

export const rest_customer_tables: KirletTableDecl[] = [
  table(
    "rest_customer",
    [
      T("name", true),
      T("telefono"),
      T("email"),
      J("fiscal"),
      I("puntos", 0),
      I("puntos_ganados_total", 0),
      I("visitas", 0),
      I("gasto_total_cents", 0),
      T("nivel"),
      T("ultima_visita"),
      T("notas"),
      B("is_active", true),
      ...AUTHOR,
    ],
    [
      { name: "idx_rest_customer_telefono", columns: ["telefono"] },
      { name: "idx_rest_customer_name", columns: ["name"] },
    ],
  ),
  table("rest_loyalty_move", [T("customer_id", true), T("check_id"), T("payment_id"), T("tipo", true), I("puntos", 0), I("saldo", 0), T("nota"), T("hecho_en"), ...AUTHOR], [
    { name: "idx_rest_loyalty_move_customer", columns: ["customer_id"] },
    { name: "idx_rest_loyalty_move_check", columns: ["check_id"] },
  ]),
];

export const rest_tip_tables: KirletTableDecl[] = [
  table("rest_tip_payout", [T("branch_id"), T("desde"), T("hasta"), T("regla", true), I("pool_pct", 0), I("total_cents", 0), I("cuentas", 0), J("filas"), J("payment_ids"), T("pagado_en"), T("notas"), ...AUTHOR], [
    { name: "idx_rest_tip_payout_branch", columns: ["branch_id"] },
  ]),
];

export const rest_reservation_tables: KirletTableDecl[] = [
  table(
    "rest_reservation",
    [
      T("branch_id"),
      T("folio", true),
      T("name", true),
      T("telefono"),
      I("personas", 2),
      T("fecha_hora", true),
      I("duracion_min", 90),
      { ...T("estado", true), default: "pendiente" },
      T("table_id"),
      T("customer_id"),
      T("origen"),
      I("orden_espera", 0),
      T("avisada_en"),
      T("check_id"),
      T("motivo_cancelacion"),
      T("notas"),
      ...AUTHOR,
    ],
    [
      { name: "uq_rest_reservation_folio", columns: ["branch_id", "folio"], unique: true },
      { name: "idx_rest_reservation_estado", columns: ["estado"] },
      { name: "idx_rest_reservation_fecha", columns: ["fecha_hora"] },
    ],
  ),
];

export const rest_branch_tables: KirletTableDecl[] = [
  table("rest_branch", [T("clave", true), T("name", true), T("direccion"), T("telefono"), T("zona_horaria"), B("is_active", true), ...AUTHOR], [
    { name: "uq_rest_branch_clave", columns: ["clave"], unique: true },
  ]),
  // Menú central: el platillo vive en Almacén; aquí cada sucursal pone su precio o lo apaga.
  table("rest_branch_menu", [T("branch_id", true), T("product_id", true), T("product_name"), I("precio_cents"), B("disponible", true), B("is_active", true), ...AUTHOR], [
    { name: "uq_rest_branch_menu", columns: ["branch_id", "product_id"], unique: true },
  ]),
];
