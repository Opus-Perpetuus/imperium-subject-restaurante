import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";

/** Ajustes / modos de operación (plan §6 y §15–16). Sin código: se cambian por negocio o sucursal. */
export type SettingSpec = {
  group: "operacion" | "cocina" | "cobro" | "pedidos_publicos" | "integraciones";
  label: string;
  kind: "enum" | "bool" | "int" | "text" | "list";
  options?: readonly string[];
  default: unknown;
  min?: number;
  max?: number;
};

export const SETTINGS_SPEC = {
  modo_servicio: { group: "operacion", label: "Modo de servicio", kind: "enum", options: ["mesas", "mostrador", "mixto"], default: "mesas" },
  quien_toma_pedidos: { group: "operacion", label: "Quién toma pedidos", kind: "enum", options: ["meseros", "caja", "cocina", "todos"], default: "meseros" },
  mesas_activas: { group: "operacion", label: "Usa mesas", kind: "bool", default: true },
  meseros_activos: { group: "operacion", label: "Usa meseros", kind: "bool", default: true },
  varios_meseros_por_cuenta: { group: "operacion", label: "Varios meseros por cuenta", kind: "bool", default: true },
  cocina_usa_sistema: { group: "cocina", label: "La cocina usa el sistema", kind: "enum", options: ["kds", "papel", "ambos"], default: "papel" },
  impresion_manual: { group: "cocina", label: "Impresión siempre manual", kind: "bool", default: true },
  propinas_activas: { group: "cobro", label: "Propinas activas", kind: "bool", default: true },
  propinas_sugeridas: { group: "cobro", label: "Propinas sugeridas (%)", kind: "list", default: [10, 15, 20] },
  dividir_cuenta: { group: "cobro", label: "Dividir cuenta por", kind: "enum", options: ["comensal", "platillo", "partes_iguales"], default: "comensal" },
  cancelar_requiere_permiso: { group: "operacion", label: "Cancelar requiere permiso", kind: "enum", options: ["siempre", "solo_confirmado", "nunca"], default: "solo_confirmado" },
  cancelar_motivo_obligatorio: { group: "operacion", label: "Motivo obligatorio al cancelar", kind: "bool", default: true },
  listas_precios: { group: "cobro", label: "Listas de precios activas", kind: "bool", default: false },
  recetas_descuentan: { group: "cocina", label: "Las recetas descuentan insumos", kind: "bool", default: false },
  cliente_factura: { group: "cobro", label: "Cliente opcional para factura", kind: "bool", default: true },
  offline: { group: "operacion", label: "Modo sin conexión", kind: "bool", default: false },
  impresora_perfil: { group: "cocina", label: "Impresora de tickets (modo)", kind: "enum", options: ["generico", "star_escpos", "star_line"], default: "generico" },
  impresora_columnas: { group: "cocina", label: "Columnas del ticket (58 mm = 32, 80 mm = 42 o 48)", kind: "int", default: 42, min: 24, max: 64 },
  negocio_nombre: { group: "cobro", label: "Nombre en los tickets", kind: "text", default: "" },
  ticket_pie: { group: "cobro", label: "Pie del ticket", kind: "text", default: "¡Gracias por su visita!" },
  abrir_cajon_al_cobrar: { group: "cobro", label: "Abrir cajón al imprimir ticket de venta", kind: "bool", default: false },
  propinas_reparto_regla: { group: "cobro", label: "Reparto de propinas", kind: "enum", options: ["directa", "partes_iguales", "por_ventas"], default: "directa" },
  propinas_pool_pct: { group: "cobro", label: "Propinas que van al fondo común del personal de apoyo (%)", kind: "int", default: 0, min: 0, max: 100 },
  lealtad_activa: { group: "cobro", label: "Programa de lealtad (puntos)", kind: "bool", default: false },
  lealtad_pesos_por_punto: { group: "cobro", label: "Pesos de consumo por cada punto", kind: "int", default: 10, min: 1, max: 100000 },
  lealtad_valor_punto_cents: { group: "cobro", label: "Valor de un punto al canjear (centavos)", kind: "int", default: 10, min: 1, max: 100000 },
  lealtad_canje_minimo: { group: "cobro", label: "Puntos mínimos para canjear", kind: "int", default: 100, min: 0, max: 1000000 },
  reservas_activas: { group: "operacion", label: "Reservas y lista de espera", kind: "bool", default: false },
  reservas_duracion_min: { group: "operacion", label: "Duración de una reserva (minutos)", kind: "int", default: 90, min: 15, max: 480 },
  reservas_tolerancia_min: { group: "operacion", label: "Tolerancia de llegada (minutos)", kind: "int", default: 15, min: 0, max: 120 },
  qr_mesa_activo: { group: "pedidos_publicos", label: "Pedido por QR en mesa", kind: "bool", default: false },
  qr_autoconfirmar: { group: "pedidos_publicos", label: "Confirmar solo los pedidos del QR", kind: "bool", default: false },
  autoservicio_activo: { group: "pedidos_publicos", label: "Autoservicio", kind: "bool", default: false },
  para_llevar_activo: { group: "pedidos_publicos", label: "Pedidos para llevar", kind: "bool", default: false },
  domicilio_activo: { group: "pedidos_publicos", label: "Pedidos a domicilio", kind: "bool", default: false },
  api_publica_activa: { group: "pedidos_publicos", label: "API pública de pedidos", kind: "bool", default: false },
  api_limite_por_minuto: { group: "pedidos_publicos", label: "Límite de peticiones por minuto y llave", kind: "int", default: 60, min: 1, max: 6000 },
  webhooks_permitir_privados: { group: "pedidos_publicos", label: "Permitir webhooks a redes privadas (solo pruebas)", kind: "bool", default: false },
  whatsapp_bot_activo: { group: "integraciones", label: "Bot de WhatsApp para tomar pedidos", kind: "bool", default: false },
  whatsapp_bot_bienvenida: { group: "integraciones", label: "Saludo del bot de WhatsApp", kind: "text", default: "" },
  agregadores_activos: { group: "integraciones", label: "Recibir pedidos de Rappi, Uber Eats y DiDi Food", kind: "bool", default: false },
  whatsapp_proveedor: { group: "integraciones", label: "Proveedor de WhatsApp", kind: "enum", options: ["ninguno", "meta_cloud", "hub_propio"], default: "ninguno" },
} as const satisfies Record<string, SettingSpec>;

