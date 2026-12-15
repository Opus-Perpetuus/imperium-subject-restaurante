import { define_subject } from "@opus-perpetuus/imperium-core-kit";
import pkg from "../package.json" with { type: "json" };
import { table_module } from "./modules/rest-table/rest-table.routes.ts";
import { area_module } from "./modules/rest-area/rest-area.routes.ts";
import { check_module } from "./modules/rest-check/rest-check.routes.ts";
import { line_module } from "./modules/rest-check-line/rest-check-line.routes.ts";
import { modifier_group_module } from "./modules/rest-modifier-group/rest-modifier-group.routes.ts";
import { modifier_module } from "./modules/rest-modifier/rest-modifier.routes.ts";
import { station_module } from "./modules/rest-station/rest-station.routes.ts";
import { category_station_module } from "./modules/rest-category-station/rest-category-station.routes.ts";
import { recipe_module } from "./modules/rest-recipe/rest-recipe.routes.ts";
import { recipe_line_module } from "./modules/rest-recipe-line/rest-recipe-line.routes.ts";
import { payment_module } from "./modules/rest-payment/rest-payment.routes.ts";
import { print_log_module } from "./modules/rest-print-log/rest-print-log.routes.ts";
import { audit_module } from "./modules/rest-audit-log/rest-audit-log.routes.ts";
import { settings_module } from "./modules/rest-settings/rest-settings.routes.ts";
import { status_def_module } from "./modules/rest-status-def/rest-status-def.routes.ts";
import { inbox_module } from "./modules/rest-public-order/rest-public-order.routes.ts";
import { qr_module } from "./modules/rest-qr-token/rest-qr-token.routes.ts";
import { api_key_module } from "./modules/rest-api-key/rest-api-key.routes.ts";
import { webhook_module } from "./modules/rest-webhook/rest-webhook.routes.ts";
import { public_module } from "./modules/public/public.routes.ts";
import { impresion_module } from "./modules/rest-impresion/rest-impresion.routes.ts";
import { offline_module } from "./modules/rest-offline/rest-offline.routes.ts";
import { comanda_module } from "./modules/rest-comanda/rest-comanda.routes.ts";
import { cobro_module } from "./modules/rest-cobro/rest-cobro.routes.ts";
import { price_list_module } from "./modules/rest-price-list/rest-price-list.routes.ts";
import { price_list_item_module } from "./modules/rest-price-list-item/rest-price-list-item.routes.ts";
import { branch_menu_module, branch_module, customer_module, reservation_module } from "./modules/fase23.defs.ts";
import { barrer_no_llegadas } from "./domain/reservas.ts";
import { waste_module } from "./modules/rest-merma/rest-merma.routes.ts";
import { stock_module } from "./modules/rest-inventario/rest-inventario.routes.ts";
import { import_module } from "./modules/rest-importar/rest-importar.routes.ts";
import { whatsapp_module } from "./modules/rest-whatsapp/rest-whatsapp.routes.ts";
import { aggregator_module } from "./modules/rest-agregador/rest-agregador.routes.ts";
import { seed_demo } from "./seed.ts";
import { con_hojas } from "./page-leaves.ts";
import { retry_due_deliveries } from "./domain/webhooks.ts";

