import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { createApi } from '../server/api.js';
import { initializeStore } from '../server/store.js';

const origin = 'https://chedex.app';
const lichess = {
  pepe: { status: 200, body: { id: 'pepe', username: 'Pepe' } },
  cerrado: { status: 200, body: { id: 'cerrado', username: 'Cerrado', closed: true } },
  caido: { status: 500, body: {} },
};
async function fixture(t) {
  const sqlite = new DatabaseSync(':memory:'); t.after(() => sqlite.close());
  const db = async (sql, args = []) => sqlite.prepare(sql).all(...args);
  await initializeStore(db);
  const now = 1900000000000;
  const fetched = [];
  const fetcher = async url => {
    fetched.push(String(url));
    const entry = lichess[String(url).split('/').pop()];
    return entry ? Response.json(entry.body, { status: entry.status }) : new Response('', { status: 404 });
  };
  const api = createApi({ env: { APP_URL: origin }, getDatabase: () => db, fetcher, clock: () => now });
  const cookies = {};
  for (const [id, name] of [['andresli', 'AndresLi'], ['alice', 'Alice'], ['bob', 'Bob']]) {
    const token = randomBytes(32).toString('base64url'); cookies[id] = `__Host-chedex_admin=${token}`;
    await db('INSERT INTO chedex_v2_sessions VALUES (?,?,?,?)', [createHash('sha256').update(token).digest('hex'), id, name, now + 100000]);
  }
  const call = (user, path, body, method = body ? 'POST' : 'GET', extra = {}) => api(new Request(origin + path, { method, redirect: 'manual', headers: { cookie: cookies[user] || '', origin, 'Content-Type': 'application/json', 'X-Chedex-Request': '1', ...extra }, ...(body ? { body: JSON.stringify(body) } : {}) }));
  const grant = id => db('INSERT INTO chedex_v2_launcher_access (lichess_id,username,added_at,added_by) VALUES (?,?,?,?)', [id, id[0].toUpperCase() + id.slice(1), now, 'andresli']);
  const verify = token => api(new Request(origin + '/api/launcher/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) }));
  return { db, call, grant, verify, fetched };
}

test('el admin da de alta, lista y quita accesos de forma idempotente', async t => {
  const { call, fetched } = await fixture(t);
  let r = await call('andresli', '/api/admin/launcher', { username: 'PEPE' });
  assert.equal(r.status, 201);
  assert.deepEqual((await r.json()).user, { id: 'pepe', username: 'Pepe', addedAt: 1900000000000, role: 'cliente' });
  assert.equal(fetched[0], 'https://lichess.org/api/user/pepe');
  r = await call('andresli', '/api/admin/launcher', { username: 'pepe' });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).user.username, 'Pepe');
  assert.deepEqual((await (await call('andresli', '/api/admin/launcher')).json()).users, [{ id: 'pepe', username: 'Pepe', addedAt: 1900000000000, role: 'cliente' }]);
  for (let i = 0; i < 2; i++) {
    r = await call('andresli', '/api/admin/launcher/pepe', null, 'DELETE');
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
  }
  assert.deepEqual((await (await call('andresli', '/api/admin/launcher')).json()).users, []);
});

test('el alta valida el nombre y la cuenta en Lichess', async t => {
  const { call } = await fixture(t);
  for (const username of ['a', 'con espacio', 'x'.repeat(31), 42]) assert.equal((await call('andresli', '/api/admin/launcher', { username })).status, 400);
  let r = await call('andresli', '/api/admin/launcher', { username: 'nadie' });
  assert.equal(r.status, 404); assert.equal((await r.json()).error, 'Ese usuario no existe en Lichess.');
  r = await call('andresli', '/api/admin/launcher', { username: 'caido' });
  assert.equal(r.status, 201, 'si Lichess falla, se da el acceso con el nombre escrito'); assert.equal((await r.json()).user.username, 'caido');
  assert.equal((await call('andresli', '/api/admin/launcher', { username: 'cerrado' })).status, 400);
  assert.equal((await call('andresli', '/api/admin/launcher', { username: 'pepe' }, 'POST', { origin: 'https://evil.example' })).status, 403);
});

test('quien no es admin no gestiona accesos', async t => {
  const { call } = await fixture(t);
  assert.equal((await call('alice', '/api/admin/launcher')).status, 403);
  assert.equal((await call('alice', '/api/admin/launcher', { username: 'pepe' })).status, 403);
  assert.equal((await call('alice', '/api/admin/launcher/pepe', null, 'DELETE')).status, 403);
  assert.equal((await call(null, '/api/admin/launcher')).status, 401);
});

