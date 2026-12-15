import {
  MemoryKirletDataClient,
  create_kirlet_test_context,
  type DomainRow,
  type KirletSchemaBundle,
  type KirletServer,
  type WhereClause,
} from "@opus-perpetuus/imperium-core-kit";
import { SUBJECT } from "./subject.ts";
import { set_menu_source, type MenuItem } from "./domain/menu.ts";
import { reset_rate_limits } from "./domain/api-keys.ts";
import { set_webhook_fetch } from "./domain/webhooks.ts";

export const MENU: MenuItem[] = [
  { id: "p_taco", name: "Tacos al pastor", description: "Orden de 5", price_cents: 8500, category: "Tacos", image: null, disponible: true },
  { id: "p_agua", name: "Agua de horchata", description: "", price_cents: 3000, category: "Bebidas", image: null, disponible: true },
  { id: "p_flan", name: "Flan", description: "", price_cents: 4500, category: "Postres", image: null, disponible: true },
];

/**
 * Memoria con la regla que pone Postgres a las columnas `json` (jsonb): el núcleo
 * manda los parámetros con Bun.SQL, que codifica textos, listas y objetos pero
 * manda los booleanos y números con su tipo, y Postgres responde
 * «column … is of type jsonb but expression is of type boolean». Sin esto las
 * pruebas en memoria pasaban y Ajustes daba 500 en el servidor (#499).
 */
export class PgJsonbStrictDataClient extends MemoryKirletDataClient {
  private readonly json_cols = new Map<string, Set<string>>();

  constructor(schema: KirletSchemaBundle) {
    super(schema);
    for (const t of schema.tables) {
      const cols = t.columns.filter((c) => c.type === "json" || (c.type as string) === "jsonb").map((c) => c.name);
      if (cols.length) this.json_cols.set(t.name, new Set(cols));
    }
  }

  private check(table: string, row: DomainRow): void {
    for (const col of this.json_cols.get(table) ?? []) {
      const v = row[col];
      if (typeof v === "boolean" || typeof v === "number" || typeof v === "bigint") {
        const pg = typeof v === "boolean" ? "boolean" : "integer";
        throw new Error(`PostgresError: column "${col}" is of type jsonb but expression is of type ${pg} (${table})`);
      }
    }
  }

  override async insert(table: string, row: DomainRow): Promise<DomainRow> {
    this.check(table, row);
    return super.insert(table, row);
  }

  override async update(table: string, where: WhereClause, patch: DomainRow): Promise<DomainRow | null> {
    this.check(table, patch);
    return super.update(table, where, patch);
  }
}

export type Api = ReturnType<typeof make_api>;

export function make_api() {
  reset_rate_limits();
  set_menu_source(async () => MENU.filter((m) => m.disponible));
  set_webhook_fetch(null);
  const server: KirletServer = create_kirlet_test_context(SUBJECT, { data: new PgJsonbStrictDataClient(SUBJECT.schema()) });
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await server.fetch(
      new Request(`http://t${path}`, {
        method,
        headers: { "content-type": "application/json", ...headers },
        body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
      }),
    );
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json, headers: res.headers };
  };
  return { server, call, data: server.data };
}

export async function seed_floor(api: Api) {
  const area = (await api.call("POST", "/rest-area", { name: "Salón" })).json.data;
  const t1 = (await api.call("POST", "/rest-table", { name: "1", area_id: area.id, capacity: 4 })).json.data;
  const t2 = (await api.call("POST", "/rest-table", { name: "2", area_id: area.id, capacity: 2 })).json.data;
  const t3 = (await api.call("POST", "/rest-table", { name: "3", area_id: area.id, capacity: 6 })).json.data;
  return { area, t1, t2, t3 };
}
