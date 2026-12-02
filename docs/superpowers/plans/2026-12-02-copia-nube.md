# Copia cifrada en la nube · plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Un profesor sube desde el launcher Cue o desde la app Android una copia cifrada en el propio dispositivo (CRM, Torneos y Seguimiento) a chedex.app, y la descarga en el otro dispositivo.

**Architecture:** El servidor de chedex.app guarda un sobre cifrado por cuenta de Lichess, sin poder leerlo (2 slots: actual y anterior). Un módulo de cifrado común, con el mismo archivo copiado en la app y en Cue, sella y abre los sobres con WebCrypto. Cada cliente junta las copias de texto de sus herramientas en un paquete, lo cifra y lo sube. Al descargar, valida todas las partes y después las aplica todas o ninguna.

**Tech Stack:** Cloudflare Worker con Turso/libsql (CHEDEX), Electron (Cue), Capacitor 8 (chedex-profesores) y WebCrypto. Las pruebas usan `node --test` o los scripts de prueba de cada repo.

**Spec:** `docs/superpowers/specs/2026-12-02-copia-nube-design.md` (en CHEDEX). Leerlo entero antes de empezar cualquier tarea.

## Repos

- CHEDEX: `C:\Users\tomih\Desktop\CHEDEX` (`npm test`, `npm run check`).
- App: `C:\Users\tomih\Desktop\chedex-profesores` (`npm test`; la rama de trabajo es `feat/profesores-v1`, que se sube a `origin/main`).
- Launcher: `C:\Users\tomih\Desktop\Cue` (`npm test`, rama `main`).

## Global Constraints

- Cifrado: PBKDF2-SHA-256 con 600.000 iteraciones, sal de 16 bytes, AES-256-GCM e IV de 12 bytes. Todo con `globalThis.crypto.subtle`, nada de bibliotecas.
- Sobre: `{ "v": 1, "kdf": "PBKDF2-SHA256", "iter": 600000, "salt": b64url, "iv": b64url, "ct": b64url }`.
- Paquete en claro: `{ v: 1, createdAt: ISO, device: "pc"|"android", app: "<versión>", tools: { crm: <texto copia>, torneos: <texto copia>, seguimiento: <texto copia> } }`. Cada parte es el texto exacto de la copia de esa herramienta (`VERSION = 1`).
- La contraseña de copia tiene un mínimo de 10 caracteres y no se guarda nunca, ni en disco, ni en registros, ni en el servidor.
- Aviso literal, visible donde se escribe la contraseña: «Si olvidas la contraseña de copia, no hay recuperación posible. Ni nosotros podremos ayudarte: es el precio de que no podamos ver nada.»
- Tamaño máximo del sobre: 10 MB (10 485 760 bytes del texto JSON).
- El código de copia y el del launcher son de 43 caracteres base64url y se guardan con hash, como `chedex_v2_launcher_tokens`.
- Español en todos los textos. Commits terminados en `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. No publicar, desplegar ni subir a GitHub: eso lo decide el usuario.

## Review Focus

1. Descargar con una contraseña equivocada: «Contraseña incorrecta» y ningún dato local cambia.
2. Una copia con una parte inválida, por ejemplo Seguimiento corrupto: no se aplica ninguna parte.
3. Descargar en Cue con una ventana de herramienta abierta: hay que rechazarlo con «Cierra las herramientas antes de descargar la copia». La ventana abierta sobrescribiría los datos al guardar.
4. Subir con una contraseña que no abre la copia actual: aviso y confirmación antes de sustituirla.
5. Código revocado o inexistente: 401, y la interfaz pide uno nuevo sin borrar datos.

---

### Task 1: API de copias en el servidor (CHEDEX)

**Files:**
- Create: `server/backup-api.js`, `test/backup-api.test.js`
- Modify: `server/api.js` (montarlo igual que `createLauncherApi`), `server/store.js` (tablas y limpieza)

**Interfaces:**
- Produces (contrato HTTP que usan las tareas 5 y 6):
  - `POST /api/backup/token`: con sesión web y `writeAllowed`. Responde 201 `{ token }`. Máximo 5 por cuenta, se borran los más antiguos.
  - Auth del resto: `Authorization: Bearer <token>`. Primero busca en `chedex_v2_backup_tokens` y después en `chedex_v2_launcher_tokens`, sin cruzar con `launcher_access`. Sin coincidencia responde 401 `{ error }`.
  - `GET /api/backup`: 200 `{ createdAt, size, device, app }` o 404.
  - `GET /api/backup/data`: 200 `{ envelope, createdAt, device, app }` o 404.
  - `PUT /api/backup` con body `{ envelope: string, device: "pc"|"android", app: string }`: pasa el slot 0 al 1, guarda en el 0 y responde 200 `{ createdAt, size }`. Responde 413 si mide más de 10 MB y 400 si el sobre no tiene la forma de las Global Constraints (parsea el JSON y comprueba campos y base64url, sin descifrar).
  - `DELETE /api/backup`: borra los dos slots y responde 200 `{ ok: true }`.
  - CORS solo en `/api/backup` y `/api/backup/data`: origen permitido `https://localhost` (WebView de Capacitor), métodos GET, PUT, DELETE y OPTIONS, cabeceras `Authorization` y `Content-Type`. `/api/backup/token` no lleva CORS.
  - Límites: 60 peticiones cada 10 min por IP (patrón de `/api/launcher/verify`) y 30 PUT por hora por cuenta. Al pasarse, 429.
