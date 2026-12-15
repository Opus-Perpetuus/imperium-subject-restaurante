import { create_kirlet_test_context, type KirletServer } from "@opus-perpetuus/imperium-core-kit";
import { SUBJECT } from "./subject.ts";
import { set_menu_source, type MenuItem } from "./domain/menu.ts";
import { reset_rate_limits } from "./domain/api-keys.ts";
import { set_webhook_fetch } from "./domain/webhooks.ts";

export const MENU: MenuItem[] = [
  { id: "p_taco", name: "Tacos al pastor", description: "Orden de 5", price_cents: 8500, category: "Tacos", image: null, disponible: true },
  { id: "p_agua", name: "Agua de horchata", description: "", price_cents: 3000, category: "Bebidas", image: null, disponible: true },
  { id: "p_flan", name: "Flan", description: "", price_cents: 4500, category: "Postres", image: null, disponible: true },
];

export type Api = ReturnType<typeof make_api>;

export function make_api() {
  reset_rate_limits();
  set_menu_source(async () => MENU.filter((m) => m.disponible));
  set_webhook_fetch(null);
  const server: KirletServer = create_kirlet_test_context(SUBJECT);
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
