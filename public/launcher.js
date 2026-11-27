import { renderDownloads } from './launcher-ui.js';

const root = document.querySelector('#launcher-access');

async function load() {
  try {
    const response = await fetch('/api/launcher', { cache: 'no-store', headers: { 'X-Chedex-Request': '1' } });
    if (!response.ok) throw new Error();
    root.innerHTML = renderDownloads(await response.json());
  } catch {
    root.innerHTML = renderDownloads({ signedIn: false });
    root.insertAdjacentHTML('afterbegin', '<p class="launcher-access-note is-error" role="alert">No se ha podido comprobar el acceso. Vuelve a intentarlo más tarde.</p>');
  }
}

root?.addEventListener('click', async event => {
  const status = root.querySelector('[data-launcher-token-status]');
  if (event.target.closest('[data-launcher-copy]')) {
    const value = root.querySelector('[data-launcher-token-value]').value;
    try { await navigator.clipboard.writeText(value); status.textContent = 'Código copiado.'; }
    catch { root.querySelector('[data-launcher-token-value]').select(); status.textContent = 'Selecciónalo y cópialo manualmente.'; }
    return;
  }
  const button = event.target.closest('[data-launcher-token]');
  if (!button) return;
  button.disabled = true; status.textContent = 'Generando código…';
  try {
    const response = await fetch('/api/launcher/token', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-Chedex-Request': '1' } });
    const data = await response.json();
    if (!response.ok || typeof data.token !== 'string') throw new Error(data.error || 'No se ha podido generar el código.');
    root.querySelector('[data-launcher-token-value]').value = data.token;
    root.querySelector('[data-launcher-token-box]').hidden = false;
    button.textContent = 'Generar otro código';
    status.textContent = 'Código generado.';
  } catch (error) { status.textContent = error instanceof SyntaxError ? 'No se ha podido generar el código.' : error.message; }
  finally { button.disabled = false; }
});

load();
