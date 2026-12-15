import type { KirletManifestLeaf, KirletModuleDef } from "@opus-perpetuus/imperium-core-kit";

/**
 * Hoja del lanzador (`pages[].leaf`) de cada página del personal.
 *
 * El registro del núcleo solo publica rutas `/internal/<path>` para las páginas
 * que declaran `leaf` (`project_registry_snapshot`); sin ella, Cuentas abiertas,
 * Cocina, Expeditor, Todo el día, Ajustes, etc. daban 404 en el front (#499).
 * Todas son `kind: "page"`: el lanzador pide la spec a la app
 * (`GET /m/subject-restaurante/pages/<id>`) y la pinta.
 * El menú público por QR (`public_access`) no es del menú interno y no lleva hoja.
 */
const ICONS: Record<string, string> = {
  "restaurante.plano": "grid-3x3",
  "restaurante.menu-tactil": "hand-index",
  "restaurante.cuenta": "receipt",
  "restaurante.kds": "fire",
  "restaurante.expeditor": "bell",
  "restaurante.todo-el-dia": "list-check",
  "restaurante.rest-settings": "sliders",
};

export function page_leaf(page_id: string): KirletManifestLeaf {
  const leaf: KirletManifestLeaf = { kind: "page" };
  if (ICONS[page_id]) leaf.icon = ICONS[page_id];
  return leaf;
}

/** Pone su hoja a cada página interna, sin pisar una declarada a mano. */
export function con_hojas(modules: KirletModuleDef[]): KirletModuleDef[] {
  return modules.map((mod) =>
    mod.pages?.length
      ? { ...mod, pages: mod.pages.map((page) => (page.leaf || page.public_access ? page : { ...page, leaf: page_leaf(page.id) })) }
      : mod,
  );
}