export type SettingKey = keyof typeof SETTINGS_SPEC;
export type Settings = { [K in SettingKey]: unknown };

export class SettingError extends Error {
  constructor(
    public key: string,
    message: string,
  ) {
    super(message);
  }
}

export function defaults(): Settings {
  const out: Record<string, unknown> = {};
  for (const [k, spec] of Object.entries(SETTINGS_SPEC)) {
    out[k] = structuredClone((spec as SettingSpec).default);
  }
  return out as Settings;
}

/** Valida y normaliza un valor; lanza `SettingError` si no es del tipo del ajuste. */
export function validate_setting(key: string, value: unknown): unknown {
  const spec = (SETTINGS_SPEC as Record<string, SettingSpec>)[key];
  if (!spec) throw new SettingError(key, `Ajuste desconocido: ${key}`);
  switch (spec.kind) {
    case "bool":
      if (typeof value !== "boolean") throw new SettingError(key, `${key} debe ser verdadero o falso`);
      return value;
    case "enum":
      if (typeof value !== "string" || !spec.options!.includes(value)) {
        throw new SettingError(key, `${key} debe ser uno de: ${spec.options!.join(", ")}`);
      }
      return value;
    case "int": {
      if (typeof value !== "number" || !Number.isInteger(value)) throw new SettingError(key, `${key} debe ser entero`);
      if (spec.min !== undefined && value < spec.min) throw new SettingError(key, `${key} mínimo ${spec.min}`);
      if (spec.max !== undefined && value > spec.max) throw new SettingError(key, `${key} máximo ${spec.max}`);
      return value;
    }
    case "text":
      if (typeof value !== "string") throw new SettingError(key, `${key} debe ser texto`);
      return value.trim();
    case "list": {
      if (!Array.isArray(value) || value.some((v) => typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100)) {
        throw new SettingError(key, `${key} debe ser una lista de números entre 0 y 100`);
      }
      return value;
    }
  }
}

