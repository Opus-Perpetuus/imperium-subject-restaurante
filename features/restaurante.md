# Restaurante

App `Restaurante` del menú principal de Imperium: plano de mesas con estado de
cuenta y de servicio, una comanda única por cuenta (borrador → confirmar),
varios meseros por cuenta, cambio de mesa y unir cuentas, bitácora, estados y
ajustes configurables, pedidos públicos (QR en mesa, autoservicio, para llevar
y a domicilio), bandeja de pedidos entrantes, API pública con llaves,
idempotencia y webhooks firmados, y contrato `MessagingProvider` (WhatsApp).

## Sub-features

La app hace la acción de `salud`. Escribe: no.
La app hace la acción de `manifiesto`. Escribe: no.
La app hace la acción de `plano`. Escribe: no.
La app hace la acción de `abrir-cuenta`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `pedido-qr`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `menu-tactil`. Escribe: no.
La app hace la acción de `imprimir-comanda`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `kds`. Escribe: no.
La app hace la acción de `imprimir-documentos`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `receta-descuento`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `sincronizar-offline`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `precuenta`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `cobro`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `corte-caja`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `reportes`. Escribe: no.
La app hace la acción de `factura-cliente`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `cfdi-un-clic`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `reparto-propinas`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `utilidad`. Escribe: no.
La app hace la acción de `reservas`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `lealtad`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `menu-sucursal`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `consolidado`. Escribe: no.

