import { build_feature_shell_page, define_module, define_routes, type NoxUiNode } from "@opus-perpetuus/imperium-core-kit";
import { DEFAULT_STATUS_DEFS } from "../domain/statuses.ts";
import {
  PROFILES,
  SETTINGS_SPEC,
  SettingError,
  apply_profile,
  decode_setting_value,
  effective_settings,
  save_settings,
  type SettingSpec,
} from "../domain/settings.ts";
import { rest_settings_tables } from "../tables.ts";
import { API, SLUG, SUBJECT_ID, crud_module, opt } from "./helpers.kit.ts";

/** Convierte lo que manda un formulario («true», «60») al tipo del ajuste. */
function coerce(spec: SettingSpec, v: unknown): unknown {
  if (spec.kind === "bool" && typeof v === "string") return v === "true" || v === "1" || v === "on";
  if (spec.kind === "int" && typeof v === "string" && v.trim() !== "") return Number(v);
  if (spec.kind === "list" && typeof v === "string") return v.split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));
  return v;
}

const settings_routes = define_routes({
  "GET /rest-settings/spec": async () => ({
    data: {
      ajustes: Object.entries(SETTINGS_SPEC).map(([key, s]) => ({ key, ...(s as SettingSpec) })),
      perfiles: Object.entries(PROFILES).map(([id, p]) => ({ id, label: p.label, values: p.values })),
      estados: DEFAULT_STATUS_DEFS,
    },
  }),
  "GET /rest-settings/effective": async (ctx) => ({ data: await effective_settings(ctx.data, ctx.query.get("branch_id") ?? "") }),
  "PUT /rest-settings/values": async (ctx) => {
    const body = await ctx.body<{ branch_id?: string; values?: Record<string, unknown> } & Record<string, unknown>>();
    const branch_id = String(body.branch_id ?? "");
    const raw = body.values ?? Object.fromEntries(Object.entries(body).filter(([k]) => k in SETTINGS_SPEC));
    try {
      const values: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(raw)) {
        const spec = (SETTINGS_SPEC as Record<string, SettingSpec>)[k];
        values[k] = spec ? coerce(spec, v) : v;
      }
      await save_settings(ctx.data, branch_id, values, ctx.actor);
    } catch (e) {
      if (e instanceof SettingError) return ctx.fail("ajuste_invalido", e.message, 400, { ajuste: e.key });
      throw e;
    }
    return { data: await effective_settings(ctx.data, branch_id) };
  },
  "POST /rest-settings/apply-profile": async (ctx) => {
    const body = await ctx.body<{ branch_id?: string; profile?: string }>();
    try {
      await apply_profile(ctx.data, String(body.branch_id ?? ""), String(body.profile ?? ""), ctx.actor);
    } catch (e) {
      if (e instanceof SettingError) return ctx.fail("perfil_invalido", e.message, 400);
      throw e;
    }
    return { data: await effective_settings(ctx.data, String(body.branch_id ?? "")) };
  },
  "GET /rest-settings/list": async (ctx) => {
    const rows = await ctx.data.findMany("rest_settings", { limit: 1000 });
    const visible = rows
      .filter((r) => !String(r.key).startsWith("_secret_"))
      .map((r) => ({ ...r, value: decode_setting_value(String(r.key), r.value) }));
    return { data: visible, total_elementos: visible.length };
  },
});

function settings_field(key: string, spec: SettingSpec, value: unknown): NoxUiNode {
  const base = { name: key, label: spec.label, anchor: `field-${key}` };
  if (spec.kind === "bool") return { component: "nox.input-switch", props: { ...base, value: value === true } } as NoxUiNode;
  if (spec.kind === "enum") {
    return { component: "nox.input-menu", props: { ...base, value: String(value), options: spec.options!.map((o) => opt(o, o.replace(/_/g, " "))) } } as NoxUiNode;
  }
  if (spec.kind === "int") return { component: "nox.input-number", props: { ...base, value: Number(value), min: spec.min, max: spec.max } } as NoxUiNode;
  return { component: "nox.input-text", props: { ...base, value: Array.isArray(value) ? value.join(", ") : String(value ?? "") } } as NoxUiNode;
}

const GROUPS: Record<string, string> = {
  operacion: "Operación",
  cocina: "Cocina e impresión",
  cobro: "Cobro",
  pedidos_publicos: "Pedidos por QR, para llevar, domicilio y API",
  integraciones: "Integraciones",
};

const PERFILES = "perfiles";

/**
 * «Modos de operación» (UX v2 #512): una pestaña por grupo (nox.tabs) y una tarjeta con el form de ese
 * grupo, en vez de un form larguísimo. «Perfiles» aplica un perfil de fábrica de un toque.
 */
