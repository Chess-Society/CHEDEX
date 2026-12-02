import test from 'node:test';
import assert from 'node:assert/strict';
import { launcherState, renderDownloads, renderLauncherUsers, formatAddedAt, renderBackupAccess } from '../public/launcher-ui.js';

const downloads = [{ id: 'windows', label: 'Windows', file: 'Chedex-Launcher.exe', url: '/api/launcher/download/windows' }];

test('el estado de descarga depende de la sesión y del acceso', () => {
  assert.equal(launcherState(null), 'loading');
  assert.equal(launcherState({ signedIn: false }), 'signed-out');
  assert.equal(launcherState({ signedIn: true, username: 'ana', access: false, downloads: [] }), 'no-access');
  assert.equal(launcherState({ signedIn: true, access: true, downloads: [] }), 'no-access');
  assert.equal(launcherState({ signedIn: true, access: true, downloads }), 'access');
});

test('sin acceso no hay enlaces de descarga; con acceso sí, y el texto se escapa', () => {
  const out = renderDownloads({ signedIn: false });
  assert.match(out, /Acceso privado/);
  assert.match(out, /href="\/auth\/lichess\?next=launcher"/);
  assert.doesNotMatch(out, /download\//);
  assert.equal((out.match(/aria-disabled="true"/g) || []).length, 4);
  const denied = renderDownloads({ signedIn: true, username: '<img src=x>', access: false, downloads: [] });
  assert.match(denied, /Tu usuario \(&lt;img src=x&gt;\) aún no tiene acceso\. Pide que lo activemos\./);
  assert.doesNotMatch(denied, /<a /);
  const open = renderDownloads({ signedIn: true, username: 'ana', access: true, downloads });
  assert.match(open, /<a class="launcher-download" href="\/api\/launcher\/download\/windows">/);
  assert.match(open, /Generar código/);
  assert.doesNotMatch(open, /aria-disabled/);
  const hostile = renderDownloads({ signedIn: true, access: true, downloads: [{ label: '"x', file: 'a', url: 'javascript:alert(1)' }] });
  assert.match(hostile, /href="#"/);
  assert.match(hostile, /&quot;x/);
});

test('la lista bloqueada no muestra Android; con acceso de profesor sí aparece el enlace', () => {
  for (const data of [null, { signedIn: false }, { signedIn: true, username: 'ana', access: false, downloads: [] }]) {
    assert.doesNotMatch(renderDownloads(data), /Android|\.apk/);
  }
  const open = renderDownloads({ signedIn: true, access: true, downloads: [...downloads, { id: 'android', label: 'Android', file: '.apk', url: '/api/launcher/download/android' }] });
  assert.match(open, /<a class="launcher-download" href="\/api\/launcher\/download\/android"><span><strong>Android<\/strong><small>\.apk<\/small>/);
  assert.match(open, /Instalar de todos modos/);
  assert.doesNotMatch(renderDownloads({ signedIn: true, access: true, downloads }), /Instalar de todos modos/);
});

test('la lista de acceso del admin escapa los datos y tolera fechas inválidas', () => {
  assert.match(renderLauncherUsers([]), /Todavía nadie/);
  const out = renderLauncherUsers([{ id: 'a"b', username: '<b>ana</b>', addedAt: 'nope' }]);
  assert.match(out, /&lt;b&gt;ana&lt;\/b&gt;/);
  assert.match(out, /data-launcher-remove="a&quot;b"/);
  assert.match(out, /Quitar acceso/);
  assert.match(out, /<label>Rol<select data-launcher-role="a&quot;b"[^>]*><option value="cliente" selected>Cliente<\/option>/);
  assert.match(renderLauncherUsers([{ id: 'p', username: 'P', role: 'profesor' }]), /<option value="profesor" selected>Profesor<\/option>/);
  assert.equal(formatAddedAt('nope'), '—');
  assert.notEqual(formatAddedAt(Date.UTC(2026, 10, 27)), '—');
});

test('la página de copia pide entrar con Lichess y, con sesión, ofrece el código para la app', () => {
  assert.match(renderBackupAccess(null), /Comprobando/);
  const out = renderBackupAccess({ signedIn: false });
  assert.match(out, /href="\/auth\/lichess\?next=copia">Entrar con Lichess</);
  assert.doesNotMatch(out, /data-backup-token/);
  const open = renderBackupAccess({ signedIn: true, username: '<b>ana</b>' });
  assert.match(open, /&lt;b&gt;ana&lt;\/b&gt;/);
  assert.match(open, /<button type="button" class="button secondary" data-backup-token>Generar código para la app<\/button>/);
  assert.match(open, /data-backup-copy>Copiar</);
  assert.match(open, /data-backup-token-box hidden/);
});
