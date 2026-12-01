// Acceso privado al Launcher: el admin aprueba cuentas de Lichess y solo ellas descargan o activan la app.
class Problem extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, text) => { throw new Problem(status, text); };
const releases = 'https://github.com/Andres-L1/Cue/releases/latest/download/';
const builds = {
  windows: { label: 'Windows', file: '.exe', asset: 'Chedex-Launcher-Windows.exe' },
  'mac-arm64': { label: 'Mac (chip Apple)', file: '.dmg', asset: 'Chedex-Launcher-Mac-arm64.dmg' },
  'mac-x64': { label: 'Mac (Intel)', file: '.dmg', asset: 'Chedex-Launcher-Mac-x64.dmg' },
  linux: { label: 'Linux', file: '.AppImage', asset: 'Chedex-Launcher-Linux.AppImage' },
  android: { label: 'Android', file: '.apk', asset: 'Chedex-Profesores-Android.apk', roles: ['profesor', 'admin'], base: 'https://github.com/Andres-L1/chedex-profesores/releases/latest/download/' },
};
const allowed = (build, role) => !build.roles || build.roles.includes(role);
const downloadsFor = role => Object.entries(builds).filter(([, build]) => allowed(build, role)).map(([id, { label, file }]) => ({ id, label, file, url: `/api/launcher/download/${id}` }));
const roleOf = async (db, id) => (await db('SELECT role FROM chedex_v2_launcher_access WHERE lichess_id=?', [id]))[0]?.role || 'cliente';
export const ROLES = ['cliente', 'profesor', 'admin'];
const person = row => ({ id: row.lichess_id, username: row.username, addedAt: row.added_at, role: row.role || 'cliente' });
const MAX_TOKENS = 3;