export async function build_ajustes_page(grupo_raw: string, data: import("@opus-perpetuus/imperium-core-kit").KirletDataClient) {
  const grupo = grupo_raw === PERFILES || grupo_raw in GROUPS ? grupo_raw : "operacion";
  const values = await effective_settings(data, "");
  const specs = Object.entries(SETTINGS_SPEC) as Array<[string, SettingSpec]>;
  const tab_items = [
    ...Object.entries(GROUPS).map(([g, label]) => ({ id: g, label, href: `/internal/rest-settings?grupo=${g}`, active: g === grupo, count: specs.filter(([, s]) => s.group === g).length })),
    { id: PERFILES, label: "Perfiles", href: `/internal/rest-settings?grupo=${PERFILES}`, active: grupo === PERFILES },
  ];
  const card = (title: string, children: NoxUiNode[]): NoxUiNode => ({ component: "nox.card", props: { title, anchor: "restaurante-ajustes-grupo" }, text: title, children }) as NoxUiNode;
  let body: NoxUiNode;
  if (grupo === PERFILES) {
    body = card("Perfiles de fábrica", [
      { component: "nox.markdown-view", props: { content: "Aplica de un toque los ajustes típicos de un tipo de negocio. Después puedes afinar cada pestaña." } } as NoxUiNode,
      {
        component: "nox.form",
        props: { method: "POST", action: "api://rest-settings/apply-profile", anchor: "restaurante-ajustes-perfil", confirm: "¿Aplicar este perfil? Cambia varios ajustes a la vez." },
        children: [
          { component: "nox.input-menu", props: { name: "profile", label: "Perfil", anchor: "field-profile", required: true, options: Object.entries(PROFILES).map(([id, p]) => opt(id, p.label)) } } as NoxUiNode,
          { component: "nox.button", props: { text: "Aplicar perfil", anchor: "restaurante-ajustes-perfil-enviar" }, text: "Aplicar perfil" } as NoxUiNode,
        ],
      } as NoxUiNode,
    ]);
  } else {
    const fields = specs.filter(([, s]) => s.group === grupo).map(([key, s]) => settings_field(key, s, (values as Record<string, unknown>)[key]));
    fields.push({ component: "nox.button", props: { text: "Guardar", anchor: "restaurante-ajustes-guardar" }, text: "Guardar" } as NoxUiNode);
    body = card(GROUPS[grupo]!, [{ component: "nox.form", props: { method: "PUT", action: "api://rest-settings/values", anchor: "restaurante-ajustes" }, children: fields } as NoxUiNode]);
  }
  return {
    id: "restaurante.rest-settings",
    owner: SUBJECT_ID,
    title: "Modos de operación",
    page: {
      component: "nox.page",
      props: { title: "Modos de operación", subtitle: "Restaurante · se cambian sin tocar código" },
      children: [{ component: "nox.tabs", props: { label: "Grupos de ajustes", anchor: "restaurante-ajustes-grupos", items: tab_items } } as NoxUiNode, body],
    },
  };
}

export const settings_module = define_module({
  resource: "rest-settings",
  labels: { singular: "Ajuste", plural: "Modos de operación", read: "Ver modos de operación", write: "Editar modos de operación" },
  routes: settings_routes,
  tables: rest_settings_tables.filter((t) => t.name === "rest_settings"),
  pages: [
    {
      id: "restaurante.rest-settings",
      path: "rest-settings",
      permission: `subject.${SLUG}.rest-settings.read`,
      build: async ({ url, data }) => build_ajustes_page(url?.searchParams.get("grupo") ?? "", data),
    },
  ],
});

export const status_def_module = crud_module({
  resource: "rest-status-def",
  table: rest_settings_tables.find((t) => t.name === "rest_status_def")!,
  singular: "Estado",
  plural: "Estados",
  subtitle: "Nombres, colores e íconos de los estados de cuenta, servicio y línea",
  id_prefix: "rsts",
  default_sort: "orden:asc",
  columns: [
    { key: "tipo", label: "Tipo", sortable: true, priority: 1 },
    { key: "clave", label: "Clave", sortable: true, priority: 1 },
    { key: "nombre", label: "Nombre", sortable: true, priority: 1 },
    { key: "color", label: "Color", priority: 2 },
    { key: "icono", label: "Ícono", priority: 3 },
    { key: "activo", label: "Activo", sortable: true, priority: 2 },
  ],
  form: [
    { name: "tipo", component: "input-menu", label: "Tipo", required: true, options: [opt("cuenta", "Cuenta"), opt("servicio", "Servicio"), opt("linea", "Línea")] },
    { name: "clave", component: "input-text", label: "Clave", required: true, help: "Una de las claves de fábrica del tipo (ocupada, por_cobrar…)." },
    { name: "nombre", component: "input-text", label: "Nombre", required: true },
    { name: "color", component: "input-color", label: "Color" },
    { name: "icono", component: "input-text", label: "Ícono" },
    { name: "orden", component: "input-number", label: "Orden" },
    { name: "activo", component: "input-switch", label: "Visible" },
    { name: "branch_id", component: "input-text", label: "Sucursal (vacío = todo el negocio)" },
  ],
});
