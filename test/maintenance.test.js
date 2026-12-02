import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename, resolve } from 'node:path';
import { initializeStore, cleanupExpired } from '../server/store.js';
import { maintainData } from '../scripts/maintain-data.mjs';

test('AUD-07: la limpieza elimina solo registros caducados, incluso sin un nuevo inicio de sesión', async t => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const query = async (sql, args = []) => db.prepare(sql).all(...args);
  await initializeStore(query);
  for (const [key, expires] of [['expired', 100], ['valid', 101]]) {
    await query('INSERT INTO chedex_v2_oauth VALUES (?,?,?)', [key, 'verifier', expires]);
    await query('INSERT INTO chedex_v2_sessions VALUES (?,?,?,?)', [key, 'alice', 'Alice', expires]);
    await query('INSERT INTO chedex_v2_limits VALUES (?,1,?)', [key, expires]);
  }
  await cleanupExpired(query, 100);
  for (const table of ['oauth', 'sessions', 'limits']) assert.equal((await query(`SELECT COUNT(*) AS n FROM chedex_v2_${table}`))[0].n, 1);
});

test('AUD-07: exportación privada, copia restaurable y supresión transaccional sin alterar otras cuentas ni tablas antiguas', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chedex-maintenance-'));
  t.after(() => {
    assert.equal(dirname(resolve(dir)), resolve(tmpdir()));
    assert.ok(basename(dir).startsWith('chedex-maintenance-'));
    rmSync(dir, { recursive: true, force: true });
  });
  const database = join(dir, 'source.db'), output = join(dir, 'export.json'), backup = join(dir, 'backup.db');
  const db = new DatabaseSync(database);
  await initializeStore(async (sql, args = []) => db.prepare(sql).all(...args));
  db.exec("CREATE TABLE previous_app (value TEXT); INSERT INTO previous_app VALUES ('KEEP')");
  for (const owner of ['alice', 'bob']) {
    db.prepare('INSERT INTO chedex_v2_users VALUES (?,?,?,?)').run(owner, owner, '{}', 1);
    db.prepare('INSERT INTO chedex_v2_sessions VALUES (?,?,?,?)').run(`TOKEN_${owner}`, owner, owner, 9999);
    db.prepare('INSERT INTO chedex_v2_limits VALUES (?,1,?)').run(`workspace:${owner}:0`, 9999);
    const content = { title: owner, summary: '', tasks: [], history: [], updates: [{ internal: true, text: 'PRIVATE_NOTE' }, { internal: false, text: 'SHARED_MESSAGE' }] };
    db.prepare('INSERT INTO chedex_v2_projects VALUES (?,?,1,?,1)').run(owner, owner, JSON.stringify(content));
    db.prepare('INSERT INTO chedex_v2_reviews VALUES (?,?,?,5,?,?,1)').run(owner, owner, owner, 'Review', 'approved');
    db.prepare('INSERT INTO chedex_v2_slots (id,starts,ends) VALUES (?,1000,2000)').run(owner);
    db.prepare("INSERT INTO chedex_v2_appointments (id,slot_id,project_id,owner_id,email,status,created_at) VALUES (?,?,?,?,?,'booked',1)").run(owner,owner,owner,owner,`${owner}@example.com`);
    db.prepare('INSERT INTO chedex_v2_backup_tokens VALUES (?,?,?,1)').run(`BACKUP_TOKEN_${owner}`, owner, owner);
    db.prepare('INSERT INTO chedex_v2_launcher_tokens VALUES (?,?,1)').run(`LAUNCHER_TOKEN_${owner}`, owner);
    db.prepare("INSERT INTO chedex_v2_launcher_access (lichess_id,username,added_at,added_by) VALUES (?,?,1,'andresli')").run(owner, owner);
    for (const slot of [0, 1]) db.prepare("INSERT INTO chedex_v2_cloud_backups VALUES (?,?,?,123,'pc','1.0.0',?)").run(owner, slot, `ENVELOPE_${owner}`, 1000 + slot);
  }
  db.prepare("INSERT INTO chedex_v2_team (lichess_id,role,revision) VALUES ('alice','editor',1)").run();
  db.close();
  await maintainData({ database, action: 'export-user', user: 'alice', output });
  const exported = readFileSync(output, 'utf8');
  assert.match(exported, /SHARED_MESSAGE/);
  assert.match(exported, /alice@example.com/);
  assert.doesNotMatch(exported, /PRIVATE_NOTE|TOKEN_|bob/);
  assert.doesNotMatch(exported, /ENVELOPE_/);
  assert.deepEqual(JSON.parse(exported).cloudBackups, [{ slot: 0, createdAt: 1000, size: 123, device: 'pc', app: '1.0.0' }, { slot: 1, createdAt: 1001, size: 123, device: 'pc', app: '1.0.0' }]);
  await assert.rejects(maintainData({ database, action: 'export-user', user: 'alice', output }));
  await assert.rejects(maintainData({ database, action: 'delete-user', user: 'alice', confirm: 'bob', backup }));
  await maintainData({ database, action: 'delete-user', user: 'alice', confirm: 'alice', backup });
  const remaining = new DatabaseSync(database, { readOnly: true });
  try {
    for (const table of ['users', 'sessions', 'projects', 'reviews', 'limits', 'appointments', 'backup_tokens', 'launcher_tokens', 'launcher_access']) assert.equal(remaining.prepare(`SELECT COUNT(*) AS n FROM chedex_v2_${table}`).get().n, 1);
    assert.deepEqual(remaining.prepare('SELECT DISTINCT lichess_id FROM chedex_v2_cloud_backups').all().map(row => row.lichess_id), ['bob']);
    assert.equal(remaining.prepare('SELECT value FROM previous_app').get().value, 'KEEP');
    assert.equal(remaining.prepare("SELECT role FROM chedex_v2_team WHERE lichess_id='alice'").get().role, 'disabled');
  } finally { remaining.close(); }
  // Restoring to an isolated SQLite connection preserves pre-deletion records.
  const restored = new DatabaseSync(backup, { readOnly: true });
  try {
    assert.equal(restored.prepare('SELECT COUNT(*) AS n FROM chedex_v2_users').get().n, 2);
    assert.equal(restored.prepare('SELECT COUNT(*) AS n FROM chedex_v2_projects').get().n, 2);
  } finally { restored.close(); }
  await maintainData({ database: backup, action: 'verify' });
});
