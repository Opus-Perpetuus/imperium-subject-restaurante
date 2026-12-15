import { KirletHttpError, new_id, now_iso, type DomainRow, type KirletDataClient } from "@opus-perpetuus/imperium-core-kit";
import { audit } from "./audit.ts";
import { add_draft_line, cancel_line, confirm_check, move_table, open_check, remove_draft_line, set_account_state, set_line_state, update_line, type DraftLineInput, type OpenCheckInput } from "./checks.ts";
import { rule_error } from "./errors.ts";
import { touch_menu } from "./comanda.ts";
import { effective_settings } from "./settings.ts";

/**
 * Modo sin conexión (plan §2.1.14). El dispositivo guarda una cola de operaciones con su `op_id`
 * y la manda en lote al volver la red: cada operación se aplica UNA vez (idempotente por
 * dispositivo + op_id), en orden, y las que se crearon sin red se enlazan con `ref` local.
 */

export const OFFLINE_TIPOS = ["open_check", "add_line", "update_line", "remove_draft_line", "confirm", "cancel_line", "set_line_state", "set_account_state", "move_table"] as const;
export type OfflineTipo = (typeof OFFLINE_TIPOS)[number];

export type OfflineOp = { op_id: string; tipo: OfflineTipo; payload: Record<string, unknown>; ref?: string; folio_local?: string; hecho_en?: string };
export type OfflineResult = { op_id: string; estado: "aplicada" | "duplicada" | "error"; resultado?: Record<string, unknown>; error?: { code: string; message: string } };

const MAX_OPS = 500;

async function resolve_ref(data: KirletDataClient, device_id: string, ref: string): Promise<Record<string, unknown> | null> {
  const rows = await data.findMany("rest_offline_op", { where: { device_id, estado: "aplicada" }, limit: 20000 });
  for (const r of rows) {
    const res = r.resultado as Record<string, unknown> | null;
    if (res && res.ref === ref) return res;
  }
  return null;
}

async function id_of(data: KirletDataClient, device_id: string, p: Record<string, unknown>, id_key: string, ref_key: string): Promise<string> {
  if (typeof p[id_key] === "string" && p[id_key]) return String(p[id_key]);
  const ref = p[ref_key];
  if (typeof ref !== "string" || !ref) throw rule_error("referencia_requerida", `Falta ${id_key} o ${ref_key}`, 400);
  const found = await resolve_ref(data, device_id, ref);
  const id = found && (found[id_key] as string | undefined);
  if (!id) throw rule_error("dependencia_fallida", `La operación que creó «${ref}» no se aplicó`, 409);
  return id;
}

async function run_op(data: KirletDataClient, actor: string | null, device_id: string, op: OfflineOp): Promise<Record<string, unknown>> {
  const p = op.payload ?? {};
  const ref = op.ref ? { ref: op.ref } : {};
  switch (op.tipo) {
    case "open_check": {
      const c = await open_check(data, actor, p as OpenCheckInput);
      return { ...ref, check_id: String(c.id), folio: String(c.folio) };
    }
    case "add_line": {
      const check_id = await id_of(data, device_id, p, "check_id", "check_ref");
      const l = await add_draft_line(data, actor, check_id, p as unknown as DraftLineInput);
      return { ...ref, check_id, line_id: String(l.id) };
    }
    case "update_line": {
      const line_id = await id_of(data, device_id, p, "line_id", "line_ref");
      const l = await update_line(data, actor, line_id, { cantidad: p.cantidad as number | undefined, notas: p.notas as string | undefined, comensal: p.comensal as number | undefined });
      return { ...ref, line_id, check_id: String(l.check_id) };
    }
    case "remove_draft_line": {
      const line_id = await id_of(data, device_id, p, "line_id", "line_ref");
      await remove_draft_line(data, actor, line_id);
      return { ...ref, line_id };
    }
    case "confirm": {
      const check_id = await id_of(data, device_id, p, "check_id", "check_ref");
      const r = await confirm_check(data, actor, check_id);
      return { ...ref, check_id, confirmadas: r.confirmadas };
    }
    case "cancel_line": {
      const line_id = await id_of(data, device_id, p, "line_id", "line_ref");
      const l = await cancel_line(data, actor, line_id, { motivo: p.motivo as string | undefined, autorizo: p.autorizo as string | undefined });
      return { ...ref, line_id, check_id: String(l.check_id) };
    }
    case "set_line_state": {
      const line_id = await id_of(data, device_id, p, "line_id", "line_ref");
      const l = await set_line_state(data, actor, line_id, String(p.estado ?? ""));
      return { ...ref, line_id, estado_linea: String(l.estado_linea) };
    }
    case "set_account_state": {
      const check_id = await id_of(data, device_id, p, "check_id", "check_ref");
      const c = await set_account_state(data, actor, check_id, String(p.estado ?? ""), p.motivo as string | undefined);
      return { ...ref, check_id, estado_cuenta: String(c.estado_cuenta) };
    }
    case "move_table": {
      const check_id = await id_of(data, device_id, p, "check_id", "check_ref");
      await move_table(data, actor, check_id, String(p.table_id ?? ""), p.motivo as string | undefined);
      return { ...ref, check_id };
    }
  }
}

