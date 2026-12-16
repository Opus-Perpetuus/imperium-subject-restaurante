Evidencia de la primera corrida: pendiente (sin base QA definida).

## #499 (falla de QA de Lupo sobre 4422907)

- `qa-499.json`: 37 pasos, 0 fallas. Hojas del lanzador calculadas con el `project_registry_snapshot` real del núcleo sobre el `/manifest` vivo (34 hojas; antes 0), cada ruta `/internal/<path>` sirve su spec con sus anchors; Ajustes guarda el form completo, un switch y un número; el form `restaurante-menu-form` mandado en JSON crea el pedido (antes 401 `qr_requerido`).
- `postgres_ajustes` (dentro de `qa-499.json`): `save_settings` contra Postgres 17 con el SQL del plano de datos del núcleo. Antes: switch y número → `jsonb but expression is of type boolean/integer`. Después: 200 y se leen con su tipo.
- `captura-kds.json` se volvió a correr sobre el commit nuevo: 63 pasos, 0 fallas.
- Límite: no se levantó el núcleo ni el front (kyostenas caída); la ruta en Firefox la confirma el re-QA.

## Re-QA #499 (Lupo sobre 5fe42c3: parcial)

- `bun test` a secas: `bunfig.toml` con `[test] root = "src"`; ya no recorre los specs de `vendor/kit` (submódulo, sus specs leen rutas del monorepo). Exit 0: 206 pass, 0 fail, 20 archivos de la app (las ~540 de antes incluían ~340 del kit).
- `qa-499-reqa.json`: 19 pasos, 0 fallas (app en :3299, memoria, menú fijo). Dentro de los `nox.page` ninguna referencia `api://` va en forma absoluta `api://m/…` (los `nox.feature-shell` siguen absolutos, como los arma el lanzador); las fuentes de lista/opciones responden 200 con la ruta que arma el lanzador; `restaurante-cuentas-lista` trae las cuentas abiertas; kds, expeditor, tiempos, todo el día y bitácora responden 200. Menú QR HTML: `GET /public/menu-qr?t=` 200 text/html, POST form-urlencoded → 201 HTML y el pedido en la bandeja; QR falso 401.
- `captura-kds.json` se volvió a correr: 63 pasos, 0 fallas.
- Límite: sin núcleo ni front en el box; la ruta en Firefox por el lanzador la confirma el re-QA.

## #512 UX v2 (Teclada: cocina, cobrar, caja y reportes, ajustes, menú QR)

- `ux-v2-teclada.json`: 30 pasos, 0 fallas (app en :3299, memoria, menú fijo con una foto). Cocina con pestañas de vista y de estación (conteo), tarjeta por cuenta y por platillo con foto, «Empezar» 200, «Lista» con view-list; Expeditor con totales, tarjetas, «Entregar» 200 y «Tiempos» en su pestaña; Todo el día con foto; pestaña «Cobrar» de la cuenta (precuenta, cobrar en pesos → pagada); Cortes, Utilidad, Propinas y Consolidado con pestañas y view-list 200; Ajustes por grupo (guardar y recargar) y Perfiles; menú QR con pestañas Menú/Pedir, tarjetas con foto, pedido JSON 201 y HTML con categorías plegables y foto, POST form 201.
- Límite: sin núcleo ni front levantados; el render en el lanzador y el QA responsivo los hace Lupo.