- `salud` deja un resultado observable: `GET /health` 200 con `status: "ok"`, `ready: true`, `service: "subject-restaurante"`.
- `manifiesto` deja un resultado observable: `GET /manifest` 200 con `technicalId: "subject-restaurante"`, `public` (páginas y API anónimas) y `menu[0].id` del menú raíz.
- `plano` deja un resultado observable: `GET /rest-table/board` 200 con `data` y `total`; cada mesa trae `estado_cuenta`, `estado_servicio`, `minutos_en_estado` y `meseros`.
- `abrir-cuenta` deja un resultado observable: `POST /rest-check/open` 201 y la mesa pasa a `ocupada` en el plano.
- `pedido-qr` deja un resultado observable: `POST /public/pedidos` 201 con `revision: "pendiente"` y el pedido en la bandeja `/rest-public-order`.
- `menu-tactil` deja un resultado observable: `GET /rest-comanda/menu` 200 con categorías (`nombre`, `color`, `imagen`, `platillos`); la página «Tomar pedido» las pinta por categoría.
- `imprimir-comanda` deja un resultado observable: `POST /rest-comanda/:id/imprimir` 200 con `lineas[].marca` NUEVO, CAMBIO o CANCELADO desde la última impresión de esa estación y un renglón en `/rest-print-log`; confirmar (`POST /rest-check/:id/confirm`) nunca imprime.
- `kds` deja un resultado observable: `GET /rest-comanda/kds?station_id=` 200 con las líneas confirmadas (`estado_linea`, `aviso` CAMBIO/CANCELADO, `minutos`); vacío si `cocina_usa_sistema` es `papel`.
- `imprimir-documentos` deja un resultado observable: `POST /rest-impresion/:id/imprimir` 200 con `texto`, `bytes_base64` (ESC/POS o Star Line Mode según `perfil`: ajuste `impresora_perfil` o el de la estación) para orden de cocina (sin precios), precuenta, ticket de venta (cuenta pagada) y comprobante CFDI (con `cfdi.uuid`); renglón en `/rest-print-log`; `GET /rest-impresion/:id/vista-previa` no escribe.
- `receta-descuento` deja un resultado observable: `PUT /rest-recipe/platillo/:product_id` 200 con `costo_porcion_cents`; con `recetas_descuentan` activo, pasar la cuenta a `pagada` deja un renglón por insumo en `GET /rest-recipe/consumos` (`aplicado`, o `pendiente`/`error` si Almacén falló; `POST /rest-recipe/consumos/reintentar`).
- `sincronizar-offline` deja un resultado observable: `POST /rest-offline/sync` 200 (con `offline` activo) con `resultados[]` `aplicada`, `duplicada` o `error` por `op_id`; reenviar el lote no duplica; `GET /rest-offline/snapshot` trae la copia local.
- `precuenta` deja un resultado observable: `POST /rest-cobro/:id/precuenta` 200 con el documento (`partidas`, `subtotal_cents`, `propinas_sugeridas` solo si `propinas_activas`) y la cuenta en `por_cobrar`; sin borradores pendientes; `POST /rest-cobro/:id/imprimir` deja renglón en `/rest-print-log` (reimpresión marcada).
- `cobro` deja un resultado observable: `GET /rest-cobro/:id/division?modo=comensal|platillo|partes_iguales` y `POST /rest-cobro/:id/pagar` 201 con pagos mixtos (efectivo con cambio, tarjeta, transferencia), propina aparte y opcional atribuible a un mesero; al cubrir el subtotal la cuenta pasa a `pagada`; `GET /rest-cobro/:id/documento?tipo=ticket_venta`; bitácora `cobrar` y `cerrar`; listas de precios en `/rest-price-list` y `POST /rest-cobro/:id/lista-precios`.
- `corte-caja` deja un resultado observable: `POST /rest-cobro/caja/abrir` (fondo o conteo por denominación), `/movimiento`, `GET /rest-cobro/caja/actual` (esperado = fondo + cobros en efectivo + entradas − salidas) y `POST /rest-cobro/caja/cerrar` con `diferencia_cents`; página «Cortes de caja».
- `reportes` deja un resultado observable: `GET /rest-cobro/reportes?por=platillo|categoria|mesero|forma&periodo=dia|mes|anio` 200 con `filas` y `total`, en zona America/Mexico_City.
- `factura-cliente` deja un resultado observable: `POST /rest-cobro/:id/cliente` valida RFC, régimen y CP; `POST /rest-cobro/:id/facturar` 201 de una cuenta pagada crea el `cfdi-document` en `subject-facturacion-electronica` (CFDI 4.0, sin propina) y deja `cliente.factura`; no duplica.
- `cfdi-un-clic` deja un resultado observable: `POST /rest-cobro/:id/factura-un-clic` 201 (o `cobrar-y-facturar`) crea el CFDI 4.0 en Facturación reusando `facturar`; toma datos fiscales del cuerpo, de la cuenta o del cliente frecuente ligado (`guardar_en_cliente`); `ya_solicitada: true` si ya existía; `GET /rest-cobro/:id/factura` trae el estado y el UUID del PAC.
- `reparto-propinas` deja un resultado observable: `GET /rest-cobro/propinas/reparto?regla=&pool_pct=&apoyo=&desde=&hasta=` 200 con `filas` (suma exacta del total); `POST /rest-cobro/propinas/repartir` 201 marca los cobros como repartidos; `GET /rest-cobro/propinas/historial`; ajustes `propinas_reparto_regla` y `propinas_pool_pct`.
- `utilidad` deja un resultado observable: `GET /rest-cobro/reportes/utilidad?por=platillo|categoria|sucursal|total&periodo=dia|mes|anio` 200 con `filas` y `total` (`costo_cents` de las recetas, `utilidad_cents`, `margen_pct`, `gastos_caja_cents`); página «Utilidad».
- `reservas` deja un resultado observable: con `reservas_activas`, `POST /rest-reservation/reservar` 201 (`estado` pendiente con mesa o `espera` con `posicion_espera`), `/confirmar`, `/sentar` (abre la cuenta), `/cancelar` y `/no-llego` promueven la lista de espera, `GET /rest-reservation/agenda?dia=`, `/disponibilidad`, `/espera`; página «Reservas».
- `lealtad` deja un resultado observable: con `lealtad_activa`, `POST /rest-customer/registrar`, `POST /rest-customer/cuenta/:check_id`, pagar con forma `puntos`; `GET /rest-customer/:id/lealtad` (saldo, nivel Bronce/Plata/Oro, movimientos) y `/frecuentes`; página «Clientes frecuentes».
- `menu-sucursal` deja un resultado observable: `POST /rest-branch`, `PUT /rest-branch/:id/precios` (precio o `disponible`), `GET /rest-branch/:id/menu` (central contra sucursal), `POST /rest-branch/:id/copiar-menu`; el menú táctil, el QR y la API pública usan el precio de la sucursal.
- `consolidado` deja un resultado observable: `GET /rest-cobro/reportes/consolidado` 200 con `filas` por sucursal y `total` (ventas, costo, utilidad, propinas, cuenta promedio, formas de pago); página «Consolidado de sucursales».

### Archivos y contratos