function as_error(e: unknown): { code: string; message: string } {
  if (e instanceof KirletHttpError) return { code: e.code, message: e.message };
  return { code: "error", message: e instanceof Error ? e.message : String(e) };
}

export async function sync_ops(data: KirletDataClient, actor: string | null, device_id: string, ops: OfflineOp[], branch_id = ""): Promise<{ resultados: OfflineResult[]; aplicadas: number; duplicadas: number; errores: number }> {
  if (!(await effective_settings(data, branch_id)).offline) throw rule_error("offline_apagado", "El modo sin conexión está apagado en los ajustes", 403);
  if (!device_id) throw rule_error("dispositivo_requerido", "Falta device_id", 400);
  if (!Array.isArray(ops) || ops.length > MAX_OPS) throw rule_error("lote_invalido", `El lote debe ser una lista de hasta ${MAX_OPS} operaciones`, 400);
  const resultados: OfflineResult[] = [];
  for (const op of ops) {
    if (!op?.op_id || !(OFFLINE_TIPOS as readonly string[]).includes(op.tipo)) {
      resultados.push({ op_id: String(op?.op_id ?? ""), estado: "error", error: { code: "operacion_invalida", message: `Operación inválida: ${op?.tipo}` } });
      continue;
    }
    const prev = await data.findOne("rest_offline_op", { device_id, op_id: op.op_id });
    if (prev?.estado === "aplicada") {
      resultados.push({ op_id: op.op_id, estado: "duplicada", resultado: (prev.resultado as Record<string, unknown>) ?? {} });
      continue;
    }
    const ts = now_iso();
    try {
      const resultado = await run_op(data, actor, device_id, op);
      const row = { tipo: op.tipo, payload: op.payload ?? {}, resultado, estado: "aplicada", folio_local: op.folio_local ?? null, hecho_en: op.hecho_en ?? null, aplicado_en: ts, updated_by: actor, updated_at: ts };
      if (prev) await data.update("rest_offline_op", { id: String(prev.id) }, row);
      else await data.insert("rest_offline_op", { id: new_id("rofl"), op_id: op.op_id, device_id, ...row, created_by: actor, created_at: ts });
      const check_id = resultado.check_id as string | undefined;
      if (check_id) {
        await audit(data, { check_id, line_id: (resultado.line_id as string | undefined) ?? null, accion: "offline", usuario: actor, despues: { device_id, op_id: op.op_id, tipo: op.tipo, hecho_en: op.hecho_en ?? null, folio_local: op.folio_local ?? null } });
      }
      resultados.push({ op_id: op.op_id, estado: "aplicada", resultado });
    } catch (e) {
      const error = as_error(e);
      const row = { tipo: op.tipo, payload: op.payload ?? {}, resultado: { error }, estado: "error", folio_local: op.folio_local ?? null, hecho_en: op.hecho_en ?? null, aplicado_en: ts, updated_by: actor, updated_at: ts };
      if (prev) await data.update("rest_offline_op", { id: String(prev.id) }, row);
      else await data.insert("rest_offline_op", { id: new_id("rofl"), op_id: op.op_id, device_id, ...row, created_by: actor, created_at: ts });
      resultados.push({ op_id: op.op_id, estado: "error", error });
    }
  }
  return {
    resultados,
    aplicadas: resultados.filter((r) => r.estado === "aplicada").length,
    duplicadas: resultados.filter((r) => r.estado === "duplicada").length,
    errores: resultados.filter((r) => r.estado === "error").length,
  };
}

/** Todo lo que el dispositivo necesita guardar para trabajar sin red. */
export async function snapshot(data: KirletDataClient, branch_id = ""): Promise<Record<string, unknown>> {
  const [areas, mesas, estaciones, cat_est, modificadores, grupos, recetas, estados] = await Promise.all(
    ["rest_area", "rest_table", "rest_station", "rest_category_station", "rest_modifier", "rest_modifier_group", "rest_recipe", "rest_status_def"].map((t) => data.findMany(t, { limit: 5000 })),
  );
  const abiertas = (await data.findMany("rest_check", { limit: 5000 })).filter((c) => c.estado_cuenta === "ocupada" || c.estado_cuenta === "por_cobrar");
  const ids = new Set(abiertas.map((c) => String(c.id)));
  const lineas = (await data.findMany("rest_check_line", { limit: 50000 })).filter((l) => ids.has(String(l.check_id)));
  return {
    generado_en: now_iso(),
    ajustes: await effective_settings(data, branch_id),
    menu: await touch_menu(branch_id, data),
    areas,
    mesas,
    estaciones,
    categoria_estacion: cat_est,
    modificadores,
    grupos_modificadores: grupos,
    recetas: recetas.map((r) => ({ id: r.id, product_id: r.product_id, rendimiento: r.rendimiento, is_active: r.is_active })),
    estados,
    cuentas_abiertas: abiertas,
    lineas_abiertas: lineas as DomainRow[],
  };
}
