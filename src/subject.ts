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

export const SUBJECT = define_subject({
  id: "SUBJECT-restaurante",
  name: "Restaurante",
  version: pkg.version,
  image: `ghcr.io/opus-perpetuus/subject-restaurante:${pkg.version}`,
  compat: { nox: ">=13.83.0", kit: "^13.0.0" },
  requires: { core: "13.83.0", front: "13.83.0" },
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