- `src/subject.ts` — `define_subject` de `SUBJECT-restaurante`; `public` (páginas y API anónimas); depende de almacén, rh.
- `src/tables.ts` — todas las tablas `rest_*` (Postgres lo aplica el núcleo).
- `src/domain/comanda.ts` y `src/modules/comanda.defs.ts` — marcas de impresión, KDS y menú táctil (`src/comanda.spec.ts`).
- `src/domain/escpos.ts` y `src/domain/documents.ts` — codificador ESC/POS y Star Line Mode y las cuatro plantillas (`src/impresion.spec.ts`); rutas en `src/modules/impresion.defs.ts`. La conexión física (USB VID 0x0519 de Star) es del puente de escritorio.
- `src/domain/recipes.ts` — recetas, costo/margen y descuento al cobrar (`src/recetas.spec.ts`); `set_stock_sink` conecta la salida a Almacén.
- `src/domain/offline.ts` y `src/modules/offline.defs.ts` — copia local y sincronización idempotente (`src/offline.spec.ts`).
- `src/domain/cobro.ts`, `caja.ts`, `reportes.ts`, `factura.ts` y `src/modules/cobro.defs.ts` — precuenta, cobro, caja, reportes y factura (`src/cobro.spec.ts`).
- `src/domain/lealtad.ts`, `propinas.ts`, `utilidad.ts`, `reservas.ts`, `sucursales.ts`, `src/modules/fase23.defs.ts` y `src/tables.fase23.ts` — fases 2 y 3: CFDI en un clic (`factura.ts`), reparto de propinas, utilidad, reservas con lista de espera, lealtad y multi-sucursal (`src/fase23.spec.ts`).
- `src/domain/` — estados, ajustes, cuentas, QR, llaves, menú, pedidos públicos, webhooks.
- `src/modules/*.defs.ts` y `src/modules/<recurso>/<recurso>.routes.ts` — rutas.
- `src/messaging/` — contrato `MessagingProvider` y adaptador falso.
- `docs/openapi.yaml` — contrato de la API pública.

### Mapa

