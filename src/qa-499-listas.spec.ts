import { describe, expect, test } from "bun:test";
import { SUBJECT } from "./subject.ts";
import { make_api, seed_floor } from "./test-kit.ts";

/**
 * Re-QA de Lupo al #499 (5fe42c3): las listas salían vacías. El lanzador resuelve
 * `api://<ruta>` como `/api/m/subject-restaurante/<ruta>`; las fuentes seguían en forma
 * absoluta (`api://m/subject-restaurante/…`) y quedaban con el prefijo duplicado → 404.
 */

type Ref = { page: string; key: string; ref: string; shell: boolean };

/** Toda cadena `api://…` de la spec, con su llave y si está dentro de un `nox.feature-shell`. */
function api_refs(node: unknown, page: string, shell = false, key = "", out: Ref[] = []): Ref[] {
  if (typeof node === "string") {
    if (node.startsWith("api://")) out.push({ page, key, ref: node, shell });
  } else if (Array.isArray(node)) {
    for (const n of node) api_refs(n, page, shell, key, out);
  } else if (node && typeof node === "object") {
    const inside = shell || (node as { component?: string }).component === "nox.feature-shell";
    for (const [k, v] of Object.entries(node)) api_refs(v, page, inside, k, out);
  }
  return out;
}

async function all_refs() {
  const api = make_api();
  const floor = await seed_floor(api);
  const check = (await api.call("POST", "/rest-check/open", { table_id: floor.t1.id })).json.data;
  const refs: Ref[] = [];
  for (const p of SUBJECT.manifest().pages) {
    for (const q of p.id === "restaurante.cuenta" ? ["", `?id=${check.id}`] : [""]) {
      const r = await api.call("GET", `/pages/${p.id}${q}`);
      if (r.status === 200) api_refs(r.json.page, p.id, false, "", refs);
    }
  }
  return { api, refs };
}

/** Ruta que recibe la app: el lanzador antepone `/api/m/subject-restaurante` en un nox.page; el feature-shell va absoluto. */
const app_path = (r: Ref) => "/" + r.ref.slice("api://".length).replace(/^m\/subject-restaurante\//, "");

describe("re-QA #499 · fuentes de las listas según quién las pinta", () => {
  test("dentro de un nox.page (view-list, botones, formularios) nada va en forma absoluta api://m/…", async () => {
    const { refs } = await all_refs();
    const page_refs = refs.filter((r) => !r.shell);
    expect(page_refs.map((r) => r.ref)).toContain("api://rest-comanda/cuentas");
    expect(page_refs.filter((r) => r.ref.startsWith("api://m/"))).toEqual([]);
  });

  test("el feature-shell sigue absoluto (el lanzador arma su CRUD con api://m/subject-restaurante/…)", async () => {
    const { refs } = await all_refs();
    const lists = refs.filter((r) => r.shell && r.key === "list");
    expect(lists.length).toBeGreaterThan(10);
    expect(lists.filter((r) => !r.ref.startsWith("api://m/subject-restaurante/"))).toEqual([]);
  });

  test("cada fuente de lista u opciones responde 200 en la app con la ruta que arma el lanzador", async () => {
    const { api, refs } = await all_refs();
    const sources = refs.filter((r) => ["source", "list", "optionsSource"].includes(r.key) && !r.ref.includes(":id") && !r.ref.startsWith("api://general-option-list-control/"));
    expect(sources.map((s) => s.ref)).toContain("api://rest-comanda/kds/todo-el-dia");
    const bad: string[] = [];
    for (const s of sources) {
      const r = await api.call("GET", app_path(s));
      if (r.status !== 200) bad.push(`${s.page} ${s.key} ${s.ref} → ${r.status}`);
    }
    expect(bad).toEqual([]);
  });
});

describe("re-QA #499 · menú QR desde el navegador (GET /public/menu-qr)", () => {
  async function setup() {
    const api = make_api();
    const floor = await seed_floor(api);
    await api.call("PUT", "/rest-settings/values", { values: { qr_mesa_activo: true } });
    const qr = (await api.call("POST", "/rest-qr-token/issue", { table_id: floor.t1.id, label: "Mesa 1" })).json.data.token as string;
    return { api, qr };
  }
  const form_post = (api: any, path: string, fields: Record<string, string>) =>
    api.call("POST", path, new URLSearchParams(fields).toString(), { "content-type": "application/x-www-form-urlencoded" });

  test("sin sesión sirve el form HTML que hace POST a pedidos, y el pedido llega a la bandeja", async () => {
    const { api, qr } = await setup();
    const r = await api.call("GET", `/public/menu-qr?t=${encodeURIComponent(qr)}`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/html");
    const html = String(r.json);
    expect(html).toContain('id="restaurante-menu-qr-form"');
    expect(html).toContain('action="pedidos?respuesta=html"');
    expect(html).toContain('name="qty_p_taco"');
    expect(html).toContain("Mesa 1");
    const sent = await form_post(api, "/public/pedidos?respuesta=html", { t: qr, qty_p_taco: "2", qty_p_agua: "1", nombre: "Luz <b>" });
    expect(sent.status).toBe(201);
    expect(String(sent.json)).toContain('id="restaurante-menu-qr-ok"');
    const inbox = (await api.call("GET", "/rest-public-order")).json.data as Array<{ total_cents: number }>;
    expect(inbox.length).toBe(1);
    expect(inbox[0]!.total_cents).toBe(2 * 8500 + 3000);
  });

  test("QR inválido: 401 en HTML; sin platillos: el error sale en HTML; el JSON de la API no cambia", async () => {
    const { api, qr } = await setup();
    const bad = await api.call("GET", "/public/menu-qr?t=falso");
    expect(bad.status).toBe(401);
    expect(String(bad.json)).toContain("restaurante-menu-qr-error");
    const empty = await form_post(api, "/public/pedidos?respuesta=html", { t: qr, qty_p_taco: "0" });
    expect(empty.status).toBeGreaterThanOrEqual(400);
    expect(String(empty.json)).toContain("restaurante-menu-qr-error");
    const json = await form_post(api, "/public/pedidos", { t: qr, qty_p_taco: "1" });
    expect(json.status).toBe(201);
    expect(json.json.data.folio).toBeTruthy();
  });

  test("con el QR apagado en Ajustes responde 403 y no muestra el form", async () => {
    const { api, qr } = await setup();
    await api.call("PUT", "/rest-settings/values", { values: { qr_mesa_activo: false } });
    const r = await api.call("GET", `/public/menu-qr?t=${encodeURIComponent(qr)}`);
    expect(r.status).toBe(403);
    expect(String(r.json)).not.toContain("restaurante-menu-qr-form");
  });
});
