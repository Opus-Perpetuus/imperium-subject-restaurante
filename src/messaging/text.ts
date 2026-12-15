/** Texto para el cliente según el estado de su pedido (lo usan los adaptadores reales). */
export function order_status_text(folio: string, estado: string, motivo?: string): string {
  const t: Record<string, string> = {
    recibido: `Recibimos tu pedido ${folio}. El restaurante lo confirmará en un momento.`,
    aceptado: `Tu pedido ${folio} fue confirmado. Ya lo estamos preparando.`,
    rechazado: `Lo sentimos, no pudimos aceptar tu pedido ${folio}${motivo ? `: ${motivo}` : "."}`,
    en_preparacion: `Tu pedido ${folio} está en preparación.`,
    listo: `Tu pedido ${folio} está listo.`,
    en_camino: `Tu pedido ${folio} va en camino.`,
    entregado: `Tu pedido ${folio} fue entregado. ¡Gracias por tu preferencia!`,
  };
  return t[estado] ?? `Pedido ${folio}: ${estado}`;
}
