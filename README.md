# imperium-subject-restaurante

App de Imperium para restaurantes (primer usuario: Alba). Slug `restaurante`,
`technicalId` `subject-restaurante`, puerto local 3222.

- Una comanda por cuenta, varios meseros, historial de mesas, bitácora completa.
- Estados de cuenta y de servicio configurables; ajustes y perfiles de operación.
- Pedidos públicos: QR en mesa, autoservicio, para llevar, a domicilio, bandeja de entrada.
- API pública (`docs/openapi.yaml`): llaves con alcance, límite por minuto, `Idempotency-Key`, webhooks firmados HMAC-SHA256.
- `MessagingProvider` (WhatsApp): solo contrato + adaptador falso; `meta_cloud` es el recomendado, `hub_propio` documenta el riesgo de baneo.
- Recetas con costo/merma y descuento de insumos al cobrar (`recetas_descuentan`).
- Modo sin conexión: copia local y sincronización idempotente por lote (`offline`).
- Impresión: orden de cocina, precuenta, ticket de venta y comprobante CFDI en ESC/POS o Star Line Mode.

Datos en Postgres (el núcleo aplica el DDL de `src/tables.ts`). Los productos
vienen de Almacén. Pruebas: `bun run test`. Planes y requisitos: carpeta de
planes del equipo (restaurante.md).
