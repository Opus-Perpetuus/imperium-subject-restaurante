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

- `salud` deja un resultado observable: `GET /health` 200 con `status: "ok"`, `ready: true`, `service: "subject-restaurante"`.
- `manifiesto` deja un resultado observable: `GET /manifest` 200 con `technicalId: "subject-restaurante"`, `public` (páginas y API anónimas) y `menu[0].id` del menú raíz.
- `plano` deja un resultado observable: `GET /rest-table/board` 200 con `data` y `total`; cada mesa trae `estado_cuenta`, `estado_servicio`, `minutos_en_estado` y `meseros`.
- `abrir-cuenta` deja un resultado observable: `POST /rest-check/open` 201 y la mesa pasa a `ocupada` en el plano.
- `pedido-qr` deja un resultado observable: `POST /public/pedidos` 201 con `revision: "pendiente"` y el pedido en la bandeja `/rest-public-order`.

### Archivos y contratos

- `src/subject.ts` — `define_subject` de `SUBJECT-restaurante`; `public` (páginas y API anónimas); depende de almacén, rh y configuración.
- `src/tables.ts` — todas las tablas `rest_*` (Postgres lo aplica el núcleo).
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
