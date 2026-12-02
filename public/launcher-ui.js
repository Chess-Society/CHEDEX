// Lógica pura de Chedex Launcher (sin DOM): la importan launcher.js, admin.js y las pruebas.
export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

export const launcherSystems = Object.freeze([
  { id: 'windows', label: 'Windows', file: '.exe' },
  { id: 'mac-arm', label: 'Mac con chip Apple', file: '.dmg' },
  { id: 'mac-intel', label: 'Mac con Intel', file: '.dmg' },
  { id: 'linux', label: 'Linux', file: '.AppImage' },
]);

const icon = '<svg class="ui-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/></svg>';
const lock = '<svg class="ui-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';

export function launcherState(data) {
  if (!data) return 'loading';
  if (!data.signedIn) return 'signed-out';
  return data.access && Array.isArray(data.downloads) && data.downloads.length ? 'access' : 'no-access';
}

const locked = () => `<div class="launcher-downloads">${launcherSystems.map(system => `<span class="launcher-download is-locked" role="link" aria-disabled="true"><span><strong>${escapeHtml(system.label)}</strong><small>${escapeHtml(system.file)}</small></span>${lock}</span>`).join('')}</div>`;
const safeUrl = url => (typeof url === 'string' && url.startsWith('/api/launcher/download/') ? url : '#');

export function renderDownloads(data) {
  const state = launcherState(data);
  if (state === 'access') {
    return `<p class="launcher-access-note is-open">Acceso activo${data.username ? ` · ${escapeHtml(data.username)}` : ''}</p><div class="launcher-downloads">${data.downloads.map(item => `<a class="launcher-download" href="${escapeHtml(safeUrl(item.url))}"><span><strong>${escapeHtml(item.label)}</strong><small>${escapeHtml(item.file)}</small></span>${icon}</a>`).join('')}</div>`
      + (data.downloads.some(item => item.id === 'android') ? '<p class="launcher-small"><strong>Android:</strong> si Google avisa de que la app «no es segura», es el aviso habitual de las apps que no vienen de Play Store. Pulsa «Más detalles» y «Instalar de todos modos». Instálala sobre la versión anterior, sin desinstalar, para conservar tus datos.</p>' : '')
      + `<div class="launcher-link-app"><h3>Vincular la app</h3><p>Pégalo en el Launcher la primera vez. Si dejas de ser cliente, el Launcher dejará de funcionar.</p><button type="button" class="button secondary" data-launcher-token>Generar código</button><div class="launcher-token" data-launcher-token-box hidden><label>Tu código<input type="text" readonly data-launcher-token-value></label><button type="button" class="button secondary" data-launcher-copy>Copiar</button></div><p class="launcher-small">Se muestra una sola vez; si lo pierdes, genera otro.</p><p class="launcher-small" role="status" aria-live="polite" data-launcher-token-status></p></div>`;
  }
  const notes = {
    loading: '<p class="launcher-access-note">Comprobando…</p>',
    'signed-out': '<p class="launcher-access-note"><strong>Acceso privado.</strong> Entra con tu cuenta de Lichess para comprobar si tienes acceso.</p><a class="button" href="/auth/lichess?next=launcher">Entrar con Lichess</a>',
    'no-access': `<p class="launcher-access-note"><strong>Acceso privado.</strong> Tu usuario (${escapeHtml(data?.username || '')}) aún no tiene acceso. Pide que lo activemos.</p>`,
  };
  return `${notes[state]}${locked()}`;
}

// Página /copia: el código para la app solo se pide con sesión de Lichess.
export function renderBackupAccess(data) {
  if (!data) return '<p class="launcher-access-note">Comprobando…</p>';
  if (!data.signedIn) return '<p class="launcher-access-note"><strong>Entra con tu cuenta de Lichess</strong> para generar el código de copia.</p><a class="button" href="/auth/lichess?next=copia">Entrar con Lichess</a>';
  return `<p class="launcher-access-note is-open">Sesión iniciada${data.username ? ` · ${escapeHtml(data.username)}` : ''}</p><div class="launcher-link-app"><h3>Código para la app</h3><p>Pégalo en Perfil › Copia en la nube de la app Chedex Profesores. Sirve para subir, descargar y borrar tu copia; no permite leerla.</p><button type="button" class="button secondary" data-backup-token>Generar código para la app</button><div class="launcher-token" data-backup-token-box hidden><label>Tu código<input type="text" readonly data-backup-token-value></label><button type="button" class="button secondary" data-backup-copy>Copiar</button></div><p class="launcher-small">Se muestra una sola vez; si lo pierdes, genera otro. Guárdalo como una contraseña: quien lo tenga puede sustituir o borrar tu copia.</p><p class="launcher-small" role="status" aria-live="polite" data-backup-token-status></p></div>`;
}

export function formatAddedAt(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });
}

export const launcherRoles = Object.freeze({ cliente: 'Cliente', profesor: 'Profesor', admin: 'Admin' });

const roleSelect = user => `<label>Rol<select data-launcher-role="${escapeHtml(user.id)}" data-launcher-username="${escapeHtml(user.username)}">${Object.entries(launcherRoles).map(([value, label]) => `<option value="${value}"${(user.role || 'cliente') === value ? ' selected' : ''}>${label}</option>`).join('')}</select></label>`;

export function renderLauncherUsers(users) {
  if (!Array.isArray(users) || !users.length) return '<p class="work-help">Todavía nadie tiene acceso al Launcher.</p>';
  return users.map(user => `<article class="work-person"><h3>${escapeHtml(user.username)}</h3><p>Acceso desde el ${escapeHtml(formatAddedAt(user.addedAt))}</p>${roleSelect(user)}<button type="button" class="button secondary" data-launcher-remove="${escapeHtml(user.id)}" data-launcher-username="${escapeHtml(user.username)}">Quitar acceso</button></article>`).join('');
}
