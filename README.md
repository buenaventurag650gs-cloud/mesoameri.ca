# mesoamerica — Cloudflare Worker

Digest de licitaciones de Mesoamérica (México sur, Guatemala, Belice, El Salvador,
Honduras, Nicaragua, Costa Rica, Panamá, República Dominicana). Corre como
Cloudflare Worker con D1 (SQLite serverless) y Cron Trigger diario.

Mismo patrón que CelesteApp: Worker servido en `mesoamerica.<tu-subdominio>.workers.dev`,
mapeable a dominio propio después.

## Arquitectura

```
Cron Trigger (diario 7am CR)
      ↓
scheduled() handler
      ↓
┌──────────────────────┐
│ Fetchers             │ → sicop_cr (todosloscontratos.cr OCDS)
│                      │   ungm (UN Global Marketplace)
│                      │   [guatecompras, bcie, ... próximos]
└──────────────────────┘
      ↓
Classifier (keywords por categoría, word boundaries — sin categoría = "Sin categoría")
      ↓
D1 upsert — se guarda TODO, clasificado o no (dedupe por source+id, trackea nuevo/actualizado/sin cambios)

fetch() handler
      ↓
┌─ GET /                 → HTML digest con filtros por país
├─ GET /?country=CR      → filtrado
├─ GET /api/vigentes.json → JSON para integración
├─ GET /api/runs.json    → últimas corridas (debug)
└─ POST /admin/run       → dispara pipeline manual (requiere token)
```

## Despliegue (dos caminos)

### Camino A: desde el dashboard de Cloudflare (recomendado si ya tenés GitHub)

1. Repo ya está en GitHub ✓
2. En el dashboard de Cloudflare: **Workers & Pages → Create → Connect to Git**,
   elegís el repo `mesoamerica`.
3. Cloudflare detecta `wrangler.toml` y configura build/deploy automático.
4. **Crear D1**: en el dashboard, **Workers & Pages → D1 → Create database**,
   nombre `mesoamerica-db`.
5. **Pegar el database_id** del D1 recién creado en `wrangler.toml` (línea
   `database_id = "REPLACE_WITH_D1_ID_AFTER_CREATE"`) y hacer commit → push.
6. **Crear las tablas**: desde el dashboard de D1, pestaña **Console**, pegar
   el contenido de `schema.sql` y ejecutar. Después `samples/seed.sql` para
   datos demo.
7. **Secrets**: en el worker, **Settings → Variables → Encrypt variable**,
   agregar `ADMIN_TOKEN` (string random) y `CONTACT_EMAIL`.
8. El cron ya quedó configurado en `wrangler.toml` — se activa solo.

### Camino B: desde la terminal con wrangler (más rápido si ya conocés CLI)

```bash
npm install
wrangler d1 create mesoamerica-db
# → copiar database_id al wrangler.toml
npm run db:init:remote
wrangler d1 execute mesoamerica-db --remote --file=./samples/seed.sql
wrangler secret put ADMIN_TOKEN
wrangler secret put CONTACT_EMAIL
npm run deploy
```

## Verificar

```bash
# Ver el digest en el navegador
open https://mesoamerica.<tu-subdominio>.workers.dev/

# Disparar el pipeline manualmente
curl -X POST https://mesoamerica.<tu-subdominio>.workers.dev/admin/run \
     -H "x-admin-token: <ADMIN_TOKEN>"

# Ver últimas corridas
curl https://mesoamerica.<tu-subdominio>.workers.dev/api/runs.json | jq

# Logs en vivo (solo con CLI)
npm run tail
```

## Países cubiertos

México (sur), Guatemala, Belice, El Salvador, Honduras, Nicaragua, Costa Rica,
Panamá y República Dominicana. El fetcher de UNGM ya pregunta por todos ellos.

## Qué queda por confirmar al conectar con las fuentes reales

Los dos fetchers que existen tienen placeholders razonables pero no verificados
contra producción:

1. **`src/fetchers/sicop_cr.ts`** — endpoint OCDS de todosloscontratos.cr.
   Asume `GET /api/ocds/releases?page=N&size=100`.