/** Perfiles preconfigurados (plan §6). Cada uno solo pisa lo que cambia respecto de fábrica. */
export const PROFILES: Record<string, { label: string; values: Partial<Record<SettingKey, unknown>> }> = {
  meseros_kds: {
    label: "Restaurante con meseros y KDS",
    values: { modo_servicio: "mesas", quien_toma_pedidos: "meseros", cocina_usa_sistema: "kds", mesas_activas: true, meseros_activos: true },
  },
  meseros_papel: {
    label: "Restaurante con meseros y papel",
    values: { modo_servicio: "mesas", quien_toma_pedidos: "meseros", cocina_usa_sistema: "papel", mesas_activas: true, meseros_activos: true },
  },
  mostrador: {
    label: "Mostrador / para llevar",
    values: { modo_servicio: "mostrador", quien_toma_pedidos: "caja", mesas_activas: false, meseros_activos: false, para_llevar_activo: true, propinas_activas: false },
  },
  caja_unica: {
    label: "Caja única pequeña",
    values: { modo_servicio: "mostrador", quien_toma_pedidos: "caja", cocina_usa_sistema: "papel", mesas_activas: false, meseros_activos: false, varios_meseros_por_cuenta: false, propinas_activas: false },
  },
  cadena: {
    label: "Cadena multi-sucursal",
    values: { modo_servicio: "mixto", quien_toma_pedidos: "todos", cocina_usa_sistema: "ambos", mesas_activas: true, meseros_activos: true },
  },
};

const TABLE = "rest_settings";

/**
 * `rest_settings.value` es jsonb. El núcleo escribe con Bun.SQL, que codifica
 * textos, listas y objetos pero manda booleanos y números con su tipo, y
 * Postgres los rechaza («jsonb but expression is of type boolean»): Ajustes daba
 * 500 al guardar un switch o un número (#499). Esos dos tipos se guardan como su
 * texto JSON («true», «100») y se vuelven a su tipo al leer.
 */
export function encode_setting_value(key: string, value: unknown): unknown {
  const spec = (SETTINGS_SPEC as Record<string, SettingSpec>)[key];
  if (spec && (spec.kind === "bool" || spec.kind === "int") && (typeof value === "boolean" || typeof value === "number")) {
    return JSON.stringify(value);
  }
  return value;
}

/** Inverso de `encode_setting_value`; también acepta el valor crudo (memoria o filas viejas). */
export function decode_setting_value(key: string, raw: unknown): unknown {
  const spec = (SETTINGS_SPEC as Record<string, SettingSpec>)[key];
  if (!spec || typeof raw !== "string") return raw;
  if (spec.kind === "bool" && (raw === "true" || raw === "false")) return raw === "true";
  if (spec.kind === "int" && /^-?\d+$/.test(raw.trim())) return Number(raw);
  return raw;
}

/** Ajustes efectivos: fábrica < negocio (`branch_id` vacío) < sucursal. */
export async function effective_settings(data: KirletDataClient, branch_id = ""): Promise<Settings> {
  const out = defaults() as Record<string, unknown>;
  const rows = (await data.findMany(TABLE, { limit: 2000 })).filter((r) => !r.branch_id || String(r.branch_id) === branch_id);
  const ordered = [...rows].sort((a, b) => Number(Boolean(a.branch_id)) - Number(Boolean(b.branch_id)));
  for (const row of ordered) {
    const key = String(row.key);
    if (!(key in SETTINGS_SPEC)) continue;
    out[key] = decode_setting_value(key, row.value);
  }
  return out as Settings;
}

/** Guarda varios ajustes de una sucursal (o del negocio con `branch_id` vacío) ya validados. */
export async function save_settings(
  data: KirletDataClient,
  branch_id: string,
  values: Record<string, unknown>,
  actor: string | null,
): Promise<Record<string, unknown>> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) clean[k] = validate_setting(k, v);
  const ts = now_iso();
  for (const [key, clean_value] of Object.entries(clean)) {
    const value = encode_setting_value(key, clean_value);
    const existing = await data.findOne(TABLE, { branch_id, key });
    if (existing) {
      await data.update(TABLE, { id: String(existing.id) }, { value, updated_at: ts, updated_by: actor });
    } else {
      await data.insert(TABLE, {
        id: new_id("rset"),
        branch_id,
        key,
        value,
        created_by: actor,
        updated_by: actor,
        created_at: ts,
        updated_at: ts,
      } satisfies DomainRow);
    }
  }
  return clean;
}

export async function apply_profile(
  data: KirletDataClient,
  branch_id: string,
  profile: string,
  actor: string | null,
): Promise<Record<string, unknown>> {
  const p = PROFILES[profile];
  if (!p) throw new SettingError("profile", `Perfil desconocido: ${profile}`);
  return save_settings(data, branch_id, p.values as Record<string, unknown>, actor);
}
