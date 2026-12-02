import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { createApi } from '../server/api.js';
import { initializeStore, cleanupExpired } from '../server/store.js';

const origin = 'https://chedex.app';
const app = 'https://localhost';
const MAX = 10485760;
const DAY = 86400000;
const b64 = bytes => randomBytes(bytes).toString('base64url');
const envelopeOf = (ct = b64(64), extra = {}) => JSON.stringify({ v: 1, kdf: 'PBKDF2-SHA256', iter: 600000, salt: b64(16), iv: b64(12), ct, ...extra });

async function fixture(t) {
  const sqlite = new DatabaseSync(':memory:'); t.after(() => sqlite.close());
  const db = async (sql, args = []) => sqlite.prepare(sql).all(...args);
  await initializeStore(db);
  const clock = { now: 1900000000000 };
  const api = createApi({ env: { APP_URL: origin }, getDatabase: () => db, fetcher: async () => new Response('', { status: 404 }), clock: () => clock.now });
  const cookies = {};
  for (const [id, name] of [['alice', 'Alice'], ['bob', 'Bob']]) {
    const token = randomBytes(32).toString('base64url'); cookies[id] = `__Host-chedex_admin=${token}`;
    await db('INSERT INTO chedex_v2_sessions VALUES (?,?,?,?)', [createHash('sha256').update(token).digest('hex'), id, name, clock.now + 10 * 365 * DAY]);
  }
  const call = (user, path, body, method = body ? 'POST' : 'GET', extra = {}) => api(new Request(origin + path, { method, headers: { cookie: cookies[user] || '', origin, 'Content-Type': 'application/json', 'X-Chedex-Request': '1', ...extra }, ...(body ? { body: JSON.stringify(body) } : {}) }));
  const backup = (token, path = '/api/backup', method = 'GET', body, extra = {}) => api(new Request(origin + path, {
    method, headers: { origin: app, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...extra },
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  }));
  const newToken = async (user = 'alice') => (await (await call(user, '/api/backup/token', {})).json()).token;
  return { db, clock, call, backup, newToken };
}

test('el código de copia exige sesión, Origin propio y se limita a 5 por cuenta', async t => {
  const { db, call, backup } = await fixture(t);
  assert.equal((await call(null, '/api/backup/token', {})).status, 401);
  assert.equal((await call('alice', '/api/backup/token', {}, 'POST', { origin: 'https://evil.example' })).status, 403);
  const tokens = [];
  for (let i = 0; i < 6; i++) {
    const r = await call('alice', '/api/backup/token', {});
    assert.equal(r.status, 201); assert.equal(r.headers.get('access-control-allow-origin'), null, 'el token no lleva CORS');
    const { token } = await r.json();
    assert.match(token, /^[A-Za-z0-9_-]{43}$/); tokens.push(token);
  }
  assert.deepEqual((await db('SELECT lichess_id,username,COUNT(*) AS n FROM chedex_v2_backup_tokens GROUP BY lichess_id')).map(row => ({ ...row })), [{ lichess_id: 'alice', username: 'Alice', n: 5 }]);
  assert.equal((await db('SELECT COUNT(*) AS n FROM chedex_v2_backup_tokens WHERE token_hash=?', [createHash('sha256').update(tokens[5]).digest('hex')]))[0].n, 1, 'se guarda el hash, no el código');
  assert.equal((await backup(tokens[0])).status, 401, 'el más antiguo se borra');
  assert.equal((await backup(tokens[5])).status, 404);
});

test('sin código o con uno inválido responde 401 con CORS', async t => {
  const { backup } = await fixture(t);
  for (const token of [null, 'x'.repeat(43), 'corto', b64(32)]) {
    const r = await backup(token);
    assert.equal(r.status, 401); assert.equal(typeof (await r.json()).error, 'string');
    assert.equal(r.headers.get('access-control-allow-origin'), app);
  }
  assert.equal((await backup(null, '/api/backup', 'GET', undefined, { Authorization: 'Basic abc' })).status, 401);
});

test('el código del launcher vale aunque se retire el acceso', async t => {
  const { db, call, backup } = await fixture(t);
  await db("INSERT INTO chedex_v2_launcher_access (lichess_id,username,added_at,added_by) VALUES ('alice','Alice',1,'andresli')");
  const { token } = await (await call('alice', '/api/launcher/token', {})).json();
  await db("DELETE FROM chedex_v2_launcher_access WHERE lichess_id='alice'");
  assert.equal((await backup(token, '/api/backup', 'PUT', { envelope: envelopeOf(), device: 'pc', app: '2.3.0' })).status, 200);
  assert.equal((await db("SELECT COUNT(*) AS n FROM chedex_v2_cloud_backups WHERE lichess_id='alice'"))[0].n, 1);
});