2. **`src/fetchers/ungm.ts`** — endpoint de búsqueda de UNGM.
   Asume `POST /Public/Notice/Search` con JSON.

Después de la primera corrida vía `/admin/run`, revisar `/api/runs.json` para
ver qué fetcher falló y con qué mensaje.

## Fetchers por agregar (orden sugerido)

1. **BCIE** — adquisiciones.bcie.org bloquea scraping directo (confirmado);
   su portal de datos abiertos (datosabiertos.bcie.org) solo tiene el plan de
   adquisiciones, no licitaciones vigentes — descartado por ahora
2. **México sur** — no hay fuente federal usable (CompraNet no publica en el
   estándar OCDS); lo que sí existe son portales estatales sueltos, entre
   ellos Yucatán (INAIP) y Quintana Roo (SESAEQROO, vía Plataforma Digital
   Nacional) — habría que conectarlos estado por estado
3. **El Salvador, Nicaragua y Belice** — ninguno publica en el estándar OCDS
   (no existen extractores para ellos en kingfisher-collect, la herramienta
   oficial de Open Contracting). COMPRASAL (SV) es un sistema a la medida de
   2004 y requiere sesión. Habría que raspar los portales página por página

Ya agregados: SICOP CR (`sicop_cr.ts`), **PanamaCompra V3** (`panama_dgcp.ts`
— API REST real en `apisv3.panamacompra.gob.pa/busqueda/proceso-lista-publico`,
sin login; el portal de datos abiertos OCDS de Panamá dejó de actualizarse a
mediados de 2024, así que no se usó), **Guatecompras** (`guatecompras.ts` —
OCDS del Ministerio de Finanzas; a diferencia de SICOP/Panamá no tiene API de
búsqueda en vivo, publica un ZIP mensual con TODO el país sin filtrar, así
que el filtrado pesado se hace aparte en GitHub Actions — ver
`scripts/actualizar_guatecompras.py` y
`.github/workflows/actualizar_guatecompras.yml` — y el Worker solo lee el
resultado ya filtrado en `data/guatecompras_vigentes.json`, igual que hace
OBSERVA con sus indicadores), **HonduCompras** (`honducompras.ts` — OCDS de
ONCAE, mismo patrón que Guatecompras: ZIP anual con todo el país, filtrado
aparte en GitHub Actions — ver `scripts/actualizar_honducompras.py` y
`.github/workflows/actualizar_honducompras.yml`, resultado en
`data/honducompras_vigentes.json`. Fuente directa:
`181.210.15.175/datosabiertos/HC1/` — una IP del gobierno hondureño, sin
CDN, intermitente: si un día está caída, el robot simplemente no actualiza
el archivo ese día y reintenta al día siguiente, sin romper lo que ya
había), **República Dominicana** (`dominicana_dgcp.ts` — API de datos
abiertos de la DGCP, con filtros reales del lado del servidor: una sola
llamada trae la ventana completa, igual que Panamá y sin robot de por medio.
Es la fuente más rica: monto estimado con divisa, fecha de cierre, apertura
de sobres y enlace directo a la ficha. Corre en su **propio cron a las 12:30
UTC**, no en la corrida diaria, porque esa ya usa 49 de las 50 llamadas que
permite el plan gratuito), **UNGM** (`ungm.ts` — el portal común de compras
de la ONU, donde publican más de 30 organismos: UNOPS, FAO, UNICEF, OIT,
OIM, OMS/OPS, CEPAL… Medido en dic-2026: 86 avisos vigentes en la región, de
los cuales solo 11 eran del PNUD, o sea ~75 que antes no veíamos. No tiene
API: hay que abrir sesión, sacar un token antifalsificación y leer ~540 KB
de HTML, así que va por robot diario — ver `scripts/actualizar_ungm.py` y
`.github/workflows/actualizar_ungm.yml`. Es la fuente **más frágil** de
todas: si UNGM rediseña su página de resultados, deja de encontrar los
campos; por eso, si una corrida no extrae nada, no toca el archivo anterior.
Su lector tiene prueba con HTML real en `scripts/tests/ungm_muestra.html`),
BID, PNUD y Banco Mundial.

