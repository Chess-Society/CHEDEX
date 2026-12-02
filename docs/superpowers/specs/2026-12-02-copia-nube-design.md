# Copia cifrada en la nube (launcher de escritorio ↔ app Android)

Fecha: 2026-12-02 · Estado: borrador para aprobar

## Intención

Un mismo profesor usa las herramientas en el PC (launcher Cue) y en el móvil (Chedex Profesores). Quiere pasar sus datos de un dispositivo a otro sin llevar archivos a mano. La identidad es su cuenta de Lichess. Chedex no debe poder leer nada: la copia se cifra en el dispositivo con una contraseña que solo conoce el profesor.

## Objetivos

- Botón «Subir copia» y «Descargar copia» en el launcher y en la app.
- Una sola copia por cuenta de Lichess que agrupa CRM, Torneos y Seguimiento (lo que cada herramienta ya exporta en sus copias JSON).
- Cifrado de extremo a extremo. El servidor solo guarda un bloque ilegible.
- Aviso visible, junto a donde se crea la contraseña, con este texto (decidido por el usuario):
  «Si olvidas la contraseña de copia, no hay recuperación posible. Ni nosotros podremos ayudarte: es el precio de que no podamos ver nada.»

## No objetivos

- Sincronización en vivo, mezcla de cambios o resolución de conflictos. Gana la última copia subida.
- Compartir datos entre profesores o clubes.
- Recuperar la contraseña olvidada.
- Ejercicios: la base de problemas se descarga desde su origen y no se copia. Si su historial de «problemas ya usados» cabe en las copias actuales, entra. Si no, queda fuera.

## Anti-objetivos (si pasa esto, ha fallado aunque funcione)

- Que el servidor, sus registros o los de Cloudflare contengan datos legibles, la contraseña o una clave derivada.
- Que descargar una copia borre los datos locales sin avisar antes ni dejar una copia local previa.
- Que una copia de un formato no compatible estropee los datos de una herramienta.

## Restricciones

- Servidor: el Worker de chedex.app (`worker/index.js`, `server/`), con la base Turso/libsql que ya usa (`server/store.js`, tablas `chedex_v2_*`). Sin R2 ni servicios nuevos.
- Launcher: Cue (Electron). Su acceso actual es un código vinculado que genera chedex.app/launcher (`Cue/src/access.js`, `/api/launcher/token` y `/verify` en `server/launcher-api.js`), y solo vale para cuentas de la lista de acceso.
- App: Capacitor 8 y sin inicio de sesión. Quien compra en Play no está en la lista de acceso del launcher.
- Cifrado: WebCrypto estándar, disponible en Electron y en el WebView de Android. PBKDF2-SHA-256 con 600.000 iteraciones y sal aleatoria de 16 bytes. AES-256-GCM con IV de 12 bytes.
- Formato del sobre (JSON): `{ v: 1, kdf: "PBKDF2-SHA256", iter, salt, iv, ct }` en base64url. El texto claro es `{ v: 1, createdAt, device: "pc"|"android", app: <versión>, tools: { crm, torneos, seguimiento } }`.
- Tamaño máximo por cuenta: 10 MB por sobre. Se guardan la copia actual y la anterior.
- Antes de que salga, hay que actualizar la política de la app (`server/legal-content.js` y `/privacidad-app`), la del launcher y el formulario de seguridad de datos de Play: chedex.app guarda una copia cifrada que no puede leer, asociada al ID de Lichess.

## Enfoques considerados

- **A. Una copia única por cuenta (elegido).** Un solo sobre con todas las herramientas, dos botones y un estado. Es lo más simple de usar y de mantener.
- B. Una copia por herramienta. Permite restaurar por partes, pero triplica la interfaz y el código para poca ganancia.
- C. Sin servidor: el profesor se lleva el archivo cifrado él mismo. Cero servidor, pero pierde la comodidad de «en la nube», que era justo lo que se quería.

## Diseño

### Servidor (CHEDEX)

- Tabla `chedex_v2_cloud_backups (lichess_id TEXT, slot INTEGER CHECK (slot IN (0,1)), envelope TEXT, size INTEGER, created_at INTEGER, device TEXT, PRIMARY KEY (lichess_id, slot))`. El slot 0 es la copia actual y el 1 la anterior.
- Tabla `chedex_v2_backup_tokens (token_hash, lichess_id, username, created_at)`, igual que `chedex_v2_launcher_tokens`. Vale para cualquier cuenta de Lichess, sin lista de acceso.
- Página `chedex.app/copia`: el profesor inicia sesión con Lichess (el OAuth que ya existe) y pulsa «Generar código para la app». Se muestra el código una vez, como el código del launcher.
- API (rutas nuevas en un módulo `server/backup-api.js`):
  - `POST /api/backup/token`: necesita sesión web y crea un código de copia (máximo 5 por cuenta, como en el launcher).
  - `GET /api/backup`: devuelve los metadatos de la copia actual (fecha, tamaño, dispositivo) o 404.
  - `GET /api/backup/data`: devuelve el sobre.
  - `PUT /api/backup`: recibe el sobre, pasa la copia actual al slot 1 y guarda la nueva en el 0. Comprueba la forma del sobre (campos y base64url) y el tamaño, sin descifrar.
  - `DELETE /api/backup`: borra las dos copias de la cuenta.
  - Autenticación: `Authorization: Bearer <código>`, con código de copia o del launcher.
  - Límite de peticiones por IP y por cuenta, como en `/api/launcher/verify`.
