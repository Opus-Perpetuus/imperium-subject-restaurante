import { define_module, define_routes } from "@opus-perpetuus/imperium-core-kit";
import { snapshot, sync_ops, type OfflineOp } from "../domain/offline.ts";
import { rest_offline_tables } from "../tables.ts";

/** Modo sin conexión: copia local para el dispositivo y sincronización idempotente por lote. */
const routes = define_routes({
  "GET /rest-offline/snapshot": async (ctx) => ({ data: await snapshot(ctx.data, ctx.query.get("branch_id") ?? "") }),
  "POST /rest-offline/sync": async (ctx) => {
    const b = await ctx.body<{ device_id?: string; branch_id?: string; ops?: OfflineOp[] }>();
    return { data: await sync_ops(ctx.data, ctx.actor, String(b.device_id ?? ""), b.ops ?? [], b.branch_id ?? "") };
  },
  "GET /rest-offline/pendientes": async (ctx) => {
    const rows = (await ctx.data.findMany("rest_offline_op", { limit: 5000 })).filter((r) => r.estado === "error");
    return { data: rows, total_elementos: rows.length };
  },
});

export const offline_module = define_module({
  resource: "rest-offline",
  labels: { singular: "Operación sin conexión", plural: "Operaciones sin conexión", read: "Ver copia local y errores de sincronización", write: "Sincronizar operaciones sin conexión" },
  routes,
  tables: rest_offline_tables,
  pages: [],
  menu: [],
});
