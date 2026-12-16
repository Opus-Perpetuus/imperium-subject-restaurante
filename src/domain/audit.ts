import type { DomainRow, KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { new_id, now_iso } from "@opus-perpetuus/imperium-core-kit";
import { marca_de_cuenta } from "./marca.ts";
import type { AccionBitacora } from "./constants.ts";

export type AuditInput = {
  check_id?: string | null;
  line_id?: string | null;
  accion: AccionBitacora;
  usuario?: string | null;
  autorizo?: string | null;
  motivo?: string | null;
  antes?: unknown;
  despues?: unknown;
};

/** Bitácora completa (plan §2.2.4): quién, qué, cuándo; antes/después en JSON. */
export async function audit(data: KirletDataClient, input: AuditInput): Promise<DomainRow> {
  const ts = now_iso();
  return data.insert("rest_audit_log", {
    ...(await marca_de_cuenta(data, input.check_id)),
    id: new_id("raud"),
    check_id: input.check_id ?? null,
    line_id: input.line_id ?? null,
    accion: input.accion,
    usuario: input.usuario ?? null,
    autorizo: input.autorizo ?? null,
    motivo: input.motivo ?? null,
    antes: input.antes ?? null,
    despues: input.despues ?? null,
    ocurrio_en: ts,
    created_at: ts,
    updated_at: ts,
  });
}

export async function audit_of_check(data: KirletDataClient, check_id: string): Promise<DomainRow[]> {
  const rows = await data.findMany("rest_audit_log", { where: { check_id }, limit: 5000 });
  return rows.sort((a, b) => String(a.ocurrio_en).localeCompare(String(b.ocurrio_en)));
}
