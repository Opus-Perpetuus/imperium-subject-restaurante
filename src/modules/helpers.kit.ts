import {
  build_feature_shell_page,
  define_crud,
  define_module,
  define_routes,
  type CrudFieldSpec,
  type DomainRow,
  type FeatureShellColumnDescriptor,
  type FeatureShellFieldDescriptor,
  type FeatureShellHeaderActionDescriptor,
  type KirletColumnDecl,
  type KirletCtx,
  type KirletMenuDecl,
  type KirletRouteTable,
  type KirletTableDecl,
} from "@opus-perpetuus/imperium-core-kit";

/** Piezas comunes de los módulos de Restaurante. */

export const SUBJECT_ID = "subject-restaurante";
/**
 * Forma absoluta, solo para `nox.feature-shell` (data.*, optionsSource de su form, headerActions):
 * el lanzador la usa tal cual bajo `/api/`. Dentro de un `nox.page` (view-list `source`, acciones
 * de botones y formularios) va relativa (`api://rest-comanda/…`): el lanzador antepone
 * `/api/m/subject-restaurante` y con la absoluta el prefijo sale duplicado → 404 (listas vacías, #499).
 */
export const API = `api://m/${SUBJECT_ID}`;
export const SLUG = "restaurante";

const SKIP = new Set(["id", "created_at", "updated_at", "created_by", "updated_by", "feature_map_test"]);

/** Campos escribibles del CRUD derivados de las columnas de la tabla (una sola fuente de verdad). */
export function fields_of(decl: KirletTableDecl, overrides: Record<string, CrudFieldSpec> = {}, readonly: string[] = []): Record<string, CrudFieldSpec> {
  const out: Record<string, CrudFieldSpec> = {};
  for (const c of decl.columns as KirletColumnDecl[]) {
    if (SKIP.has(c.name)) continue;
    const type = c.type === "text" ? "string" : c.type === "boolean" ? "boolean" : c.type === "json" ? "json" : "number";
    out[c.name] = {
      type,
      ...(c.notNull && c.default === undefined ? { required: true } : {}),
      ...(readonly.includes(c.name) ? { create: false, update: false } : {}),
      ...(type === "string" && /(^name$|^nombre$|^folio$|^label$|^key$|^clave$)/.test(c.name) ? { search: true } : {}),
    };
  }
  return { ...out, ...overrides };
}

export type CrudModuleOptions = {
  resource: string;
  table: KirletTableDecl;
  tables?: KirletTableDecl[];
  singular: string;
  plural: string;
  subtitle?: string;
  id_prefix: string;
  /** Rutas propias; van ANTES del CRUD para que `/recurso/<acción>` no caiga en `/:id`. */
  routes?: KirletRouteTable;
  field_overrides?: Record<string, CrudFieldSpec>;
  readonly_fields?: string[];
  soft_delete_field?: string;
  default_sort?: string;
  columns: FeatureShellColumnDescriptor[];
  form: FeatureShellFieldDescriptor[];
  header_actions?: Partial<Record<"list" | "detail" | "edit" | "new", FeatureShellHeaderActionDescriptor[]>>;
  /** Sin formulario de alta/edición (solo lista y detalle). */
  list_only?: boolean;
  /** `false`: sin CRUD genérico (el recurso solo expone `routes`; el estado cambia por acciones con reglas). */
  crud?: boolean;
  menu?: KirletMenuDecl[];
  secret_fields?: string[];
  order?: number;
};

export function stamp_actor(ctx: KirletCtx, row: DomainRow): DomainRow {
  return { ...row, created_by: ctx.actor, updated_by: ctx.actor };
}

export function crud_module(o: CrudModuleOptions) {
  const fields = fields_of(o.table, o.field_overrides, o.readonly_fields);
  for (const s of o.secret_fields ?? []) fields[s] = { ...fields[s], secret: true };
  const page_id = `restaurante.${o.resource}`;
  const crud = o.crud === false ? [] : define_crud({
    resource: o.resource,
    table: o.table.name,
    soft_delete: Boolean(o.soft_delete_field),
    ...(o.soft_delete_field ? { soft_delete_field: o.soft_delete_field } : {}),
    history: true,
    default_sort: o.default_sort ?? "created_at:desc",
    id_prefix: o.id_prefix,
    fields,
    hooks: {
      before_create: (ctx, row) => stamp_actor(ctx, row),
      before_update: (ctx, _id, patch) => ({ ...patch, updated_by: ctx.actor }),
    },
  });
  return define_module({
    resource: o.resource,
    labels: { singular: o.singular, plural: o.plural, read: `Ver ${o.plural}`, write: `Editar ${o.plural}` },
    routes: [...(o.routes ?? []), ...crud],
    tables: o.tables ?? [o.table],
    pages: [
      {
        id: page_id,
        path: o.resource,
        permission: `subject.${SLUG}.${o.resource}.read`,
        build: () =>
          build_feature_shell_page({
            id: page_id,
            owner: SUBJECT_ID,
            title: o.plural,
            props: {
              basePath: o.resource,
              idKey: "id",
              nameKey: "name",
              view: {
                title: o.plural,
                subtitle: o.subtitle ?? `Restaurante · ${o.plural}`,
                pluralLabel: o.plural.toLowerCase(),
                singularLabel: o.singular.toLowerCase(),
                emptyTitle: "Sin registros",
                emptyDescription: `Todavía no hay ${o.plural.toLowerCase()}`,
              },
              data: {
                list: `${API}/${o.resource}`,
                record: `${API}/${o.resource}/:id`,
                ...(o.list_only
                  ? {}
                  : {
                      create: { method: "POST" as const, action: `${API}/${o.resource}` },
                      update: { method: "PATCH" as const, action: `${API}/${o.resource}/:id` },
                      delete: { method: "DELETE" as const, action: `${API}/${o.resource}/:id` },
                    }),
              },
              table: { columns: o.columns, fillHeight: true, serverQuery: true, mobileCards: true },
              ...(o.list_only ? {} : { form: { fields: o.form } }),
              ...(o.header_actions ? { headerActions: o.header_actions } : {}),
            },
          }),
      },
    ],
    menu: o.menu,
  });
}

/** Solo lectura: lista paginada y detalle (bitácora, impresiones…). */
export function readonly_routes(resource: string, table: string, sort = "created_at:desc", search: string[] = []): KirletRouteTable {
  return define_routes({
    [`GET /${resource}`]: async (ctx) => {
      const lq = ctx.list_query();
      const where: Record<string, string> = {};
      for (const [k, v] of ctx.query.entries()) if (/^(check_id|line_id|accion|usuario)$/.test(k) && v) where[k] = v;
      const [field, dir] = sort.split(":") as [string, "asc" | "desc"];
      const opts = { where, orderBy: { [field]: dir }, limit: lq.take, offset: lq.skip, ...(lq.q && search.length ? { search: { fields: search, q: lq.q } } : {}) };
      const data = await ctx.data.findMany(table, opts);
      const total = await ctx.data.count(table, where, opts.search);
      return { data, total_elementos: total, message: "Ruta encontrada" };
    },
    [`GET /${resource}/:id`]: async (ctx) => {
      const row = await ctx.data.findOne(table, { id: ctx.params.id! });
      return row ? { data: row } : ctx.not_found();
    },
  });
}

export function opt(value: string, label: string) {
  return { value, label };
}
