# imperium-subject-restaurante

App de Imperium para restaurantes (primer usuario: Alba). Slug `restaurante`,
`technicalId` `subject-restaurante`, puerto local 3222.

- Una comanda por cuenta, varios meseros, historial de mesas, bitácora completa.
- Estados de cuenta y de servicio configurables; ajustes y perfiles de operación.
- Pedidos públicos: QR en mesa, autoservicio, para llevar, a domicilio, bandeja de entrada.
- API pública (`docs/openapi.yaml`): llaves con alcance, límite por minuto, `Idempotency-Key`, webhooks firmados HMAC-SHA256.
- `MessagingProvider` (WhatsApp) intercambiable: adaptadores `meta_cloud` (recomendado) y `hub_propio` (riesgo de baneo) más uno falso para pruebas; ajuste `whatsapp_proveedor`.
- Bot de WhatsApp para pedidos (`whatsapp_bot_activo`): menú, carrito, para llevar/domicilio, avisos de estado; entra como pedido público de canal `whatsapp`.
- Agregadores Rappi, Uber Eats y DiDi Food (`agregadores_activos`): webhook firmado → pedido público de su canal, mapa de platillos, avisos de aceptado/rechazado/listo.
- Mermas con costo y salida a Almacén; inventario teórico vs físico con conteo ciego; importar menú desde .xlsx, CSV o exportación de Abacre (previsualizar y aplicar).
- Recetas con costo/merma y descuento de insumos al cobrar (`recetas_descuentan`).
- Modo sin conexión: copia local y sincronización idempotente por lote (`offline`).
- Impresión: orden de cocina, precuenta, ticket de venta y comprobante CFDI en ESC/POS o Star Line Mode.

## Credenciales (nunca en el código ni en la base)

Solo variables de entorno del servicio de la app:

- Meta Cloud: `RESTAURANTE_WA_META_TOKEN`, `_PHONE_ID`, `_APP_SECRET`, `_VERIFY_TOKEN` (opcional `_API_VERSION`).
- Hub propio: `RESTAURANTE_WA_HUB_URL`, `_TOKEN`, `_SECRET`.
- Rappi: `RESTAURANTE_RAPPI_WEBHOOK_SECRET` (obligatoria); para avisar estados `_CLIENT_ID`, `_CLIENT_SECRET`, `_API_BASE`, `_AUTH_URL`, `_AUDIENCE`.
- Uber Eats: `RESTAURANTE_UBER_EATS_CLIENT_ID` y `_CLIENT_SECRET` (opcionales `_API_BASE`, `_AUTH_URL`).
- DiDi Food: `RESTAURANTE_DIDI_APP_SECRET` (obligatoria); opcionales `_APP_ID`, `_API_BASE`, `_ACCEPT_PATH`, `_REJECT_PATH`, `_READY_PATH`.
- Otra cuenta del mismo agregador: `opciones.env_prefix` de la cuenta cambia el prefijo.
- `GET /rest-whatsapp/estado` y `GET /rest-agregador/estado` listan qué variable falta (solo nombres).
- Los formatos de Uber Eats y Rappi siguen su documentación pública; DiDi Food y los campos del detalle de Uber se deben validar en sandbox con las cuentas reales de Alba.

Datos en Postgres (el núcleo aplica el DDL de `src/tables.ts`). Los productos
vienen de Almacén. Pruebas: `bun run test`. Planes y requisitos: carpeta de
planes del equipo (restaurante.md).

## Kit

`vendor/kit` es el submódulo [`Opus-Perpetuus/imperium-core-kit`](https://github.com/Opus-Perpetuus/imperium-core-kit) (rama `dev-yael`), no una copia del código. Clona con `git clone --recurse-submodules`; si falta, `git submodule update --init --recursive`. Para actualizar el kit: `git -C vendor/kit pull origin dev-yael`, pruebas, y commit del puntero.
