import { describe, expect, test } from "bun:test";
import { validate_kirlet_manifest } from "@opus-perpetuus/imperium-core-kit";
import { SUBJECT } from "./subject.ts";
import { make_api, seed_floor } from "./test-kit.ts";

/** Fallas del QA de Lupo al #497 (ticket Odoo #499, commit 4422907). */

type Node = { component?: string; props?: Record<string, unknown>; children?: Node[] };

function walk(node: Node | undefined, out: Node[] = []): Node[] {
  if (!node) return out;
  out.push(node);
  for (const c of node.children ?? []) walk(c, out);
  return out;
}

describe("bug 1 · las pantallas abren en el lanzador (pages[].leaf)", () => {
  const manifest = SUBJECT.manifest();
  const public_ids = new Set((manifest.public?.pages ?? []).map((p) => p.id));

  test("cada página del personal declara su hoja y el manifest sigue siendo válido", () => {
    const internas = manifest.pages.filter((p) => !public_ids.has(p.id));
    expect(internas.length).toBeGreaterThan(0);
    for (const p of internas) expect({ id: p.id, kind: p.leaf?.kind }).toEqual({ id: p.id, kind: "page" });
    const v = validate_kirlet_manifest(JSON.parse(JSON.stringify(manifest)));
    expect(v.ok ? [] : v.issues).toEqual([]);
  });

  test("cuenta, cocina, expeditor, todo-el-dia y Ajustes salen como hojas (lo que proyecta el registro del núcleo)", () => {
    // Igual que `project_registry_snapshot`: solo las páginas con `leaf` llegan a /api/registry/bootstrap.
    const segments = manifest.pages.filter((p) => p.leaf).map((p) => p.path);
    for (const s of ["cuenta", "cocina", "expeditor", "todo-el-dia", "rest-settings", "tomar-pedido", "plano"]) {
      expect(segments).toContain(s);
    }
    for (const p of manifest.pages.filter((x) => x.leaf)) {
      expect(p.leaf!.permission ?? p.permission).toMatch(/^subject\.restaurante\.[a-z][a-z0-9-]*\.read$/);
    }
  });

  test("cada entrada del menú apunta a una hoja (si no, el menú lleva a un 404)", () => {
    const leaves = new Set(manifest.pages.filter((p) => p.leaf).map((p) => p.id));
    const items = (manifest.menu ?? []).flatMap((m) => m.children ?? []);
    expect(items.length).toBeGreaterThan(0);
    for (const m of items) expect({ menu: m.id, hoja: leaves.has(String(m.pageId)) }).toEqual({ menu: m.id, hoja: true });
  });

  test("la app sirve la spec de cada hoja (el lanzador hace GET /pages/<id>)", async () => {
    const api = make_api();
    for (const p of manifest.pages.filter((x) => x.leaf)) {
      const r = await api.call("GET", `/pages/${p.id}`);
      expect({ id: p.id, status: r.status }).toEqual({ id: p.id, status: 200 });
    }
  });
});

describe("bug 2 · Ajustes guarda switches y números con Postgres (jsonb)", () => {
  test("el form completo de Ajustes se guarda (200) y se lee con su tipo", async () => {
    const api = make_api();
    const spec = await api.call("GET", "/pages/restaurante.rest-settings?grupo=pedidos_publicos");
    const form = walk(spec.json.page).find((n) => n.component === "nox.form")!;
    expect(form.props).toMatchObject({ method: "PUT", action: "api://rest-settings/values" });
    // Lo que manda el front: cada campo con su valor, y los cambios del usuario.
    const body: Record<string, unknown> = {};
    for (const n of walk(form)) if (n.props?.name) body[String(n.props.name)] = n.props.value;
    Object.assign(body, { qr_mesa_activo: true, api_limite_por_minuto: 100, cocina_usa_sistema: "ambos" });
    const r = await api.call("PUT", "/rest-settings/values", body);
    expect(r.status).toBe(200);
    expect(r.json.data).toMatchObject({ qr_mesa_activo: true, api_limite_por_minuto: 100, cocina_usa_sistema: "ambos", mesas_activas: true });
    const eff = (await api.call("GET", "/rest-settings/effective")).json.data;
    expect(eff.qr_mesa_activo).toBe(true);
    expect(eff.api_limite_por_minuto).toBe(100);
    expect(eff.propinas_sugeridas).toEqual([10, 15, 20]);
    // Y la pantalla vuelve a pintar el switch encendido.
    const again = await api.call("GET", "/pages/restaurante.rest-settings?grupo=pedidos_publicos");
    const sw = walk(again.json.page).find((n) => n.props?.name === "qr_mesa_activo")!;
    expect(sw.props!.value).toBe(true);
  });

  test("switch y número sueltos también (antes 500 con escritura parcial)", async () => {
    const api = make_api();
    expect((await api.call("PUT", "/rest-settings/values", { qr_mesa_activo: true })).status).toBe(200);
    expect((await api.call("PUT", "/rest-settings/values", { api_limite_por_minuto: 100 })).status).toBe(200);
    expect((await api.call("PUT", "/rest-settings/values", { qr_mesa_activo: false })).json.data.qr_mesa_activo).toBe(false);
    const list = (await api.call("GET", "/rest-settings/list")).json.data as Array<{ key: string; value: unknown }>;
    expect(list.find((r) => r.key === "api_limite_por_minuto")!.value).toBe(100);
    expect(list.find((r) => r.key === "qr_mesa_activo")!.value).toBe(false);
  });
});

describe("bug 3 · el form del menú QR manda t y qty_* en JSON", () => {
  test("los campos del form `restaurante-menu-form` mandados como JSON crean el pedido", async () => {
    const api = make_api();
    const floor = await seed_floor(api);
    await api.call("PUT", "/rest-settings/values", { values: { qr_mesa_activo: true } });
    const qr = (await api.call("POST", "/rest-qr-token/issue", { table_id: floor.t1.id, label: "Mesa 1" })).json.data.token;
    const spec = await api.call("GET", `/pages/restaurante.menu-publico?t=${encodeURIComponent(qr)}&tab=pedir`);
    expect(spec.status).toBe(200);
    const form = walk(spec.json.page).find((n) => n.props?.anchor === "restaurante-menu-form")!;
    expect(form).toBeTruthy();
    const names = walk(form).map((n) => n.props?.name).filter(Boolean).map(String);
    expect(names).toContain("t");
    expect(names).toContain("qty_p_taco");
    const body: Record<string, unknown> = {};
    for (const n of walk(form)) if (n.props?.name) body[String(n.props.name)] = n.props.value ?? "";
    Object.assign(body, { qty_p_taco: 2, qty_p_agua: "1", nombre: "Luz" });
    const r = await api.call("POST", "/public/pedidos", body);
    expect(r.json.error).toBeUndefined();
    expect(r.status).toBe(201);
    expect(r.json.data.total_cents).toBe(2 * 8500 + 3000);
  });

  test("JSON con t pero sin platillos: el QR sí se reconoce (sin_items, no qr_requerido)", async () => {
    const api = make_api();
    const floor = await seed_floor(api);
    await api.call("PUT", "/rest-settings/values", { values: { qr_mesa_activo: true } });
    const qr = (await api.call("POST", "/rest-qr-token/issue", { table_id: floor.t1.id })).json.data.token;
    const r = await api.call("POST", "/public/pedidos", { t: qr, qty_p_taco: "0" });
    expect(r.json.error).toBe("sin_items");
  });
});
