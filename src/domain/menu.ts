import { call_subject, type KirletDataClient } from "@opus-perpetuus/imperium-core-kit";

/** Menú = los productos de Almacén (no hay catálogo aparte, plan §3). */
export type MenuItem = {
  id: string;
  name: string;
  description: string;
  price_cents: number;
  category: string;
  image: string | null;
  disponible: boolean;
};

export type MenuSource = (branch_id: string) => Promise<MenuItem[]>;

export const ALMACEN = "subject-almacen";

/** `costoVenta` está en pesos; la categoría es la primera etiqueta del producto. */
export function item_from_product(p: Record<string, unknown>): MenuItem {
  const tags = String(p.etiquetas ?? "")
    .split(/[,;|]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const price = Number(p.costoVenta ?? 0);
  return {
    id: String(p.id ?? p._id),
    name: String(p.name ?? ""),
    description: String(p.descripcion ?? p.description ?? ""),
    price_cents: Number.isFinite(price) ? Math.round(price * 100) : 0,
    category: tags[0] ?? "Menú",
    image: p.image ? String(p.image) : null,
    disponible: p.is_active !== false && p.puedoVenderlo !== false,
  };
}

async function from_almacen(): Promise<MenuItem[]> {
  const rows = await call_subject<Array<Record<string, unknown>>>(ALMACEN, "GET /products", { query: { take: "500" } });
  return (Array.isArray(rows) ? rows : []).map(item_from_product).filter((i) => i.name);
}

let source: MenuSource = () => from_almacen();

/** Pruebas y despliegues con otro origen de productos. */
export function set_menu_source(fn: MenuSource | null): void {
  source = fn ?? (() => from_almacen());
}

export async function load_menu(branch_id: string): Promise<MenuItem[]> {
  return (await source(branch_id)).filter((i) => i.disponible && i.price_cents >= 0);
}

/** Estación de un producto: la del producto, si no la de su categoría, si no ninguna. */
export async function station_for(data: KirletDataClient, branch_id: string, item: Pick<MenuItem, "id" | "category">): Promise<string | null> {
  const rows = await data.findMany("rest_category_station", { limit: 2000 });
  const mine = rows.filter((r) => !r.branch_id || String(r.branch_id) === branch_id);
  const by_product = mine.find((r) => r.product_id && String(r.product_id) === item.id);
  if (by_product) return String(by_product.station_id);
  const by_cat = mine.find((r) => r.category && String(r.category).toLowerCase() === item.category.toLowerCase());
  return by_cat ? String(by_cat.station_id) : null;
}
