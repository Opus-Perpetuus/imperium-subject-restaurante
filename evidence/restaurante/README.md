Evidencia de la primera corrida: pendiente (sin base QA definida).

## #499 (falla de QA de Lupo sobre 4422907)

- `qa-499.json`: 37 pasos, 0 fallas. Hojas del lanzador calculadas con el `project_registry_snapshot` real del núcleo sobre el `/manifest` vivo (34 hojas; antes 0), cada ruta `/internal/<path>` sirve su spec con sus anchors; Ajustes guarda el form completo, un switch y un número; el form `restaurante-menu-form` mandado en JSON crea el pedido (antes 401 `qr_requerido`).
- `postgres_ajustes` (dentro de `qa-499.json`): `save_settings` contra Postgres 17 con el SQL del plano de datos del núcleo. Antes: switch y número → `jsonb but expression is of type boolean/integer`. Después: 200 y se leen con su tipo.
- `captura-kds.json` se volvió a correr sobre el commit nuevo: 63 pasos, 0 fallas.
- Límite: no se levantó el núcleo ni el front (kyostenas caída); la ruta en Firefox la confirma el re-QA.
