/** Vocabulario fijo de la app Restaurante (plan #497, secciones 4, 5 y 8). */

export const TIPOS_CUENTA = ["mesa", "mostrador", "para_llevar", "delivery"] as const;
export type TipoCuenta = (typeof TIPOS_CUENTA)[number];

/** `libre` es solo de la mesa (no hay cuenta); `unida` marca la cuenta absorbida por otra. */
export const ESTADOS_CUENTA = ["ocupada", "por_cobrar", "pagada", "cancelada", "unida"] as const;
export type EstadoCuenta = (typeof ESTADOS_CUENTA)[number];
export const CUENTA_ABIERTA: readonly string[] = ["ocupada", "por_cobrar"];

export const ESTADOS_SERVICIO = [
  "sin_atender",
  "pedido_tomado",
  "en_preparacion",
  "con_cambios",
  "listo",
  "servido",
] as const;
export type EstadoServicio = (typeof ESTADOS_SERVICIO)[number];

export const ESTADOS_LINEA = [
  "borrador",
  "pendiente",
  "en_preparacion",
  "listo",
  "entregado",
  "cancelado",
] as const;
export type EstadoLinea = (typeof ESTADOS_LINEA)[number];

/** Estado de entrega de un pedido a domicilio / para llevar (sobre el de servicio). */
export const ESTADOS_ENTREGA = ["recibido", "en_preparacion", "listo", "en_camino", "entregado"] as const;
export type EstadoEntrega = (typeof ESTADOS_ENTREGA)[number];

export const CANALES = ["qr", "autoservicio", "web", "api", "whatsapp", "mostrador", "rappi", "uber_eats", "didi"] as const;
/** Canales que solo puede poner un conector interno (no se aceptan en el cuerpo de la API pública). */
export const CANALES_AGREGADOR = ["rappi", "uber_eats", "didi"] as const;
export type Canal = (typeof CANALES)[number];

export const REVISIONES = ["pendiente", "aceptado", "rechazado"] as const;
export type Revision = (typeof REVISIONES)[number];

export const ACCIONES_BITACORA = [
  "crear",
  "confirmar",
  "agregar",
  "modificar",
  "cancelar",
  "imprimir",
  "cambiar_mesa",
  "unir",
  "asignar_mesero",
  "quitar_mesero",
  "precuenta",
  "cobrar",
  "cerrar",
  "facturar",
  "estado",
  "pedido_publico",
  "aceptar_pedido",
  "rechazar_pedido",
  "entrega",
  "consumo",
  "offline",
  "lealtad",
  "propinas",
  "reserva",
] as const;
export type AccionBitacora = (typeof ACCIONES_BITACORA)[number];

export const EVENTOS_WEBHOOK = [
  "pedido.creado",
  "pedido.aceptado",
  "pedido.rechazado",
  "pedido.estado",
] as const;
export type EventoWebhook = (typeof EVENTOS_WEBHOOK)[number];