// Logo Coronium de Restaurante (sin contenedor, viewBox 64): mismo glifo que
// subject:restaurante del kit (vendor/kit/src/icons/subject-logo-glyphs.json).
export const RESTAURANTE_ICON = {
  label: "Restaurante",
  paths: [
    {
      d: "M43.29 8.8L41.62 11.64L35.08 27.84L35.01 28.35L35.18 28.82L35.57 29.16L36.26 29.45L35.77 30.21L31.16 41.62L27.75 33.19L28.33 32.78L28.76 32.36L29.12 31.9L29.55 31.12L29.73 30.56L29.88 29.69L29.9 29.1L29.76 28.22L24.79 15.83L24.55 15.43L24.18 15.13L23.74 14.95L23.26 14.93L22.9 15.03L22.57 15.22L22.24 15.56L22.04 15.99L21.99 16.46L22.09 16.92L24.79 23.6L23.76 23.74L22.91 24.03L20.33 17.63L19.95 17.1L19.37 16.77L18.7 16.75L18.1 17.02L17.73 17.45L17.55 17.98L17.6 18.64L20.22 25.14L19.41 25.49L18.57 26.12L15.88 19.44L15.62 19.04L15.34 18.78L15.01 18.61L14.63 18.54L14.25 18.55L13.89 18.68L13.57 18.88L13.31 19.16L13.15 19.5L13.07 20.07L13.17 20.53L18.21 32.89L18.72 33.61L19.13 34.04L19.84 34.56L20.37 34.82L21.22 35.08L21.8 35.17L22.39 35.18L23.1 35.07L28.46 48.32L26.14 54.06L25.96 54.86L26.05 55.67L26.39 56.41L26.95 56.99L27.68 57.37L28.32 57.5L28.82 57.48L29.44 57.3L29.87 57.07L30.25 56.75L30.56 56.36L31.16 55.01L31.6 56.09L31.96 56.63L32.59 57.15L33.34 57.44L34.16 57.48L34.94 57.26L35.61 56.78L36.1 56.12L36.34 55.34L36.35 54.86L36.28 54.37L33.86 48.32L40.42 32.09L40.6 31.2L41.31 31.48L41.71 31.51L42.19 31.34L42.52 30.96L50.93 10.14L50.79 8.09L50.7 7.79L50.43 7.46L49.97 7.24L46.21 6.5L45.81 6.5L45.34 6.72L43.29 8.8Z",
      paint: "fill" as const,
    },
  ],
};

export const SUBJECT = define_subject({
  id: "SUBJECT-restaurante",
  name: "Restaurante",
  version: pkg.version,
  image: `ghcr.io/opus-perpetuus/subject-restaurante:${pkg.version}`,
  compat: { nox: ">=13.83.0", kit: "^13.0.0" },
  requires: { core: "13.83.0", front: "13.83.0" },
  icon: RESTAURANTE_ICON,
  // 1: modelo completo (§8) + pedidos públicos, QR, llaves y webhooks (§15).
  // 2: recetas con costo/merma y consumo por cuenta, operaciones sin conexión, perfil de impresora por estación.
  // 3: clientes y lealtad, reparto de propinas, reservas con lista de espera, sucursales y menú central.
  // 4: KDS fase 2 — tiempo (curso) por línea, marcas de hora por estado y cursos marchados por cuenta.
  // 5: mermas, inventario teórico vs físico, importación de menú, sesiones del bot de WhatsApp y agregadores.
  schema_version: 5,
  // Los platillos son los productos de Almacén; el cobro y el corte reutilizan RH y Configuración.
  dependsOn: ["subject-almacen", "subject-rh"],
  // Solo `restaurante.menu-publico` se publica (pedido por QR); el resto es del personal.
  public: true,
  menu_root: { id: "restaurante.root", label: "Restaurante", icon: "subject:restaurante", order: 0 },
  // Cada página del personal declara su hoja: sin ella el lanzador no tiene ruta y da 404.
  modules: con_hojas([
    table_module,
    area_module,
    check_module,
    inbox_module,
    line_module,
    comanda_module,
    impresion_module,
    offline_module,
    modifier_group_module,
    modifier_module,
    station_module,
    category_station_module,
    recipe_module,
    recipe_line_module,
    payment_module,
    cobro_module,
    price_list_module,
    price_list_item_module,
    customer_module,
    reservation_module,
    branch_module,
    branch_menu_module,
    print_log_module,
    audit_module,
    settings_module,
    status_def_module,
    qr_module,
    api_key_module,
    webhook_module,
    waste_module,
    stock_module,
    import_module,
    whatsapp_module,
    aggregator_module,
    public_module,
  ]),
  seed: seed_demo,
  jobs: [
    {
      id: "reservas-no-llegaron",
      every_ms: 300_000,
      run: async ({ data }) => {
        await barrer_no_llegadas(data, null);
      },
    },
    {
      id: "webhook-retry",
      every_ms: 60_000,
      run: async ({ data }) => {
        await retry_due_deliveries(data);
      },
    },
  ],
});

export const KIRLET = SUBJECT;
