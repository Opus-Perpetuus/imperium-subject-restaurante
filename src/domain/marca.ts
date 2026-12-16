import type { KirletDataClient } from "@opus-perpetuus/imperium-core-kit";

/**
 * Marca de datos de prueba (feature map): si la cuenta nació en una corrida de prueba, lo que cuelga de ella
 * (líneas, modificadores, bitácora, impresiones) hereda la marca aunque la cabecera no llegue hasta el plano de
 * datos (p. ej. al dar clic en «Agregar» desde la UI). Así la purga no deja huérfanos (#512).
 */
export function marca_de_fila(row: { feature_map_test?: unknown } | null | undefined): { feature_map_test?: true } {
  return row?.feature_map_test === true ? { feature_map_test: true } : {};
}

export async function marca_de_cuenta(data: KirletDataClient, check_id: string | null | undefined): Promise<{ feature_map_test?: true }> {
  if (!check_id) return {};
  return marca_de_fila(await data.findOne("rest_check", { id: check_id }));
}