| id | ruta | rol semilla | pasos | esperado | muta | receta |
| --- | --- | --- | --- | --- | --- | --- |
| `subject-restaurante.salud` | `GET /health` | ninguno | GET a `http://127.0.0.1:3222/health` | HTTP 200, `service: "subject-restaurante"`, `ready: true` | no | sin receta |
| `subject-restaurante.manifiesto` | `GET /manifest` | ninguno | GET a `http://127.0.0.1:3222/manifest` | HTTP 200, `technicalId: "subject-restaurante"` | no | sin receta |
| `subject-restaurante.plano` | `/m/subject-restaurante/plano` | admin | abrir el menú Restaurante → Plano | lista con paginador, columnas de estado de cuenta y de servicio | no | sin receta |
| `subject-restaurante.abrir-cuenta` | `/m/subject-restaurante/plano` | admin | clic en una mesa libre → Abrir cuenta | la mesa pasa a Ocupada | sí | sin receta |
| `subject-restaurante.pedido-qr` | `/api/p/m/subject-restaurante/public/menu` | ninguno | abrir el menú con un QR vigente y enviar cantidades | pedido pendiente en la bandeja | sí | sin receta |
| `subject-restaurante.menu-tactil` | `/m/subject-restaurante/tomar-pedido` | [REDACTED] | menú Restaurante → Tomar pedido | categorías con color y sus platillos (`anchor` `restaurante-menu-categoria`, `restaurante-menu-platillo`) | no | sin receta |
| `subject-restaurante.imprimir-comanda` | `POST /rest-comanda/:id/imprimir` | [REDACTED] | confirmar la cuenta, imprimir la estación, agregar/cambiar/cancelar, imprimir otra vez | primera impresión NUEVO; la siguiente CAMBIO/CANCELADO/NUEVO; bitácora por comanda y por línea (`GET /rest-comanda/linea/:id/bitacora`) | sí | sin receta |
| `subject-restaurante.kds` | `/m/subject-restaurante/cocina` | [REDACTED] | menú Restaurante → Cocina y barra | lista (view-list `restaurante-kds-lista`) con estado por línea; cambiar estado con `POST /rest-check-line/:id/state` | no | sin receta |
| `subject-restaurante.imprimir-documentos` | `POST /rest-impresion/:id/imprimir` | [REDACTED] | imprimir orden de cocina, precuenta, ticket de venta y comprobante con perfil `star_line` y `generico` | texto sin precios en cocina; bytes con ESC GS t 4 (Star) o ESC t 19 (genérico); reimpresión marcada | sí | sin receta |
| `subject-restaurante.receta-descuento` | `PUT /rest-recipe/platillo/:product_id` | [REDACTED] | guardar receta, activar `recetas_descuentan`, vender y pasar la cuenta a pagada | costo por porción; un consumo por insumo, sin duplicar | sí | sin receta |
| `subject-restaurante.sincronizar-offline` | `POST /rest-offline/sync` | [REDACTED] | con `offline` activo, mandar un lote con referencias locales y reenviarlo | aplicadas la primera vez; duplicadas la segunda; errores quedan en `/rest-offline/pendientes` | sí | sin receta |
| `subject-restaurante.precuenta` | `POST /rest-cobro/:id/precuenta` | [REDACTED] | confirmar la cuenta y pedir la precuenta | cuenta en Por cobrar, documento sin comprobante, propinas sugeridas | sí | sin receta |
| `subject-restaurante.cobro` | `POST /rest-cobro/:id/pagar` | [REDACTED] | dividir por comensal y cobrar efectivo + tarjeta | cuenta Pagada, ticket de venta con cambio y propina | sí | sin receta |
| `subject-restaurante.corte-caja` | `/m/subject-restaurante/cortes-de-caja` | [REDACTED] | abrir caja con fondo, cobrar, cerrar con conteo | diferencia = contado − esperado | sí | sin receta |
| `subject-restaurante.reportes` | `GET /rest-cobro/reportes` | [REDACTED] | pedir por platillo, categoría, mesero y forma | filas por día/mes/año con total | no | sin receta |
| `subject-restaurante.cfdi-un-clic` | `POST /rest-cobro/:id/factura-un-clic` | [REDACTED] | cobrar con «Cobrar y facturar» (`POST /rest-cobro/:id/cobrar-y-facturar`) o, ya pagada, un clic en Facturar; consultar `GET /rest-cobro/:id/factura` | CFDI 4.0 en Facturación con los datos del cliente, de la cuenta o del cliente frecuente; segunda llamada no duplica; si falla el PAC el cobro queda y se reintenta | sí | sin receta |
| `subject-restaurante.reparto-propinas` | `GET /rest-cobro/propinas/reparto` | [REDACTED] | elegir regla (directa, partes_iguales, por_ventas), fondo común y apoyo; confirmar con `POST /rest-cobro/propinas/repartir`; ver `/m/subject-restaurante/reparto-de-propinas` | cada persona con su monto, suma exacta, una propina no se reparte dos veces | sí | sin receta |
| `subject-restaurante.utilidad` | `GET /rest-cobro/reportes/utilidad` | [REDACTED] | pedir por platillo, categoría, sucursal o total; abrir `/m/subject-restaurante/utilidad` | ventas, costo de receta, utilidad y margen; platillos sin receta marcados; gastos de caja aparte | no | sin receta |
| `subject-restaurante.reservas` | `POST /rest-reservation/reservar` | [REDACTED] | reservar con hora, confirmar, sentar (abre la cuenta); sin mesa pasa a `GET /rest-reservation/espera`; cancelar promueve al primero; ver `/m/subject-restaurante/rest-reservation` | mesa asignada o lugar en la lista de espera con tiempo estimado; sentar abre la cuenta; no llegó libera la mesa | sí | sin receta |
| `subject-restaurante.lealtad` | `POST /rest-customer/registrar` | [REDACTED] | registrar cliente, ligarlo a la cuenta (`POST /rest-customer/cuenta/:check_id`), cobrar y pagar con puntos; ver `/m/subject-restaurante/rest-customer` | puntos ganados al pagar según nivel, canje como forma de pago `puntos`, saldo e historial; anular el pago devuelve los puntos | sí | sin receta |
| `subject-restaurante.menu-sucursal` | `PUT /rest-branch/:id/precios` | [REDACTED] | dar de alta sucursales, fijar precio o apagar un platillo, copiar el menú a otras sucursales y abrir `GET /rest-comanda/menu?branch_id=` | la sucursal ve su precio; las demás conservan el central | sí | sin receta |
| `subject-restaurante.consolidado` | `GET /rest-cobro/reportes/consolidado` | [REDACTED] | abrir `/m/subject-restaurante/consolidado` | una fila por sucursal con ventas, costo, utilidad, propinas y cuenta promedio, más el total de la cadena | no | sin receta |
| `subject-restaurante.factura-cliente` | `POST /rest-cobro/:id/facturar` | [REDACTED] | asignar cliente con RFC y facturar la cuenta pagada | documento CFDI 4.0 en Facturación; no duplica | sí | sin receta |

Base QA y rol semilla para recetas que muten: sin definir; las pruebas automáticas (`bun test`) corren contra el cliente de datos en memoria.

## How to get to it (user POV)

- Menú `Restaurante` (`subject:restaurante`); primera entrada `Plano`.
- Cliente final: escanea el QR de su mesa y abre el menú público.

## Driving it with arnes

Preconditions:

- Doctor en 0. Si falta `subject-restaurante`, la receta sale `omitida`.

- **Abrir.** `GET /manifest` y comprobar `technicalId`.
- **Proof.** `evidence/restaurante/`.

## Gotchas

- Una receta de lectura que escribe sale en fallo aunque la pantalla se vea bien.
- Sin base QA definida no corre ninguna receta que mute.
- `omitida` no cuenta como probada.
- Confirmar una cuenta nunca imprime; imprimir es manual.
