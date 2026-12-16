# Restaurante

App `Restaurante` del menú principal de Imperium: plano de mesas con estado de
cuenta y de servicio, una comanda única por cuenta (borrador → confirmar),
varios meseros por cuenta, cambio de mesa y unir cuentas, bitácora, estados y
ajustes configurables, pedidos públicos (QR en mesa, autoservicio, para llevar
y a domicilio), bandeja de pedidos entrantes, API pública con llaves,
idempotencia y webhooks firmados, contrato `MessagingProvider` (WhatsApp) con bot de pedidos y adaptadores Meta Cloud y hub propio, mermas, inventario teórico vs físico, importación de menú desde Excel/CSV/Abacre y conectores de Rappi, Uber Eats y DiDi Food.

## Sub-features

La app hace la acción de `salud`. Escribe: no.
La app hace la acción de `hojas-lanzador`. Escribe: no.
La app hace la acción de `ajustes`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `manifiesto`. Escribe: no.
La app hace la acción de `plano`. Escribe: no.
La app hace la acción de `abrir-cuenta`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `pedido-qr`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `menu-qr-html`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `listas-fuentes`. Escribe: no.
La app hace la acción de `menu-tactil`. Escribe: no.
La app hace la acción de `imprimir-comanda`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `kds`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `captura-cuenta`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `tiempos`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `expeditor`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `todo-el-dia`. Escribe: no.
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
La app hace la acción de `mermas`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `inventario-teorico`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `importar-menu`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `bot-whatsapp`. Escribe: sí (datos de prueba con purga automática).
La app hace la acción de `agregadores`. Escribe: sí (datos de prueba con purga automática).