- Tablas: `chedex_v2_backup_tokens (token_hash TEXT PRIMARY KEY, lichess_id TEXT NOT NULL, username TEXT NOT NULL, created_at INTEGER NOT NULL)` y `chedex_v2_cloud_backups (lichess_id TEXT NOT NULL, slot INTEGER NOT NULL CHECK (slot IN (0,1)), envelope TEXT NOT NULL, size INTEGER NOT NULL, device TEXT NOT NULL, app TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (lichess_id, slot))`.
- Limpieza (cron que ya existe): borrar las copias y los códigos de copia de cuentas cuya copia más reciente tenga más de 365 días.

- [ ] Pruebas en `test/backup-api.test.js`, siguiendo el estilo de `test/launcher-api.test.js`: token con sesión, 401 sin token o con uno inválido, el token del launcher vale aunque se borre la fila de `launcher_access`, ida y vuelta PUT/GET/data, la rotación deja la copia anterior en el slot 1, 413 con 10 485 761 bytes, 400 con un sobre sin `iv`, DELETE, preflight CORS desde `https://localhost` permitido y desde otro origen no, 429 al pasarse del límite y la limpieza a los 365 días.
- [ ] Comprobar que fallan, implementar y dejar `npm test` y `npm run check` en verde.
- [ ] Commit.

### Task 2: Página /copia y textos legales (CHEDEX)

**Files:**
- Create: la página `public/copia.html` con su JS. Reutilizar el patrón de `public/launcher.html` y `public/launcher-ui.js` y su login de Lichess.
- Modify: `public/routes.js` (`'/copia'`), `server/legal-content.js` (política de la app y del launcher, con revisión nueva con fecha), `scripts/render-legal.mjs` si hace falta, los html legales regenerados y `test/legal.test.js` y `test/routes.test.js`.

**Interfaces:**
- Consumes: `POST /api/backup/token` (tarea 1).
- La página: sin sesión muestra «Entrar con Lichess». Con sesión explica para qué sirve y tiene el botón «Generar código para la app», que muestra el código una sola vez con un botón de copiar. Incluye el aviso literal de las Global Constraints.
- Legal: chedex.app guarda, asociada al ID de Lichess, una copia cifrada en el dispositivo que no puede leer (copia actual y anterior). Se borra a los 12 meses sin actividad, y también con el botón «Borrar copia de la nube». Sin contraseña no hay recuperación.

- [ ] Pruebas de ruta y de texto legal (el texto nuevo aparece y la fecha de revisión cambia). Implementar, dejar `npm test` y `npm run check` en verde y hacer commit.

### Task 3: Módulo de cifrado común (app y después Cue)

**Files:**
- Create: `chedex-profesores/src/shared/cloud-crypto.js`, `chedex-profesores/test/cloud-crypto.test.js` y `test/fixtures/cloud-envelope.json`, un sobre generado una vez con la contraseña `contraseña-de-prueba-1` y el texto `{"hola":"mundo ñ"}`.

**Interfaces:**
- Produces: `seal(plainText: string, password: string, { iter = 600000 } = {}) → Promise<string>` (JSON del sobre) y `open(envelopeText: string, password: string) → Promise<string>`. `open` lanza `Error` con `code = 'WRONG_PASSWORD'` cuando falla GCM y `code = 'BAD_ENVELOPE'` cuando la forma no es válida.
- ESM sin dependencias. Cue lo usa con `import()` dinámico o con una copia CommonJS idéntica en lógica: decide el implementador de la tarea 6, pero la prueba del fixture tiene que pasar en los dos repos.

- [ ] Pruebas: ida y vuelta, contraseña equivocada con `WRONG_PASSWORD`, sobre manipulado en `ct` con `WRONG_PASSWORD`, sobre sin `salt` con `BAD_ENVELOPE`, el fixture se abre, y dos `seal` del mismo texto dan sal e IV distintos. Para que las pruebas vayan rápidas, usar `iter` bajo salvo en la del fixture. Implementar, `npm test` y commit.

### Task 4: Copias de Seguimiento (app y Cue)

**Files:**
- Modify: `chedex-profesores/src/tools/seguimiento/store.js` y `Cue/src/tools/seguimiento/store.js`, más sus pruebas (`test/seguimiento*.test.js` de cada repo).

**Interfaces:**
- Produces en los dos stores: `exportBackup() → Promise<{ name, text }>` en la app (igual que CRM) y `exportText() → string` en Cue; `importBackup(text)` en la app e `importText(text)` en Cue. El texto lleva `{ version: 1, ...datos sin cache }`, con `JSON.stringify(obj, null, 1)` como CRM. La importación valida con el `sanitize` que ya existe y lanza error si no es válido. Antes de sustituir guarda una copia local `seguimiento/backups/previa-<fecha>.json` (máximo 7, como CRM).
- Cue al importar conserva los campos desconocidos de primer nivel, igual que la app.