test('GET /api/launcher sin sesión, sin acceso y con acceso', async t => {
  const { call, grant } = await fixture(t);
  let r = await call(null, '/api/launcher');
  assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await r.json(), { signedIn: false, username: null, access: false, role: null, downloads: [] });
  assert.deepEqual(await (await call('bob', '/api/launcher')).json(), { signedIn: true, username: 'Bob', access: false, role: null, downloads: [] });
  await grant('alice');
  const data = await (await call('alice', '/api/launcher')).json();
  assert.equal(data.access, true); assert.equal(data.role, 'cliente');
  assert.deepEqual(data.downloads.map(d => [d.id, d.file, d.url]), [
    ['windows', '.exe', '/api/launcher/download/windows'], ['mac-arm64', '.dmg', '/api/launcher/download/mac-arm64'],
    ['mac-x64', '.dmg', '/api/launcher/download/mac-x64'], ['linux', '.AppImage', '/api/launcher/download/linux']]);
});

test('la descarga exige sesión y acceso y redirige a GitHub', async t => {
  const { call, grant } = await fixture(t);
  let r = await call(null, '/api/launcher/download/windows');
  assert.equal(r.status, 401); assert.equal((await r.json()).error, 'Inicia sesión con Lichess para continuar.');
  r = await call('bob', '/api/launcher/download/windows');
  assert.equal(r.status, 403); assert.equal((await r.json()).error, 'Tu usuario aún no tiene acceso al Launcher.');
  await grant('alice');
  for (const [os, file] of [['windows', 'Chedex-Launcher-Windows.exe'], ['mac-arm64', 'Chedex-Launcher-Mac-arm64.dmg'], ['mac-x64', 'Chedex-Launcher-Mac-x64.dmg'], ['linux', 'Chedex-Launcher-Linux.AppImage']]) {
    r = await call('alice', `/api/launcher/download/${os}`);
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), `https://github.com/Andres-L1/Cue/releases/latest/download/${file}`);
    assert.equal(r.headers.get('cache-control'), 'no-store');
  }
  for (const os of ['amiga', '__proto__']) assert.equal((await call('alice', `/api/launcher/download/${os}`)).status, 404);
});

test('Android (Chedex Profesores) solo para profesor y admin; los cuatro destinos siguen igual', async t => {
  const { db, call, grant } = await fixture(t);
  const desktop = [
    ['windows', 'Windows', '.exe', '/api/launcher/download/windows'], ['mac-arm64', 'Mac (chip Apple)', '.dmg', '/api/launcher/download/mac-arm64'],
    ['mac-x64', 'Mac (Intel)', '.dmg', '/api/launcher/download/mac-x64'], ['linux', 'Linux', '.AppImage', '/api/launcher/download/linux']];
  const android = ['android', 'Android', '.apk', '/api/launcher/download/android'];
  for (const id of ['andresli', 'alice', 'bob']) await grant(id);
  await db("UPDATE chedex_v2_launcher_access SET role='admin' WHERE lichess_id='andresli'");
  await db("UPDATE chedex_v2_launcher_access SET role='profesor' WHERE lichess_id='bob'");
  for (const [user, expected] of [['alice', desktop], ['bob', [...desktop, android]], ['andresli', [...desktop, android]]]) {
    const data = await (await call(user, '/api/launcher')).json();
    assert.deepEqual(data.downloads.map(d => [d.id, d.label, d.file, d.url]), expected, user);
    for (const [os, file] of [['windows', 'Chedex-Launcher-Windows.exe'], ['mac-arm64', 'Chedex-Launcher-Mac-arm64.dmg'], ['mac-x64', 'Chedex-Launcher-Mac-x64.dmg'], ['linux', 'Chedex-Launcher-Linux.AppImage']]) {
      assert.equal((await call(user, `/api/launcher/download/${os}`)).headers.get('location'), `https://github.com/Andres-L1/Cue/releases/latest/download/${file}`);
    }
  }
  for (const user of ['bob', 'andresli']) {
    const r = await call(user, '/api/launcher/download/android');
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), 'https://github.com/Andres-L1/chedex-profesores/releases/latest/download/Chedex-Profesores-Android.apk');
    assert.equal(r.headers.get('cache-control'), 'no-store');
  }
  const r = await call('alice', '/api/launcher/download/android');
  assert.equal(r.status, 403); assert.equal((await r.json()).error, 'Android solo está disponible para profesores.');
  assert.equal((await call(null, '/api/launcher/download/android')).status, 401);
});