test('ida y vuelta, rotación al slot 1 y borrado', async t => {
  const { db, clock, backup, newToken } = await fixture(t);
  const token = await newToken();
  assert.equal((await backup(token)).status, 404);
  assert.equal((await backup(token, '/api/backup/data')).status, 404);
  const first = envelopeOf();
  let r = await backup(token, '/api/backup', 'PUT', { envelope: first, device: 'android', app: '1.0.9' });
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { createdAt: clock.now, size: first.length });
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await (await backup(token)).json(), { createdAt: clock.now, size: first.length, device: 'android', app: '1.0.9' });
  r = await backup(token, '/api/backup/data');
  assert.equal(r.status, 200); assert.equal(r.headers.get('access-control-allow-origin'), app);
  assert.deepEqual(await r.json(), { envelope: first, createdAt: clock.now, device: 'android', app: '1.0.9' });

  const firstAt = clock.now; clock.now += 1000;
  const second = envelopeOf();
  assert.equal((await backup(token, '/api/backup', 'PUT', { envelope: second, device: 'pc', app: '2.3.0' })).status, 200);
  assert.equal((await (await backup(token, '/api/backup/data')).json()).envelope, second);
  assert.deepEqual((await db("SELECT slot,envelope,device,created_at FROM chedex_v2_cloud_backups WHERE lichess_id='alice' ORDER BY slot")).map(row => ({ ...row })), [
    { slot: 0, envelope: second, device: 'pc', created_at: clock.now }, { slot: 1, envelope: first, device: 'android', created_at: firstAt }]);
  clock.now += 1000;
  assert.equal((await backup(token, '/api/backup', 'PUT', { envelope: envelopeOf(), device: 'pc', app: '2.3.0' })).status, 200);
  assert.equal((await db("SELECT envelope FROM chedex_v2_cloud_backups WHERE lichess_id='alice' AND slot=1"))[0].envelope, second, 'solo se guarda la anterior');

  r = await backup(token, '/api/backup', 'DELETE');
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
  assert.equal((await db('SELECT COUNT(*) AS n FROM chedex_v2_cloud_backups'))[0].n, 0);
  assert.equal((await backup(token)).status, 404);
});

test('cada cuenta ve solo su copia', async t => {
  const { backup, newToken } = await fixture(t);
  const alice = await newToken('alice'), bob = await newToken('bob');
  await backup(alice, '/api/backup', 'PUT', { envelope: envelopeOf(), device: 'pc', app: '2.3.0' });
  assert.equal((await backup(bob)).status, 404);
  await backup(bob, '/api/backup', 'DELETE');
  assert.equal((await backup(alice)).status, 200);
});

test('tamaño: 10 MB exactos se aceptan y un byte más da 413', async t => {
  const { db, backup, newToken } = await fixture(t);
  const token = await newToken();
  const base = envelopeOf('');
  const fill = MAX - base.length, pad = fill % 4 === 1 ? 2 : 0; // base64url sin relleno nunca mide 4n+1
  const exact = ' '.repeat(pad) + base.replace('"ct":""', `"ct":"${'A'.repeat(fill - pad)}"`);
  assert.equal(exact.length, MAX);
  let r = await backup(token, '/api/backup', 'PUT', { envelope: exact, device: 'pc', app: '2.3.0' });
  assert.equal(r.status, 200); assert.equal((await r.json()).size, MAX);
  const over = exact.replace('"ct":"', '"ct":"A');
  assert.equal(over.length, MAX + 1);
  r = await backup(token, '/api/backup', 'PUT', { envelope: over, device: 'pc', app: '2.3.0' });
  assert.equal(r.status, 413); assert.equal(r.headers.get('access-control-allow-origin'), app);
  r = await backup(token, '/api/backup', 'PUT', `{"envelope":"${'A'.repeat(MAX + 10000)}"}`);
  assert.equal(r.status, 413, 'el cuerpo se corta antes de leerlo entero');
  assert.equal((await db('SELECT size FROM chedex_v2_cloud_backups WHERE slot=0'))[0].size, MAX);
});

