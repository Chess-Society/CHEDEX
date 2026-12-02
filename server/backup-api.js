// Copia cifrada en la nube: el servidor guarda el sobre tal cual, sin poder leerlo.
class Problem extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, text) => { throw new Problem(status, text); };
const MAX_TOKENS = 5;
const MAX_SIZE = 10485760;
const APP_ORIGIN = 'https://localhost'; // WebView de Capacitor
const CORS_PATHS = ['/api/backup', '/api/backup/data'];
const b64url = (value, length) => typeof value === 'string' && (length ? value.length === length : value.length % 4 !== 1) && /^[A-Za-z0-9_-]+$/.test(value);
const KEYS = 'ct,iter,iv,kdf,salt,v';

// Comprueba la forma del sobre sin descifrarlo. El ct incluye la etiqueta GCM de 16 bytes (22 caracteres).
const validEnvelope = text => {
  let data;
  try { data = JSON.parse(text); } catch { return false; }
  return Boolean(data) && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).sort().join() === KEYS
    && data.v === 1 && data.kdf === 'PBKDF2-SHA256' && data.iter === 600000
    && b64url(data.salt, 22) && b64url(data.iv, 16) && b64url(data.ct) && data.ct.length >= 22;
};

// Añade CORS a las respuestas de /api/backup y /api/backup/data (también a los errores, para que la app lea el 401).
export function backupCors(request, response) {
  if (!CORS_PATHS.includes(new URL(request.url).pathname)) return response;
  response.headers.append('Vary', 'Origin');
  if (request.headers.get('origin') !== APP_ORIGIN) return response;
  response.headers.set('Access-Control-Allow-Origin', APP_ORIGIN);
  if (request.method === 'OPTIONS') {
    response.headers.set('Access-Control-Allow-Methods', 'GET, PUT, DELETE, OPTIONS');
    response.headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    response.headers.set('Access-Control-Max-Age', '600');
  }
  return response;
}

export function createBackupApi({ store, authenticate, writeAllowed, json, clock, hash, random }) {
  const limit = async (db, key, max, windowMs) => {
    const now = clock();
    const count = (await db('INSERT INTO chedex_v2_limits (key,count,expires) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1 RETURNING count', [hash(`${key}:${Math.floor(now / windowMs)}`), now + windowMs]))[0].count;
    if (count > max) fail(429, 'Demasiadas peticiones. Espera unos minutos.');
  };
  // Código de copia o del launcher; el del launcher no se cruza con la lista de acceso para que nadie pierda su copia.
  const account = async (db, request) => {
    const token = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    const row = token && ((await db('SELECT lichess_id FROM chedex_v2_backup_tokens WHERE token_hash=?', [hash(token)]))[0]
      || (await db('SELECT lichess_id FROM chedex_v2_launcher_tokens WHERE token_hash=?', [hash(token)]))[0]);
    return row ? row.lichess_id : fail(401, 'El código de copia no es válido. Genera uno nuevo en chedex.app/copia.');
  };
  // Lee el cuerpo con un tope algo mayor que el sobre; nunca se registra.
  const readLarge = async request => {
    const cap = MAX_SIZE + 4096;
    if (!request.headers.get('content-type')?.startsWith('application/json')) fail(415, 'Envía los datos como JSON.');
    if (Number(request.headers.get('content-length') || 0) > cap) fail(413, 'La copia supera los 10 MB.');
    const reader = request.body?.getReader() || fail(400, 'Faltan los datos.');
    const chunks = []; let length = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > cap) { await reader.cancel(); fail(413, 'La copia supera los 10 MB.'); }
      chunks.push(value);
    }
    try {
      const data = JSON.parse(Buffer.concat(chunks, length).toString('utf8'));
      return data && typeof data === 'object' && !Array.isArray(data) ? data : fail(400, 'Los datos no son válidos.');
    } catch (error) { throw error instanceof Problem ? error : new Problem(400, 'Los datos no son válidos.'); }
  };

  return async request => {
    const path = new URL(request.url).pathname;
    if (path === '/api/backup/token' && request.method === 'POST') {
      writeAllowed(request);
      const { db, session } = await authenticate(request);
      const token = random();
      await db('INSERT INTO chedex_v2_backup_tokens (token_hash,lichess_id,username,created_at) VALUES (?,?,?,?)', [hash(token), session.lichess_id, session.username, clock()]);
      await db(`DELETE FROM chedex_v2_backup_tokens WHERE lichess_id=? AND token_hash NOT IN (SELECT token_hash FROM chedex_v2_backup_tokens WHERE lichess_id=? ORDER BY created_at DESC, rowid DESC LIMIT ${MAX_TOKENS})`, [session.lichess_id, session.lichess_id]);
      return json({ token }, 201);
    }
    if (!CORS_PATHS.includes(path)) return null;
    if (request.method === 'OPTIONS') return new Response(null, { status: 204 });
    const route = `${request.method} ${path}`;
    if (!['GET /api/backup', 'GET /api/backup/data', 'PUT /api/backup', 'DELETE /api/backup'].includes(route)) return null;
    // La app llama sin cookies: el límite por IP va antes de comprobar el código.
    const db = await store();
    await limit(db, `backup:${request.headers.get('cf-connecting-ip') || 'local'}`, 60, 600000);
    const id = await account(db, request);
    if (route === 'GET /api/backup') {
      const row = (await db('SELECT created_at,size,device,app FROM chedex_v2_cloud_backups WHERE lichess_id=? AND slot=0', [id]))[0];
      return row ? json({ createdAt: row.created_at, size: row.size, device: row.device, app: row.app }) : fail(404, 'No hay ninguna copia en la nube.');
    }
    if (route === 'GET /api/backup/data') {
      const row = (await db('SELECT envelope,created_at,device,app FROM chedex_v2_cloud_backups WHERE lichess_id=? AND slot=0', [id]))[0];
      return row ? json({ envelope: row.envelope, createdAt: row.created_at, device: row.device, app: row.app }) : fail(404, 'No hay ninguna copia en la nube.');
    }
    if (route === 'DELETE /api/backup') {
      await db('DELETE FROM chedex_v2_cloud_backups WHERE lichess_id=?', [id]);
      return json({ ok: true });
    }
    await limit(db, `backup-put:${id}`, 30, 3600000);
    const { envelope, device, app } = await readLarge(request);
    if (typeof envelope !== 'string') fail(400, 'La copia no es válida.');
    const size = Buffer.byteLength(envelope);
    if (size > MAX_SIZE) fail(413, 'La copia supera los 10 MB.');
    if (!validEnvelope(envelope)) fail(400, 'La copia no es válida.');
    if (!['pc', 'android'].includes(device) || typeof app !== 'string' || !/^[A-Za-z0-9._+-]{1,40}$/.test(app)) fail(400, 'Faltan el dispositivo o la versión.');
    const now = clock();
    // Dos sentencias atómicas: si la segunda falla, la copia actual sigue en los dos slots.
    await db('INSERT OR REPLACE INTO chedex_v2_cloud_backups (lichess_id,slot,envelope,size,device,app,created_at) SELECT lichess_id,1,envelope,size,device,app,created_at FROM chedex_v2_cloud_backups WHERE lichess_id=? AND slot=0', [id]);
    await db('INSERT OR REPLACE INTO chedex_v2_cloud_backups (lichess_id,slot,envelope,size,device,app,created_at) VALUES (?,0,?,?,?,?,?)', [id, envelope, size, device, app, now]);
    return json({ createdAt: now, size });
  };
}