export function createLauncherApi({ store, authenticate, admin, readBody, writeAllowed, json, clock, fetcher, hash, random }) {
  const hasAccess = async (db, id) => (await db('SELECT 1 FROM chedex_v2_launcher_access WHERE lichess_id=?', [id])).length > 0;
  const member = async request => {
    const result = await authenticate(request);
    if (!(await hasAccess(result.db, result.session.lichess_id))) fail(403, 'Tu usuario aún no tiene acceso al Launcher.');
    return result;
  };
  const lichessUser = async id => {
    let response;
    try { response = await fetcher(`https://lichess.org/api/user/${id}`, { headers: { Accept: 'application/json', 'User-Agent': 'chedex.app (acceso al Launcher)' }, redirect: 'manual', signal: AbortSignal.timeout(15000) }); }
    catch { return null; } // Lichess no responde: el admin puede dar el acceso igualmente
    if (response.status === 404) fail(404, 'Ese usuario no existe en Lichess.');
    if (!response.ok) { console.warn('launcher: Lichess respondió', response.status); return null; }
    let data;
    try { data = await response.json(); } catch { return null; }
    if (data?.closed || data?.disabled) fail(400, 'Esa cuenta de Lichess está cerrada.');
    if (typeof data?.username !== 'string' || data.username.toLowerCase() !== id) return null;
    return data.username;
  };

  return async request => {
    const path = new URL(request.url).pathname;
    if (path === '/api/admin/launcher' && request.method === 'GET') {
      const { db } = await admin(request);
      return json({ users: (await db('SELECT lichess_id,username,added_at,role FROM chedex_v2_launcher_access ORDER BY added_at DESC, rowid DESC')).map(person) });
    }
    if (path === '/api/admin/launcher' && request.method === 'POST') {
      writeAllowed(request);
      const { db, session } = await admin(request);
      const { username, role = 'cliente' } = await readBody(request);
      if (!ROLES.includes(role)) fail(400, 'Rol no válido.');
      if (typeof username !== 'string' || !/^[A-Za-z0-9_-]{2,30}$/.test(username.trim())) fail(400, 'Escribe un nombre de usuario de Lichess válido.');
      const id = username.trim().toLowerCase();
      const existing = (await db('SELECT lichess_id,username,added_at,role FROM chedex_v2_launcher_access WHERE lichess_id=?', [id]))[0];
      if (existing) return json({ user: person(existing) });
      const name = (await lichessUser(id)) || username.trim();
      await db('INSERT OR IGNORE INTO chedex_v2_launcher_access (lichess_id,username,added_at,added_by,role) VALUES (?,?,?,?,?)', [id, name, clock(), session.lichess_id, role]);
      const saved = (await db('SELECT lichess_id,username,added_at,role FROM chedex_v2_launcher_access WHERE lichess_id=?', [id]))[0];
      return json({ user: person(saved) }, 201);
    }
    const removal = path.match(/^\/api\/admin\/launcher\/([^/]+)$/);
    if (removal && request.method === 'DELETE') {
      writeAllowed(request);
      const { db } = await admin(request);
      const id = decodeURIComponent(removal[1]).toLowerCase();
      if (!/^[a-z0-9_-]{2,30}$/.test(id)) fail(400, 'Identificador no válido.');
      await db('DELETE FROM chedex_v2_launcher_tokens WHERE lichess_id=?', [id]);
      await db('DELETE FROM chedex_v2_launcher_access WHERE lichess_id=?', [id]);
      return json({ ok: true });
    }
    if (removal && request.method === 'PATCH') {
      writeAllowed(request);
      const { db } = await admin(request);
      const id = decodeURIComponent(removal[1]).toLowerCase();
      if (!/^[a-z0-9_-]{2,30}$/.test(id)) fail(400, 'Identificador no válido.');
      const { role } = await readBody(request);
      if (!ROLES.includes(role)) fail(400, 'Rol no válido.');
      const saved = (await db('UPDATE chedex_v2_launcher_access SET role=? WHERE lichess_id=? RETURNING lichess_id,username,added_at,role', [role, id]))[0];
      return saved ? json({ user: person(saved) }) : fail(404, 'Ese usuario no tiene acceso al Launcher.');
    }
    if (path === '/api/launcher' && request.method === 'GET') {
      let result;
      try { result = await authenticate(request); } catch (error) { if (error.status !== 401) throw error; }
      const row = result ? (await result.db('SELECT role FROM chedex_v2_launcher_access WHERE lichess_id=?', [result.session.lichess_id]))[0] : undefined;
      return json({ signedIn: Boolean(result), username: result?.session.username ?? null, access: Boolean(row), role: row ? row.role || 'cliente' : null, downloads: row ? downloadsFor(row.role || 'cliente') : [] });
    }
    const download = path.match(/^\/api\/launcher\/download\/([^/]+)$/);
    if (download && request.method === 'GET') {
      const build = Object.hasOwn(builds, download[1]) ? builds[download[1]] : fail(404, 'Sistema no disponible.');
      const { db, session } = await member(request);
      if (build.roles && !allowed(build, await roleOf(db, session.lichess_id))) fail(403, 'Android solo está disponible para profesores.');
      // Los instaladores pesan ~100 MB: se redirige a GitHub en lugar de servirlos desde el Worker.
      return new Response(null, { status: 302, headers: { Location: (build.base || releases) + build.asset, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
    }
    if (path === '/api/launcher/token' && request.method === 'POST') {
      writeAllowed(request);
      const { db, session } = await member(request);
      const token = random();
      await db('INSERT INTO chedex_v2_launcher_tokens (token_hash,lichess_id,created_at) VALUES (?,?,?)', [hash(token), session.lichess_id, clock()]);
      await db(`DELETE FROM chedex_v2_launcher_tokens WHERE lichess_id=? AND token_hash NOT IN (SELECT token_hash FROM chedex_v2_launcher_tokens WHERE lichess_id=? ORDER BY created_at DESC, rowid DESC LIMIT ${MAX_TOKENS})`, [session.lichess_id, session.lichess_id]);
      return json({ token }, 201);
    }
    if (path === '/api/launcher/verify' && request.method === 'POST') {
      // La app de escritorio llama sin cookies ni Origin: no hay CORS ni comprobación de sesión.
      const db = await store();
      const now = clock();
      const rateKey = hash(`launcher:${request.headers.get('cf-connecting-ip') || 'local'}:${Math.floor(now / 600000)}`);
      const count = (await db('INSERT INTO chedex_v2_limits (key,count,expires) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1 RETURNING count', [rateKey, now + 600000]))[0].count;
      if (count > 60) fail(429, 'Demasiados intentos. Espera unos minutos.');
      const { token } = await readBody(request);
      const row = typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token)
        ? (await db('SELECT a.username,a.role FROM chedex_v2_launcher_tokens t JOIN chedex_v2_launcher_access a ON a.lichess_id=t.lichess_id WHERE t.token_hash=?', [hash(token)]))[0]
        : undefined;
      return row ? json({ valid: true, username: row.username, role: row.role || 'cliente' }) : json({ valid: false }, 401);
    }
    return null;
  };
}