- [ ] Pruebas en los dos repos: exporta sin `cache`, ida y vuelta de un texto, rechazo de JSON inválido sin tocar los datos, se crea la copia previa y conserva los campos desconocidos. Implementar, `npm test` en los dos y un commit por repo.

### Task 5: Copia en la nube en la app (chedex-profesores)

**Files:**
- Create: `src/shared/cloud-backup.js` (cliente HTTP, `collect` y `apply`) y `test/cloud-backup.test.js`
- Modify: `src/shell/index.html`, `src/shell/shell.js` y `src/shell/shell.css` (sección «Copia en la nube» en Perfil), `package.json` y `android/app/build.gradle` (1.0.9, código 10)

**Interfaces:**
- Consumes: el contrato HTTP de la tarea 1, `seal` y `open` de la tarea 3, el `exportBackup` e `importBackup` de CRM y Torneos que ya existen y los de Seguimiento de la tarea 4.
- `collect() → plain` y `apply(plain)`. `apply` primero valida las 3 partes con el parser de cada herramienta, sin escribir nada. Si alguna falla, lanza un error que dice cuál y no aplica ninguna. Si todas valen, las importa, y cada importación ya deja su copia local previa.
- El código de copia se guarda en el almacenamiento de la app fuera de las copias de herramienta, y no se incluye nunca en el paquete.
- Interfaz: el campo del código lleva el enlace «Conseguir código» a `https://chedex.app/copia`. Hay botones Subir, Descargar y Borrar copia de la nube, y una línea con la fecha y el dispositivo de la última copia. La contraseña se pide dos veces la primera vez que se sube. El aviso literal va junto al campo de contraseña. Al descargar se muestra la fecha y el dispositivo de la copia y se pide confirmar «Sustituir los datos de este móvil».
- Al subir con una copia existente: se descarga y se intenta `open` con la contraseña. Si da `WRONG_PASSWORD`, se avisa con «Esta contraseña no abre tu copia actual. ¿Sustituirla de todos modos?».

- [ ] Pruebas con `fetch` y almacenamiento falsos: ida y vuelta collect → seal → open → apply que deja los datos iguales; apply con Seguimiento inválido no cambia nada; 401 da un error «código no válido» y conserva los datos; contraseña equivocada al descargar no cambia nada; subir sobre una copia con otra contraseña pide confirmación. Implementar, `npm test` y commit.
- [ ] Comprobar en el emulador (AVD `Medium_Phone_API_37.0`) que la sección aparece en Perfil. La subida real depende del despliegue de la tarea 1, que no se hace sin el usuario.

### Task 6: Copia en la nube en el launcher (Cue)

**Files:**
- Create: `src/cloud-backup.js` (proceso principal: cliente HTTP, collect y apply), `src/cloud-crypto.js` (de la tarea 3) y `test/cloud-backup.test.js` (añadirlo al script `test` de `package.json`)
- Modify: los `store.js` de CRM y Torneos de Cue (añadir `exportText()` e `importText(text)` junto a `exportTo` e `importFrom`, reutilizando su lógica), `main.js` (IPC `cloud:status|upload|download|delete`), `src/launcher/preload.js`, `index.html`, `launcher.js` y `launcher.css` (sección en Perfil), y la versión en `package.json` (1.7.1).

**Interfaces:**
- Consumes: el contrato HTTP de la tarea 1, la tarea 3 (con el mismo fixture en `test/fixtures/cloud-envelope.json`) y la tarea 4.
- Auth: el código del launcher ya vinculado, que se lee desde `access.js` sin exponerlo al renderer.
- `apply` hace lo mismo que en la tarea 5: valida todo y aplica todo o nada. Antes rechaza la descarga si hay alguna ventana de herramienta abierta (Review Focus 3).
- La interfaz y los textos son los de la tarea 5, con «este PC» en lugar de «este móvil».

- [ ] Pruebas: los mismos casos que en la tarea 5 más el rechazo con una herramienta abierta, el fixture que se abre y la ida y vuelta de `exportText` e `importText` de CRM y Torneos. Implementar, `npm test` y commit.

---

## Orden y paralelismo

- Las tareas 1 y 2 (CHEDEX) van en serie entre ellas.
- Las tareas 3 y 4 son independientes de la 1 y la 2.
- La tarea 5 necesita la 3 y la 4, y la tarea 6 también. La 5 y la 6 están en repos distintos y pueden ir en paralelo.
- Al acabar, falta la prueba de extremo a extremo (subir desde el emulador y descargar en Cue), que necesita desplegar CHEDEX. Antes hay que preguntar al usuario.

## Riesgos

- Turso puede tener un límite de tamaño por fila o por petición inferior a 10 MB. Hay que comprobarlo en la tarea 1 con una prueba real antes de desplegar.
- Play: la 1.0.9 exige actualizar el formulario de seguridad de datos (copia cifrada en chedex.app, asociada al ID de Lichess). Lo hace el usuario.