test('400 si el sobre o los metadatos no tienen la forma esperada', async t => {
  const { db, backup, newToken } = await fixture(t);
  const token = await newToken();
  const good = JSON.parse(envelopeOf());
  const { iv, ...noIv } = good;
  const bad = [
    JSON.stringify(noIv), 'no es json', JSON.stringify([good]), JSON.stringify({ ...good, v: 2 }), JSON.stringify({ ...good, kdf: 'scrypt' }),
    JSON.stringify({ ...good, iter: 1000 }), JSON.stringify({ ...good, salt: b64(8) }), JSON.stringify({ ...good, iv: 'a+b/'.repeat(4) }),
    JSON.stringify({ ...good, ct: '' }), JSON.stringify({ ...good, ct: 'abc=' }), JSON.stringify({ ...good, ct: 'a'.repeat(21) }), JSON.stringify({ ...good, extra: 'texto' }),
  ];
  assert.ok(iv);
  for (const envelope of bad) assert.equal((await backup(token, '/api/backup', 'PUT', { envelope, device: 'pc', app: '2.3.0' })).status, 400, envelope.slice(0, 80));
  for (const body of [{ envelope: JSON.parse(envelopeOf()), device: 'pc', app: '2.3.0' }, { envelope: envelopeOf(), device: 'ios', app: '2.3.0' }, { envelope: envelopeOf(), device: 'pc', app: '' }, { envelope: envelopeOf(), device: 'pc' }, { envelope: envelopeOf(), device: 'pc', app: 'x'.repeat(41) }]) {
    assert.equal((await backup(token, '/api/backup', 'PUT', body)).status, 400);
  }
  assert.equal((await backup(token, '/api/backup', 'PUT', 'no es json')).status, 400);
  assert.equal((await db('SELECT COUNT(*) AS n FROM chedex_v2_cloud_backups'))[0].n, 0);
});

test('CORS: preflight desde https://localhost sí y desde otro origen no', async t => {
  const { backup, call } = await fixture(t);
  for (const path of ['/api/backup', '/api/backup/data']) {
    let r = await backup(null, path, 'OPTIONS', undefined, { 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'authorization,content-type' });
    assert.equal(r.status, 204);
    assert.equal(r.headers.get('access-control-allow-origin'), app);
    assert.equal(r.headers.get('access-control-allow-methods'), 'GET, PUT, DELETE, OPTIONS');
    assert.equal(r.headers.get('access-control-allow-headers'), 'Authorization, Content-Type');
    assert.match(r.headers.get('vary'), /Origin/);
    r = await backup(null, path, 'OPTIONS', undefined, { origin: 'https://evil.example', 'Access-Control-Request-Method': 'PUT' });
    assert.equal(r.headers.get('access-control-allow-origin'), null);
    assert.equal(r.headers.get('access-control-allow-methods'), null);
  }
  const r = await call(null, '/api/backup/token', null, 'OPTIONS', { origin: app });
  assert.equal(r.headers.get('access-control-allow-origin'), null, '/api/backup/token no lleva CORS');
});

test('429 al pasar 60 peticiones por IP en 10 minutos y 30 PUT por hora', async t => {
  const { clock, backup, newToken } = await fixture(t);
  const token = await newToken();
  for (let i = 0; i < 60; i++) assert.equal((await backup(token, '/api/backup', 'GET', undefined, { 'cf-connecting-ip': '1.1.1.1' })).status, 404);
  let r = await backup(token, '/api/backup', 'GET', undefined, { 'cf-connecting-ip': '1.1.1.1' });
  assert.equal(r.status, 429); assert.equal(r.headers.get('access-control-allow-origin'), app);
  assert.equal((await backup('x'.repeat(43), '/api/backup', 'GET', undefined, { 'cf-connecting-ip': '1.1.1.1' })).status, 429, 'el límite va antes de comprobar el código');
  assert.equal((await backup(token, '/api/backup', 'GET', undefined, { 'cf-connecting-ip': '2.2.2.2' })).status, 404);

  clock.now += 600000;
  for (let i = 0; i < 30; i++) {
    assert.equal((await backup(token, '/api/backup', 'PUT', { envelope: envelopeOf(), device: 'pc', app: '2.3.0' }, { 'cf-connecting-ip': `3.3.3.${i}` })).status, 200);
  }
  r = await backup(token, '/api/backup', 'PUT', { envelope: envelopeOf(), device: 'pc', app: '2.3.0' }, { 'cf-connecting-ip': '4.4.4.4' });
  assert.equal(r.status, 429);
});

test('la limpieza borra copias y códigos de cuentas sin copia en 365 días', async t => {
  const { db, clock, backup, newToken } = await fixture(t);
  const alice = await newToken('alice'), bob = await newToken('bob');
  await backup(alice, '/api/backup', 'PUT', { envelope: envelopeOf(), device: 'pc', app: '2.3.0' });
  clock.now += 2 * DAY;
  await backup(bob, '/api/backup', 'PUT', { envelope: envelopeOf(), device: 'pc', app: '2.3.0' });
  const start = clock.now - 2 * DAY;
  await cleanupExpired(db, start + 365 * DAY);
  assert.equal((await db('SELECT COUNT(*) AS n FROM chedex_v2_cloud_backups'))[0].n, 2, 'a los 365 días justos se conserva');
  await cleanupExpired(db, start + 366 * DAY);
  assert.deepEqual((await db('SELECT DISTINCT lichess_id FROM chedex_v2_cloud_backups')).map(row => row.lichess_id), ['bob']);
  assert.deepEqual((await db('SELECT DISTINCT lichess_id FROM chedex_v2_backup_tokens')).map(row => row.lichess_id), ['bob']);
  clock.now = start + 366 * DAY;
  assert.equal((await backup(alice)).status, 401);
});