test('los tokens de la app se verifican, caducan al revocar y se limitan a 3', async t => {
  const { db, call, grant, verify } = await fixture(t);
  assert.equal((await call(null, '/api/launcher/token', {})).status, 401);
  assert.equal((await call('bob', '/api/launcher/token', {})).status, 403);
  await grant('alice');
  assert.equal((await call('alice', '/api/launcher/token', {}, 'POST', { origin: 'https://evil.example' })).status, 403);
  const tokens = [];
  for (let i = 0; i < 4; i++) {
    const r = await call('alice', '/api/launcher/token', {});
    assert.equal(r.status, 201); tokens.push((await r.json()).token);
  }
  assert.equal((await db('SELECT COUNT(*) AS n FROM chedex_v2_launcher_tokens'))[0].n, 3);
  assert.equal((await verify(tokens[0])).status, 401);
  let r = await verify(tokens[3]);
  assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await r.json(), { valid: true, username: 'Alice', role: 'cliente' });
  r = await verify('x'.repeat(43));
  assert.equal(r.status, 401); assert.deepEqual(await r.json(), { valid: false });
  assert.equal((await verify(null)).status, 401);
  assert.equal((await call('andresli', '/api/admin/launcher/alice', null, 'DELETE')).status, 200);
  assert.equal((await db('SELECT COUNT(*) AS n FROM chedex_v2_launcher_tokens'))[0].n, 0);
  assert.equal((await verify(tokens[3])).status, 401);
});

test('un usuario revocado no valida aunque su token siga guardado', async t => {
  const { db, call, grant, verify } = await fixture(t);
  await grant('alice');
  const { token } = await (await call('alice', '/api/launcher/token', {})).json();
  await db("DELETE FROM chedex_v2_launcher_access WHERE lichess_id='alice'");
  const r = await verify(token);
  assert.equal(r.status, 401); assert.deepEqual(await r.json(), { valid: false });
});

test('la migración añade el rol a instalaciones antiguas sin perder accesos', async t => {
  const sqlite = new DatabaseSync(':memory:'); t.after(() => sqlite.close());
  const db = async (sql, args = []) => sqlite.prepare(sql).all(...args);
  await db('CREATE TABLE chedex_v2_launcher_access (lichess_id TEXT PRIMARY KEY, username TEXT NOT NULL, added_at INTEGER NOT NULL, added_by TEXT NOT NULL)');
  await db("INSERT INTO chedex_v2_launcher_access VALUES ('ana','Ana',1,'andresli')");
  await initializeStore(db);
  await initializeStore(db);
  assert.deepEqual((await db('SELECT lichess_id,role FROM chedex_v2_launcher_access')).map(row => ({ ...row })), [{ lichess_id: 'ana', role: 'cliente' }]);
});

test('el admin da acceso con rol y lo cambia; verify y GET devuelven el rol', async t => {
  const { call, grant, verify } = await fixture(t);
  let r = await call('andresli', '/api/admin/launcher', { username: 'pepe', role: 'profesor' });
  assert.equal(r.status, 201); assert.equal((await r.json()).user.role, 'profesor');
  r = await call('andresli', '/api/admin/launcher', { username: 'caido', role: 'alumno' });
  assert.equal(r.status, 400); assert.equal((await r.json()).error, 'Rol no válido.');
  await grant('alice');
  const { token } = await (await call('alice', '/api/launcher/token', {})).json();
  r = await call('andresli', '/api/admin/launcher/alice', { role: 'admin' }, 'PATCH');
  assert.equal(r.status, 200); assert.deepEqual((await r.json()).user, { id: 'alice', username: 'Alice', addedAt: 1900000000000, role: 'admin' });
  assert.deepEqual(await (await verify(token)).json(), { valid: true, username: 'Alice', role: 'admin' });
  assert.equal((await (await call('alice', '/api/launcher')).json()).role, 'admin');
  assert.deepEqual((await (await call('andresli', '/api/admin/launcher')).json()).users.map(u => [u.id, u.role]), [['alice', 'admin'], ['pepe', 'profesor']]);
  r = await call('andresli', '/api/admin/launcher/nadie', { role: 'cliente' }, 'PATCH');
  assert.equal(r.status, 404);
  for (const role of ['alumno', null, undefined, 'Cliente']) assert.equal((await call('andresli', '/api/admin/launcher/alice', { role }, 'PATCH')).status, 400);
  assert.equal((await call('andresli', '/api/admin/launcher/x', { role: 'cliente' }, 'PATCH')).status, 400);
  assert.equal((await call('alice', '/api/admin/launcher/alice', { role: 'cliente' }, 'PATCH')).status, 403);
  assert.equal((await call(null, '/api/admin/launcher/alice', { role: 'cliente' }, 'PATCH')).status, 401);
  assert.equal((await call('andresli', '/api/admin/launcher/alice', { role: 'cliente' }, 'PATCH', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await (await call('alice', '/api/launcher')).json()).role, 'admin', 'las peticiones rechazadas no cambian el rol');
});