- `salud` deja un resultado observable: `GET /health` 200 con `status: "ok"`, `ready: true`, `service: "subject-restaurante"`.
- `manifiesto` deja un resultado observable: `GET /manifest` 200 con `technicalId: "subject-restaurante"`, `public` (páginas y API anónimas), `menu[0].id` del menú raíz e `icon` (`label: "Restaurante"` + `paths` con el glifo Coronium de restaurante, mismo formato que Tienda).
- `plano` deja un resultado observable: `GET /rest-table/board` 200 con `data` y `total`; cada mesa trae `estado_cuenta`, `estado_servicio`, `minutos_en_estado` y `meseros`.
- `abrir-cuenta` deja un resultado observable: `POST /rest-check/open` 201 y la mesa pasa a `ocupada` en el plano.
- `pedido-qr` deja un resultado observable: `POST /public/pedidos` 201 con `revision: "pendiente"` y el pedido en la bandeja `/rest-public-order`; el form del menú público (`restaurante-menu-form`: `t` oculto, `qty_<producto>`, `nombre`, `telefono`, `notas`) está en la pestaña «Pedir» (`?t=…&tab=pedir`; la pestaña «Menú» muestra tarjetas con foto por categoría, `restaurante-menu-qr-tarjetas`, y pestañas `restaurante-menu-pestanas`/`restaurante-menu-categorias`) y se acepta igual en JSON (como lo manda el front) que en form-urlencoded.
- `menu-qr-html` deja un resultado observable: `GET /public/menu-qr?t=<QR>` (sin sesión; por el núcleo `/api/p/m/subject-restaurante/public/menu-qr?t=`) 200 `text/html` con índice de categorías `#restaurante-menu-qr-categorias`, categorías plegables (`<details>`, la primera abierta) y foto de cada platillo (solo URLs http(s) o del mismo sitio), y el form `#restaurante-menu-qr-form` (`t` oculto, `qty_<producto>`, `nombre`, `telefono`, `notas`, botón `#restaurante-menu-qr-enviar`) que hace POST form-urlencoded a `pedidos?respuesta=html` (relativo, misma base); responde 201 HTML `#restaurante-menu-qr-ok` con el folio y el pedido queda pendiente en `/rest-public-order`. QR inválido 401, medio apagado 403, errores en `#restaurante-menu-qr-error`. Sin `?respuesta=html`, `/public/pedidos` sigue respondiendo JSON.
- `listas-fuentes` deja un resultado observable: dentro de un `nox.page` (view-list `source`, acciones de botones y formularios) todo va relativo a la app (`api://rest-comanda/cuentas`, `api://rest-table/board`); el `nox.feature-shell` sigue absoluto (`api://m/subject-restaurante/…`, así arma el lanzador su CRUD). Cada fuente responde 200 en la app (`src/qa-499-listas.spec.ts`).
- `hojas-lanzador` deja un resultado observable: `GET /manifest` trae `leaf: { kind: "page" }` en cada página del personal (todas menos `restaurante.menu-publico`); el registro del núcleo (`project_registry_snapshot`) proyecta una hoja por página y `/internal/<path>` abre su pantalla (sin hoja daba 404).
- `ajustes` deja un resultado observable: página «Modos de operación» (`/internal/rest-settings`), una pestaña por grupo (`restaurante-ajustes-grupos`, `?grupo=operacion|cocina|cobro|pedidos_publicos|integraciones|perfiles`) con su tarjeta (`restaurante-ajustes-grupo`) y el form del grupo `restaurante-ajustes` → `PUT api://rest-settings/values` 200 con switches, números, textos y listas; al recargar, los campos muestran lo guardado (`GET /rest-settings/effective`). En Postgres los switches y números se guardan como texto JSON («true», «100») y se leen con su tipo. La pestaña «Perfiles» aplica un perfil de fábrica (`restaurante-ajustes-perfil` → `POST /rest-settings/apply-profile`).
- `menu-tactil` deja un resultado observable: `GET /rest-comanda/menu` 200 con categorías (`nombre`, `color`, `imagen`, `platillos`); la página «Tomar pedido» (UX v2, #512) las pinta con pestañas de categoría (`restaurante-menu-categorias`) y tarjetas `nox.catalog-grid` con foto, precio y «Agregar» (`restaurante-menu-tarjetas`); sin foto, la tarjeta lleva la categoría como insignia; búsqueda por nombre (`restaurante-menu-buscar`).
- `imprimir-comanda` deja un resultado observable: `POST /rest-comanda/:id/imprimir` 200 con `lineas[].marca` NUEVO, CAMBIO o CANCELADO desde la última impresión de esa estación y un renglón en `/rest-print-log`; confirmar (`POST /rest-check/:id/confirm`) nunca imprime.
- `kds` deja un resultado observable: `GET /rest-comanda/kds?station_id=` 200 con las líneas confirmadas y ya marchadas (`estado_linea`, `aviso` CAMBIO/CANCELADO, `minutos` desde la marcha, `curso`); vacío si `cocina_usa_sistema` es `papel`. La página «Cocina y barra» lleva pestañas de vista (`restaurante-cocina-vistas`: Tickets, Lista `?vista=lista`, Expeditor, Todo el día, Tiempos) y de estación con conteo (`restaurante-kds-estacions`); pinta una tarjeta por cuenta (`restaurante-kds-ticket`) con una tarjeta por platillo (`restaurante-kds-linea`, con `image_url` si el menú trae foto) y un botón: `POST /rest-comanda/linea/:id/avanzar` (pendiente → en preparación → listo → entregado, con `preparacion_en`/`listo_en`/`entregado_en`); una cancelada sale con «Enterado» (`POST /rest-comanda/kds/:id/descartar`).
- `captura-cuenta` deja un resultado observable: página de la cuenta (`restaurante.cuenta`, `/internal/cuenta?id=`, UX v2 #512) con pestañas `?tab=menu|borrador|comanda|mas|cobrar` (`restaurante-cuenta-pestanas`; «Cobrar» solo si existe `build_cobrar_tab` de Teclada): en Menú, el botón «Agregar» de la tarjeta de un platillo hace `POST /rest-comanda/:id/agregar` (201, precio y estación del menú; repetir el mismo platillo suma la cantidad); `+`/`−` (`POST /rest-comanda/linea/:id/mas|menos`), «Quitar» (`DELETE /rest-check-line/:id`), formulario de la línea (`POST /rest-comanda/linea/:id/editar`: cantidad, notas, modificadores, tiempo); «Confirmar (n)» (`POST /rest-check/:id/confirm`, no imprime); «Imprimir <estación> (n)» / «Reimprimir <estación>» (`POST /rest-comanda/:id/imprimir`); «Cancelar platillo» (motivo y autorizó); bitácora en view-list (`GET /rest-comanda/:id/bitacora`). Editar y cancelar una línea se abren con `?edit=<línea>` (para no alargar la pantalla). Sin `id`: resumen (`nox.stats`), pestañas «Cuentas abiertas» (view-list `GET /rest-comanda/cuentas`, cada fila abre la captura) y «Abrir cuenta» (formulario con mesas libres). «Tomar pedido» con `?id=` es la misma captura abierta en el Menú; sin `id` suma la pestaña «Ver menú» (solo lectura).
- `tiempos` deja un resultado observable: tiempo 0/1 sale a cocina al confirmar; tiempo 2+ queda «en espera» (no aparece en el KDS, sí en expeditor y «todo el día») hasta `POST /rest-comanda/:id/marchar` 200 con `cursos_marchados`; marcharlo dos veces da 409; la orden impresa marca `T2 ESPERAR`.
- `expeditor` deja un resultado observable: `GET /rest-comanda/expeditor` 200 con una fila por cuenta en cocina (`pendientes`, `en_preparacion`, `listos`, `estaciones` «Cocina 1/2», `cursos_en_espera`, `listo_para_servir`); botones «Entregar n listos» (`POST /rest-comanda/:id/entregar-listos`) y «Marchar tiempo n»; la página trae totales (`restaurante-expeditor-resumen`, nox.stats) y tarjetas por cuenta; `GET /rest-comanda/kds/tiempos` (pestaña «Tiempos», `/internal/expeditor?vista=tiempos`) promedia minutos a listo y a entregado por estación.
- `todo-el-dia` deja un resultado observable: `GET /rest-comanda/kds/todo-el-dia?station_id=` 200 con la suma por platillo (y modificadores) de lo pendiente y en preparación de todas las cuentas (`por_hacer`, `en_espera`, `cuentas`, `product_id` e `imagen`: la view-list pinta la foto en la primera columna).
- `imprimir-documentos` deja un resultado observable: `POST /rest-impresion/:id/imprimir` 200 con `texto`, `bytes_base64` (ESC/POS o Star Line Mode según `perfil`: ajuste `impresora_perfil` o el de la estación) para orden de cocina (sin precios), precuenta, ticket de venta (cuenta pagada) y comprobante CFDI (con `cfdi.uuid`); renglón en `/rest-print-log`; `GET /rest-impresion/:id/vista-previa` no escribe.
- `receta-descuento` deja un resultado observable: `PUT /rest-recipe/platillo/:product_id` 200 con `costo_porcion_cents`; con `recetas_descuentan` activo, pasar la cuenta a `pagada` deja un renglón por insumo en `GET /rest-recipe/consumos` (`aplicado`, o `pendiente`/`error` si Almacén falló; `POST /rest-recipe/consumos/reintentar`).
- `sincronizar-offline` deja un resultado observable: `POST /rest-offline/sync` 200 (con `offline` activo) con `resultados[]` `aplicada`, `duplicada` o `error` por `op_id`; reenviar el lote no duplica; `GET /rest-offline/snapshot` trae la copia local.
- `precuenta` deja un resultado observable: `POST /rest-cobro/:id/precuenta` 200 con el documento (`partidas`, `subtotal_cents`, `propinas_sugeridas` solo si `propinas_activas`) y la cuenta en `por_cobrar`; sin borradores pendientes; `POST /rest-cobro/:id/imprimir` deja renglón en `/rest-print-log` (reimpresión marcada).
- `cobro` deja un resultado observable: `GET /rest-cobro/:id/division?modo=comensal|platillo|partes_iguales` y `POST /rest-cobro/:id/pagar` 201 con pagos mixtos (efectivo con cambio, tarjeta, transferencia), propina aparte y opcional atribuible a un mesero; al cubrir el subtotal la cuenta pasa a `pagada`; `GET /rest-cobro/:id/documento?tipo=ticket_venta`; bitácora `cobrar` y `cerrar`; en la cuenta, la pestaña «Cobrar» (`build_cobrar_tab` de `src/modules/cobrar-tab.page.ts`, `?tab=cobrar`) muestra totales (`restaurante-cobro-resumen`), partidas (`restaurante-cobro-partidas`, nox.detail), «Pedir precuenta» (`restaurante-cobro-precuenta`) y el form `restaurante-cobro-pagar` (forma, monto, recibido y propina en pesos) → `POST /rest-cobro/:id/pagar-form` 201; pagada: «Imprimir ticket de venta» (`restaurante-cobro-imprimir-ticket`) y pagos en `restaurante-cobro-pagos`; listas de precios en `/rest-price-list` y `POST /rest-cobro/:id/lista-precios`.
- `corte-caja` deja un resultado observable: `POST /rest-cobro/caja/abrir` (fondo o conteo por denominación), `/movimiento`, `GET /rest-cobro/caja/actual` (esperado = fondo + cobros en efectivo + entradas − salidas) y `POST /rest-cobro/caja/cerrar` con `diferencia_cents`; página «Cortes de caja».
- `reportes` deja un resultado observable: `GET /rest-cobro/reportes?por=platillo|categoria|mesero|forma&periodo=dia|mes|anio` 200 con `filas` y `total`, en zona America/Mexico_City.
- `factura-cliente` deja un resultado observable: `POST /rest-cobro/:id/cliente` valida RFC, régimen y CP; `POST /rest-cobro/:id/facturar` 201 de una cuenta pagada crea el `cfdi-document` en `subject-facturacion-electronica` (CFDI 4.0, sin propina) y deja `cliente.factura`; no duplica.
- `cfdi-un-clic` deja un resultado observable: `POST /rest-cobro/:id/factura-un-clic` 201 (o `cobrar-y-facturar`) crea el CFDI 4.0 en Facturación reusando `facturar`; toma datos fiscales del cuerpo, de la cuenta o del cliente frecuente ligado (`guardar_en_cliente`); `ya_solicitada: true` si ya existía; `GET /rest-cobro/:id/factura` trae el estado y el UUID del PAC.
- `reparto-propinas` deja un resultado observable: `GET /rest-cobro/propinas/reparto?regla=&pool_pct=&apoyo=&desde=&hasta=` 200 con `filas` (suma exacta del total); `POST /rest-cobro/propinas/repartir` 201 marca los cobros como repartidos; `GET /rest-cobro/propinas/historial`; ajustes `propinas_reparto_regla` y `propinas_pool_pct`.
- `utilidad` deja un resultado observable: `GET /rest-cobro/reportes/utilidad?por=platillo|categoria|sucursal|total&periodo=dia|mes|anio` 200 con `filas` y `total` (`costo_cents` de las recetas, `utilidad_cents`, `margen_pct`, `gastos_caja_cents`); página «Utilidad».
- `reservas` deja un resultado observable: con `reservas_activas`, `POST /rest-reservation/reservar` 201 (`estado` pendiente con mesa o `espera` con `posicion_espera`), `/confirmar`, `/sentar` (abre la cuenta), `/cancelar` y `/no-llego` promueven la lista de espera, `GET /rest-reservation/agenda?dia=`, `/disponibilidad`, `/espera`; página «Reservas».
- `lealtad` deja un resultado observable: con `lealtad_activa`, `POST /rest-customer/registrar`, `POST /rest-customer/cuenta/:check_id`, pagar con forma `puntos`; `GET /rest-customer/:id/lealtad` (saldo, nivel Bronce/Plata/Oro, movimientos) y `/frecuentes`; página «Clientes frecuentes».
- `menu-sucursal` deja un resultado observable: `POST /rest-branch`, `PUT /rest-branch/:id/precios` (precio o `disponible`), `GET /rest-branch/:id/menu` (central contra sucursal), `POST /rest-branch/:id/copiar-menu`; el menú táctil, el QR y la API pública usan el precio de la sucursal.
- `consolidado` deja un resultado observable: `GET /rest-cobro/reportes/consolidado` 200 con `filas` por sucursal y `total` (ventas, costo, utilidad, propinas, cuenta promedio, formas de pago); página «Consolidado de sucursales» (pestaña de «Caja y reportes», totales `restaurante-consolidado-totales` y view-list `restaurante-consolidado-lista` en pesos).
- `mermas` deja un resultado observable: `POST /rest-merma` 201 con folio `MER-…`, costo y salida a Almacén (`aplicado`, o `pendiente`/`error` y `POST /rest-merma/reintentar`); con `es_platillo` se expande a los insumos de la receta; `GET /rest-merma/resumen` agrupa por motivo e insumo.
- `inventario-teorico` deja un resultado observable: `GET /rest-inventario/teorico` (base + entradas − consumo de recetas − mermas) y un conteo (`POST /rest-inventario/conteos`, `PUT …/lineas`, `POST …/cerrar`) que deja `diferencia` y valor faltante/sobrante por insumo; ciego mientras está abierto.
- `importar-menu` deja un resultado observable: `POST /rest-importar/previsualizar` 201 (xlsx en `contenido_base64`, o CSV de Excel/Abacre en `contenido`) con `resumen` y renglones `nuevo`/`actualizar`/`omitido`/`error` sin escribir en Almacén; `POST /rest-importar/:id/aplicar` manda a Almacén y se puede repetir.
- `bot-whatsapp` deja un resultado observable: con `whatsapp_bot_activo` y proveedor configurado, `POST /public/whatsapp/webhook` firmado responde 200 y el bot conversa (menú → carrito → confirmar → pedido público de canal `whatsapp`); firma mala 401; avisos de aceptado/listo/rechazado al cliente.
- `agregadores` deja un resultado observable: `POST /public/agregadores/{rappi|uber_eats|didi}/webhook?cuenta=` firmado crea un pedido público de canal del agregador y lo acepta; `GET /rest-agregador/estado` dice qué variables de entorno faltan (nunca valores).

### Archivos y contratos

- `src/subject.ts` — `define_subject` de `SUBJECT-restaurante`; `public` (páginas y API anónimas); depende de almacén, rh.
- `src/tables.ts` — todas las tablas `rest_*` (Postgres lo aplica el núcleo).
- `src/domain/comanda.ts` y `src/modules/comanda.defs.ts` — marcas de impresión, KDS y menú táctil (`src/comanda.spec.ts`).
- `src/domain/captura.ts`, `src/domain/kds.ts` y `src/modules/captura.defs.ts` — captura de la cuenta (menú táctil, borrador, confirmar, imprimir por estación), KDS fase 2 (avanzar por línea, tiempos, expeditor, todo el día) y sus páginas (`src/captura.spec.ts`). Los botones y formularios usan acciones relativas a la app (`api://rest-comanda/…`); el lanzador antepone `/m/subject-restaurante`.
- `src/domain/escpos.ts` y `src/domain/documents.ts` — codificador ESC/POS y Star Line Mode y las cuatro plantillas (`src/impresion.spec.ts`); rutas en `src/modules/impresion.defs.ts`. La conexión física (USB VID 0x0519 de Star) es del puente de escritorio.
- `src/domain/recipes.ts` — recetas, costo/margen y descuento al cobrar (`src/recetas.spec.ts`); `set_stock_sink` conecta la salida a Almacén.
- `src/domain/offline.ts` y `src/modules/offline.defs.ts` — copia local y sincronización idempotente (`src/offline.spec.ts`).
- `src/domain/cobro.ts`, `caja.ts`, `reportes.ts`, `factura.ts` y `src/modules/cobro.defs.ts` — precuenta, cobro, caja, reportes y factura (`src/cobro.spec.ts`).
- `src/domain/lealtad.ts`, `propinas.ts`, `utilidad.ts`, `reservas.ts`, `sucursales.ts`, `src/modules/fase23.defs.ts` y `src/tables.fase23.ts` — fases 2 y 3: CFDI en un clic (`factura.ts`), reparto de propinas, utilidad, reservas con lista de espera, lealtad y multi-sucursal (`src/fase23.spec.ts`).
- `src/domain/` — estados, ajustes, cuentas, QR, llaves, menú, pedidos públicos, webhooks.
- `src/modules/*.defs.ts` y `src/modules/<recurso>/<recurso>.routes.ts` — rutas.
- `src/domain/mermas.ts`, `inventario.ts`, `importar.ts`, `xlsx.ts`, `tabular.ts` y `src/modules/fase2.defs.ts` — mermas, inventario teórico vs físico e importación (`src/mermas.spec.ts`, `src/inventario.spec.ts`, `src/importar.spec.ts`).
- `src/messaging/` — contrato `MessagingProvider`, adaptador falso, `meta-cloud.ts` y `hub.ts` (credenciales solo de `RESTAURANTE_WA_*`), `bot.ts` (conversación), `webhook.ts` y `notify.ts` (avisos al cliente); rutas en `src/modules/fase3.defs.ts` (`src/whatsapp.spec.ts`).
- `src/aggregators/` — `contract.ts` y un adaptador por agregador (`rappi.ts`, `uber-eats.ts`, `didi.ts`), `service.ts` (pedido, mapa de platillos, avisos de estado); credenciales solo de `RESTAURANTE_<PROVEEDOR>_*` (`src/agregadores.spec.ts`).
- `src/tables.integraciones.ts` — tablas de mermas, inventario, importación, bot de WhatsApp y agregadores (`src/tables.fase23.ts` es de clientes, propinas y reservas).
- `docs/openapi.yaml` — contrato de la API pública.

### Mapa

| id | ruta | rol semilla | pasos | esperado | muta | receta |
| --- | --- | --- | --- | --- | --- | --- |
| `subject-restaurante.salud` | `GET /health` | ninguno | GET a `http://127.0.0.1:3222/health` | HTTP 200, `service: "subject-restaurante"`, `ready: true` | no | sin receta |
| `subject-restaurante.manifiesto` | `GET /manifest` | ninguno | GET a `http://127.0.0.1:3222/manifest` | HTTP 200, `technicalId: "subject-restaurante"`, `icon.label: "Restaurante"` y `icon.paths[0].paint: "fill"` | no | sin receta |
| `subject-restaurante.plano` | `/internal/plano` | admin | abrir el menú Restaurante → Plano | lista con paginador, columnas de estado de cuenta y de servicio | no | sin receta |
| `subject-restaurante.abrir-cuenta` | `/internal/plano` | admin | clic en una mesa libre → Abrir cuenta | la mesa pasa a Ocupada | sí | sin receta |
| `subject-restaurante.pedido-qr` | `/api/p/m/subject-restaurante/public/menu` | ninguno | abrir el menú con un QR vigente (`restaurante.menu-publico?t=`), ver la pestaña «Menú» (tarjetas con foto, `restaurante-menu-qr-tarjetas`), pasar a «Pedir» (`&tab=pedir`), poner cantidades en `restaurante-menu-form` y enviar (JSON) | pedido pendiente en la bandeja | sí | sin receta |
| `subject-restaurante.menu-qr-html` | `/api/p/m/subject-restaurante/public/menu-qr?t=<QR>` | ninguno | emitir QR de mesa (`POST /rest-qr-token/issue`), abrir el enlace en el navegador, abrir una categoría del índice (`#restaurante-menu-qr-categorias`), poner cantidades en `#restaurante-menu-qr-form` y «Enviar pedido» (`#restaurante-menu-qr-enviar`) | página «¡Pedido enviado!» (`#restaurante-menu-qr-ok`, 201) y pedido pendiente en la bandeja | sí | sin receta |
| `subject-restaurante.listas-fuentes` | `/internal/cuenta`, `/internal/cocina?vista=lista`, `/internal/expeditor`, `/internal/expeditor?vista=tiempos`, `/internal/todo-el-dia`, `/internal/plano` | admin | abrir cada pantalla con cuentas abiertas | `restaurante-cuentas-lista`, `restaurante-kds-lista`, `restaurante-expeditor-lista`, `restaurante-expeditor-tiempos`, `restaurante-todo-el-dia-lista` y `restaurante-plano-lista` piden `/api/m/subject-restaurante/rest-comanda/…` (sin prefijo duplicado) y traen filas | no | sin receta |
| `subject-restaurante.hojas-lanzador` | `GET /manifest` → `/internal/cuenta`, `/internal/cocina`, `/internal/expeditor`, `/internal/todo-el-dia`, `/internal/rest-settings` | admin | menú Restaurante → cada entrada | cada ruta abre su pantalla (no 404); 34 hojas `kind: page` en el registro | no | sin receta |
| `subject-restaurante.ajustes` | `/internal/rest-settings` | admin | menú Restaurante → Modos de operación → pestaña «Pedidos por QR…» (`restaurante-ajustes-grupos`, `?grupo=pedidos_publicos`) → cambiar un switch (`field-qr_mesa_activo`) y un número (`field-api_limite_por_minuto`) → «Guardar» (`restaurante-ajustes-guardar`, form `restaurante-ajustes`) | 200; al recargar, el switch sale encendido y el número guardado | sí | sin receta |
| `subject-restaurante.menu-tactil` | `/internal/tomar-pedido` | admin | menú Restaurante → Tomar pedido | pestañas de categoría (`restaurante-menu-categorias`), tarjetas con foto y precio (`restaurante-menu-tarjetas`, `nox.catalog-grid`), búsqueda (`restaurante-menu-buscar`); con `?id=` cada tarjeta trae «Agregar» (`restaurante-cuenta-platillo`) | no | sin receta |
| `subject-restaurante.imprimir-comanda` | `POST /rest-comanda/:id/imprimir` | admin | confirmar la cuenta, imprimir la estación, agregar/cambiar/cancelar, imprimir otra vez | primera impresión NUEVO; la siguiente CAMBIO/CANCELADO/NUEVO; bitácora por comanda y por línea (`GET /rest-comanda/linea/:id/bitacora`) | sí | sin receta |
| `subject-restaurante.kds` | `/internal/cocina` (`?station_id=`) | admin | menú Restaurante → Cocina y barra → pestaña de estación (`restaurante-kds-estacions`) → clic «Empezar»/«Listo» de una línea (`restaurante-kds-avanzar`) | tarjeta por cuenta (`restaurante-kds-ticket`) con tarjeta por platillo con foto (`restaurante-kds-linea`); la línea pasa a En preparación y luego desaparece al quedar Lista; cancelada → «Enterado» (`restaurante-kds-descartar`); view-list `restaurante-kds-lista` en la pestaña «Lista» (`?vista=lista`) | sí | sin receta |
| `subject-restaurante.captura-cuenta` | `/internal/cuenta?id=:id` | admin | menú Restaurante → Cuentas abiertas → «Abrir cuenta» (`restaurante-cuenta-abrir`) o fila de `restaurante-cuentas-lista` → pestaña Menú: «Agregar» en la tarjeta del platillo (`restaurante-cuenta-platillo`) → pestaña Borrador: `+`/`−` (`restaurante-cuenta-linea-mas`/`-menos`), «Editar» (`?edit=`, `restaurante-cuenta-linea-editar`) → «Confirmar» (`restaurante-cuenta-confirmar`) → pestaña «Imprimir y bitácora»: «Imprimir <estación>» (`restaurante-cuenta-imprimir`) | borrador por línea (`restaurante-cuenta-borrador-linea`); tras confirmar, comanda (`restaurante-cuenta-comanda-linea`) sin renglón en `/rest-print-log`; imprimir marca NUEVO y el botón pasa a «Reimprimir»; bitácora `restaurante-cuenta-bitacora` | sí | sin receta |
| `subject-restaurante.tiempos` | `/internal/cuenta?id=:id&curso=2` | admin | elegir la pestaña «Tiempo 2» (`restaurante-cuenta-tiempos`) en el Menú, tocar un postre, confirmar → «Marchar tiempo 2» (`restaurante-cuenta-marchar` o `restaurante-expeditor-marchar`) | antes de marchar no está en Cocina y sí en Expeditor («T2»); después aparece en Cocina | sí | sin receta |
| `subject-restaurante.expeditor` | `/internal/expeditor` | admin | menú Restaurante → Expeditor → «Entregar n listos» (`restaurante-expeditor-entregar`) | totales `restaurante-expeditor-resumen`; tarjeta por cuenta (`restaurante-expeditor-cuenta`) con avance por estación; tras entregar, las líneas quedan Entregadas; view-list `restaurante-expeditor-lista`; `restaurante-expeditor-tiempos` en la pestaña «Tiempos» (`?vista=tiempos`) | sí | sin receta |
| `subject-restaurante.todo-el-dia` | `/internal/todo-el-dia` (`?station_id=`) | admin | menú Restaurante → Todo el día → pestaña de estación (`restaurante-todo-el-dia-estacions`) | view-list `restaurante-todo-el-dia-lista` con foto y «Por hacer» por platillo sumando cuentas | no | sin receta |
| `subject-restaurante.imprimir-documentos` | `POST /rest-impresion/:id/imprimir` | admin | imprimir orden de cocina, precuenta, ticket de venta y comprobante con perfil `star_line` y `generico` | texto sin precios en cocina; bytes con ESC GS t 4 (Star) o ESC t 19 (genérico); reimpresión marcada | sí | sin receta |
| `subject-restaurante.receta-descuento` | `PUT /rest-recipe/platillo/:product_id` | admin | guardar receta, activar `recetas_descuentan`, vender y pasar la cuenta a pagada | costo por porción; un consumo por insumo, sin duplicar | sí | sin receta |
| `subject-restaurante.sincronizar-offline` | `POST /rest-offline/sync` | admin | con `offline` activo, mandar un lote con referencias locales y reenviarlo | aplicadas la primera vez; duplicadas la segunda; errores quedan en `/rest-offline/pendientes` | sí | sin receta |
| `subject-restaurante.precuenta` | `POST /rest-cobro/:id/precuenta` | admin | confirmar la cuenta y pedir la precuenta | cuenta en Por cobrar, documento sin comprobante, propinas sugeridas | sí | sin receta |
| `subject-restaurante.cobro` | `POST /rest-cobro/:id/pagar` | admin | dividir por comensal y cobrar efectivo + tarjeta | cuenta Pagada, ticket de venta con cambio y propina | sí | sin receta |
| `subject-restaurante.corte-caja` | `/internal/cortes-de-caja` | admin | abrir caja con fondo, cobrar (en la cuenta, pestaña «Cobrar», `restaurante-cobro-pagar`), cerrar con conteo; pestañas `restaurante-reportes-pestanas` (Cortes, Utilidad, Propinas, Consolidado), caja actual `restaurante-caja-actual` (nox.stats) y view-list `restaurante-cortes-lista` en pesos | diferencia = contado − esperado | sí | sin receta |
| `subject-restaurante.reportes` | `GET /rest-cobro/reportes` | admin | pedir por platillo, categoría, mesero y forma | filas por día/mes/año con total | no | sin receta |
| `subject-restaurante.cfdi-un-clic` | `POST /rest-cobro/:id/factura-un-clic` | admin | cobrar con «Cobrar y facturar» (`POST /rest-cobro/:id/cobrar-y-facturar`) o, ya pagada, un clic en Facturar; consultar `GET /rest-cobro/:id/factura` | CFDI 4.0 en Facturación con los datos del cliente, de la cuenta o del cliente frecuente; segunda llamada no duplica; si falla el PAC el cobro queda y se reintenta | sí | sin receta |
| `subject-restaurante.reparto-propinas` | `GET /rest-cobro/propinas/reparto` | admin | elegir regla (directa, partes_iguales, por_ventas), fondo común y apoyo; confirmar con `POST /rest-cobro/propinas/repartir`; ver `/internal/reparto-de-propinas` | cada persona con su monto, suma exacta, una propina no se reparte dos veces | sí | sin receta |
| `subject-restaurante.utilidad` | `GET /rest-cobro/reportes/utilidad` | admin | pedir por platillo, categoría, sucursal o total; abrir `/internal/utilidad` | ventas, costo de receta, utilidad y margen; platillos sin receta marcados; gastos de caja aparte | no | sin receta |
| `subject-restaurante.reservas` | `POST /rest-reservation/reservar` | admin | reservar con hora, confirmar, sentar (abre la cuenta); sin mesa pasa a `GET /rest-reservation/espera`; cancelar promueve al primero; ver `/internal/rest-reservation` | mesa asignada o lugar en la lista de espera con tiempo estimado; sentar abre la cuenta; no llegó libera la mesa | sí | sin receta |
| `subject-restaurante.lealtad` | `POST /rest-customer/registrar` | admin | registrar cliente, ligarlo a la cuenta (`POST /rest-customer/cuenta/:check_id`), cobrar y pagar con puntos; ver `/internal/rest-customer` | puntos ganados al pagar según nivel, canje como forma de pago `puntos`, saldo e historial; anular el pago devuelve los puntos | sí | sin receta |
| `subject-restaurante.menu-sucursal` | `PUT /rest-branch/:id/precios` | admin | dar de alta sucursales, fijar precio o apagar un platillo, copiar el menú a otras sucursales y abrir `GET /rest-comanda/menu?branch_id=` | la sucursal ve su precio; las demás conservan el central | sí | sin receta |
| `subject-restaurante.consolidado` | `GET /rest-cobro/reportes/consolidado` | admin | abrir `/internal/consolidado` | una fila por sucursal con ventas, costo, utilidad, propinas y cuenta promedio, más el total de la cadena | no | sin receta |
| `subject-restaurante.factura-cliente` | `POST /rest-cobro/:id/facturar` | admin | asignar cliente con RFC y facturar la cuenta pagada | documento CFDI 4.0 en Facturación; no duplica | sí | sin receta |
| `subject-restaurante.mermas` | `POST /rest-merma` | ninguno | registrar una merma de insumo y otra de platillo con receta | folio MER, costo, salida a Almacén; resumen por motivo | sí | sin receta |
| `subject-restaurante.inventario-teorico` | `POST /rest-inventario/conteos/:id/cerrar` | ninguno | dar entrada, vender con receta, mermar, contar y cerrar | diferencia físico − teórico y valor en pesos | sí | sin receta |
| `subject-restaurante.importar-menu` | `POST /rest-importar/previsualizar` | ninguno | subir un .xlsx o CSV de Abacre, revisar y aplicar | resumen nuevos/actualizar/errores; productos en Almacén | sí | sin receta |
| `subject-restaurante.bot-whatsapp` | `POST /public/whatsapp/webhook` | ninguno | activar el bot, mandar mensajes firmados hasta confirmar | pedido público de canal whatsapp en la bandeja | sí | sin receta |
| `subject-restaurante.agregadores` | `POST /public/agregadores/rappi/webhook` | ninguno | crear la cuenta, mandar un pedido firmado de Rappi | pedido de canal rappi aceptado; estado de credenciales | sí | sin receta |

Base QA y rol semilla para recetas que muten: sin definir; las pruebas automáticas (`bun test`) corren contra el cliente de datos en memoria con la regla jsonb de Postgres (`PgJsonbStrictDataClient` en `src/test-kit.ts`).

## How to get to it (user POV)

- Menú `Restaurante` (`subject:restaurante`): Plano, Cuentas abiertas, Tomar pedido, Cocina y barra, Expeditor, Todo el día, … y Modos de operación. Cada entrada abre `/internal/<path>` gracias a su hoja (`pages[].leaf`).
- Cliente final: escanea el QR de su mesa y abre el menú público (lanzador) o la versión HTML simple `/api/p/m/subject-restaurante/public/menu-qr?t=<QR>`.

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
- Las páginas internas se abren por su segmento (`/internal/<path>`) y el detalle va en `?id=`: el lanzador no pasa tramos extra de la ruta a la app.
- UX v2 (#512): Cocina, Expeditor y Todo el día comparten las pestañas `restaurante-cocina-vistas`; Cortes, Utilidad, Propinas y Consolidado comparten `restaurante-reportes-pestanas` (ya no son feature-shell: son `nox.page` con view-list relativa). Las fotos de platillos salen del menú (`MenuItem.image`, caché de 30 s en `fotos_platillos`).
- Un tiempo 2+ sin marchar no sale en «Cocina y barra»: búscalo en Expeditor o en «Todo el día» (columna «En espera»).
- Una página sin `leaf` no tiene ruta en el lanzador (404) aunque su spec responda en `GET /pages/<id>`: probar las rutas por el registro, no solo contra la app suelta.
- En un `nox.page`, fuentes y acciones `api://` van relativas a la app: el lanzador antepone `/api/m/subject-restaurante`; la forma `api://m/subject-restaurante/…` queda duplicada (404) y la lista sale vacía sin error visible. En un `nox.feature-shell` es al revés: va absoluta (`API` de `helpers.kit.ts`).
- Columnas `json` (jsonb): el plano de datos del núcleo (Bun.SQL) rechaza booleanos y números sueltos; guardarlos codificados (ver `encode_setting_value`).