**Evaluadas y descartadas:** CAF (banco de desarrollo de América Latina)
publica solo sus compras internas — computadoras, SAP, su propio edificio en
Panamá, el comedor de su sede — como PDFs sueltos y por correo; las
licitaciones de los proyectos que financia las saca cada país por su sistema
nacional, que ya cubrimos. BCIE bloquea el scraping y su portal de datos
abiertos solo tiene el plan de adquisiciones.

## Fase 1 — adjudicaciones de SICOP CR (herramienta propia)

Costa Rica no tiene datos abiertos en el estándar internacional (solo el
Poder Judicial, no SICOP), así que no hay forma de retro-llenar historia como
con Guatemala/Honduras/RD. En cambio, se hace seguimiento hacia adelante de
los concursos que el clasificador ya marca como relevantes: cuando cierran,
se consulta quién ganó.

Dos llamadas por concurso cerrado, las dos sin sesión ni cookies (confirmado
en vivo el 23/12/2026), así que corre dentro del propio Worker — no hace
falta robot de GitHub Actions:

1. El mismo detalle que ya usa `enrichSicopCr` (`findPublishedById`) dice si
   el concurso ya se resolvió (`adjudicacionDocNo` deja de venir vacío) y si
   hubo ganador (`adjudicatarioHistCountValid`).
2. Si hubo ganador, se pide el **Expediente** (`moduloPcont/pcont/ctract/es/
   CE_CEJ_ESQ002.jsp?cartelNo=...&cartelSeq=...` — módulo viejo de SICOP, HTML
   generado en el servidor) y se parsea con regex: nombre del adjudicatario,
   número de contrato, monto, fecha, vigencia y estado.

Ver `checkSicopCrAward()` en `src/fetchers/sicop_cr.ts`. Corre en el cron de
cada 2 horas (`checkAwardsBacklog` en `src/index.ts`, límite de 15 por
corrida para no competir con el presupuesto de `enrichBacklog`), y también a
mano por `POST /admin/awards` (requiere `ADMIN_TOKEN`). Un concurso que
SICOP nunca resuelve públicamente se deja de reintentar después de ~60
intentos (unos 5 días).

Resultado guardado en `raw._adjudicacion` de cada licitación, y expuesto en
`GET /api/adjudicaciones.json` y `GET /api/adjudicaciones.csv` (mismo
filtro `?country=` que `/api/vigentes.*`). Cuando hay ganador, el `status`
del registro pasa a `adjudicada` (sale de `/api/vigentes.json`); si se
resuelve como desierto/infructuoso, pasa a `desierta`.

Pendiente (no construido todavía): el nombre del adjudicatario llega sin
cédula jurídica ni persona de contacto — esos datos están en una página más
(el "Acto Final", enlazado desde el Expediente), que también trae el detalle
línea por línea de qué se adjudicó a qué precio. Se deja para una fase
siguiente si hace falta ese nivel de detalle.

Agregar un fetcher nuevo = un archivo en `src/fetchers/` que exporta
`async function fetchX(env: FetcherEnv): Promise<Licitacion[]>` y
una entrada en el array `FETCHERS` en `src/fetchers/index.ts`.
El pipeline no necesita otros cambios.

## Afinar el clasificador

Diccionarios en `src/classifier.ts` (`CATEGORIES`). Para agregar un tema
nuevo o términos nuevos no hay que tocar nada más que ese archivo —
etiquetas visibles (nombre del chip/checkbox) en `CAT_LABEL` dentro de
`src/digest.ts`.

El digest muestra TODO lo que traen las fuentes (vigentes de cualquier
tema, incluso sin clasificar — esas caen en el chip "Sin categoría").
La clasificación por tema ya no filtra qué se guarda: solo alimenta
los botones de filtro del digest y el filtro por tema del correo.

## Costos esperados

- **Workers**: dentro del free tier (100k requests/día).
- **D1**: free tier cubre 25M reads/mes y 50k writes/día.
- **Cron triggers**: incluidos.

Total probable: $0/mes.