- Los registros nunca incluyen el cuerpo. Cloudflare tiene `invocation_logs: false`.
- Una cuenta sin actividad en 12 meses se borra en el cron horario. Va a la política.

### Cliente común (mismo módulo en Cue y en la app)

- `cloud-backup.js` con `seal(plain, password)` y `open(envelope, password)` (WebCrypto) y `collect()` / `apply(plain)`, que llaman a la exportación e importación de copia que ya tiene cada herramienta.
- Contraseña de copia: mínimo 10 caracteres, se pide dos veces la primera vez y no se guarda en ningún sitio. Al subir, se pide cada vez. Recordarla en el dispositivo queda fuera por ahora.
- Descargar: muestra la fecha y el dispositivo de la copia y avisa de que sustituye los datos de este dispositivo. Antes de aplicar, guarda una copia local automática de lo actual con el sistema de copias que ya existe. Si la contraseña es incorrecta (falla GCM), dice «Contraseña incorrecta» y no toca nada.
- Compatibilidad: si una herramienta no reconoce su parte, se salta solo esa herramienta, las demás se aplican y se avisa de cuál falló.

### Launcher (Cue)

- Pantalla de Perfil o Ajustes: sección «Copia en la nube» con los botones Subir y Descargar, la fecha de la última copia y el aviso.
- Usa el código de launcher ya vinculado. No pide un segundo código.

### App (Chedex Profesores)

- Perfil: sección «Copia en la nube». La primera vez pide pegar el código de chedex.app/copia, con un botón que abre esa página en el navegador. Guarda el código en Preferences, igual que el resto de ajustes.
- Las mismas acciones y el mismo aviso que en el launcher.
- Nueva versión en Play y ficha y formulario de datos actualizados.

## Decisiones tras la revisión (las tomé yo; el usuario puede corregirlas)

- Formatos comprobados el 2026-12-02: las copias de CRM y Torneos son idénticas en Cue y en la app (`VERSION = 1`, el mismo `parseBackup`). En Cue hay que añadir la exportación y la importación como texto, porque hoy solo trabaja con archivos.
- Restauración de todo o nada: primero se validan todas las partes y, si alguna falla, no se aplica ninguna. Así se evita que Seguimiento quede enlazado (`crm:<id>`) con un CRM distinto. Esto sustituye a la regla de «saltar solo esa herramienta».
- Al subir, si ya hay una copia, se intenta abrir con la contraseña escrita. Si no la abre, se avisa: «Esta contraseña no abre tu copia actual. ¿Sustituirla de todos modos?». Así se evita mezclar contraseñas por una errata.
- El código del launcher sirve para las copias mientras exista. Si se retira el acceso al launcher, sus códigos se borran (como hasta ahora) y Cue se bloquea. El profesor sigue pudiendo descargar su copia con un código de chedex.app/copia, así que no la pierde. Revisado el 2026-12-02: se mantiene el borrado de códigos al retirar el acceso, por seguridad.
- Seguimiento no sube su caché de Lichess, porque se puede volver a pedir y es la parte que más pesa.
- Seguimiento entra en la copia (decisión del usuario). Hoy no tiene copias en ninguna de las dos apps, así que hay que añadirle, en Cue y en la app: exportar como texto (alumnos añadidos a mano, objetivos y ajustes; sin `cache`), importar con validación y copia local previa antes de sustituir. El formato es el mismo `version: 1` en las dos. Al importar, Cue debe conservar los campos que no conozca, como ya hace la app.

## Lo que queda a criterio de quien lo construya

- La organización interna de los módulos y de las pruebas.
- Los textos de la interfaz, salvo el aviso.
- Si la página `/copia` reutiliza la plantilla de `/launcher`.

## Riesgos

- Contraseña olvidada: la copia se pierde. Es lo aceptado y por eso va el aviso.
- Formatos de copia de Cue y de la app: el código de la app se copió de Cue, pero no se ha comprobado que sean idénticos. Es lo primero que hay que verificar.
- El código de copia es un secreto de portador: quien lo tenga puede borrar o sustituir la copia, pero no leerla.
- Cue se modifica, cuando hasta ahora el proyecto móvil no lo tocaba.
