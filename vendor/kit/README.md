# @opus-perpetuus/imperium-core-kit

Contratos TypeScript y runtime de **apps Imperium** (descriptores UI, manifest,
envelopes, `define_subject` / `serve_subject`).

Paquete: `@opus-perpetuus/imperium-core-kit`. Una app = un repo
`imperium-subject-<slug>` + imagen GHCR. La app no abre Postgres; el núcleo
aplica el DDL.

La carpeta `src/kirlet/` es el runtime interno. El autorío Imperium usa los
alias de `src/index.ts`: `define_subject`, `serve_subject`,
`assert_subject_conformance`, `SubjectTableDecl`.

## Superficie (Node)

```ts
import {
  define_subject,
  define_module,
  define_crud,
  define_routes,
  serve_subject,
  create_subject_test_context,
  assert_subject_conformance,
} from "@opus-perpetuus/imperium-core-kit";

export const SUBJECT = define_subject({
  id: "SUBJECT-demo",
  name: "Demo",
  compat: { nox: ">=13.83.0", kit: "^13.0.0" },
  // Núcleo y front mínimos (I+D #432): la autoactualización no aplica esta
  // versión en un servidor más viejo (needs_core / needs_front). Usar la más
  // baja que ya corren todos los servidores y subirla solo cuando la app
  // empiece a depender de algo más nuevo.
  requires: { core: "13.83.0", front: "13.83.0" },
  modules: [
    define_module({
      resource: "notes",
      labels: { singular: "Note", plural: "Notes" },
      routes: define_crud({
        resource: "notes",
        fields: { title: { type: "string", required: true, search: true } },
      }),
      tables: [/* SubjectTableDecl[] */],
    }),
  ],
});

serve_subject(SUBJECT);
```

Angular importa `@opus-perpetuus/imperium-core-kit/browser` (sin `node:crypto`).

## Datos de prueba (`feature_map_test`)

Toda tabla de una app hereda el marcado de las corridas de feature map sin
declarar nada:

- **Columna.** El DDL del kit (`schema.ts`) agrega a cada `SubjectTableDecl`
  `feature_map_test BOOLEAN NOT NULL DEFAULT COALESCE(current_setting('imperium.feature_map_test', true) = 'on', false)`
  (en el CREATE y como `ADD COLUMN IF NOT EXISTS` en las tablas viejas). No la
  declares en `columns`; si ya la declaras, el kit no la duplica.
- **Marca.** `serve_subject` corre cada petición con la cabecera
  `x-imperium-feature-map-test: 1` dentro de un contexto, y
  `HttpKirletDataClient` la reenvía al núcleo en cada llamada al plano de datos.
  El núcleo enciende `imperium.feature_map_test` en la transacción del INSERT y el
  DEFAULT marca la fila. Funciona igual para `define_crud` y para rutas propias,
  mientras escriban por el cliente de datos del kit.
- **Trabajo fuera de la petición** (un `setTimeout`, una cola): el contexto se
  hereda solo si la tarea nace dentro de la petición. Para algo que no nace ahí,
  envuélvelo: `run_with_feature_map_test(true, () => …)` (de
  `src/kirlet/feature-map-test.ts`), o manda `feature_map_test_headers()` si
  llamas al núcleo con `fetch` propio.
- **No escribas el campo** en el body: el núcleo lo ignora. La purga la hace el
  núcleo (`POST /api/feature-map-test/purge`) al terminar `yarn flow run`.
- Requiere el kit vendorizado nuevo (`yarn subjects:kit-sync`). Ficha:
  `docs/skills/verify-imperiumsic/features/feature-map-test.md` del monorepo.

## Build / test

```bash
bun run build
bun test src
```
