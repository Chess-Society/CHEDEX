import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import worker from '../worker/index.js';
import { sectionRoutes, documentRoutes } from '../public/routes.js';

test('section URLs serve the page without redirecting to the homepage', async () => {
  for (const path of Object.keys(sectionRoutes)) {
    let assetRequest;
    const response = await worker.fetch(new Request(`https://chedex.app${path}`), {
      ASSETS: { fetch: request => {
        assetRequest = request;
        return new Response('Chedex', { headers: { 'Content-Type': 'text/html' } });
      } },
    });
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('location'), null, path);
    assert.equal(new URL(assetRequest.url).pathname, '/index.html', path);
    assert.equal(await response.text(), 'Chedex', path);
  }
});

test('page aliases redirect to canonical paths', async () => {
  for (const [path, expected] of [['/index.html', '/'], ['/apoyo/', '/apoyo'], ['/equipo//', '/equipo']]) {
    const response = await worker.fetch(new Request(`https://chedex.app${path}`), {});
    assert.equal(response.status, 308, path);
    assert.equal(response.headers.get('location'), `https://chedex.app${expected}`);
  }
});

test('unknown and old application routes stay unavailable', async () => {
  for (const path of ['/desconocido', '/api/config', '/auth/login', '/app/tarjeta']) {
    const response = await worker.fetch(new Request(`https://chedex.app${path}`), {});
    assert.equal(response.status, 404, path);
  }
});

test('navigation module is served as a static asset', async () => {
  const response = await worker.fetch(new Request('https://chedex.app/routes.js'), {
    ASSETS: { fetch: request => {
      assert.equal(new URL(request.url).pathname, '/routes.js');
      return new Response('module');
    } },
  });
  assert.equal(await response.text(), 'module');
});

test('admin serves its own uncached shell and does not expose the HTML file directly', async () => {
  const response = await worker.fetch(new Request('https://chedex.app/admin'), {
    ASSETS: { fetch: request => {
      assert.equal(new URL(request.url).pathname, '/admin.html');
      return new Response('<h1>Administración</h1>', { headers: { 'Content-Type': 'text/html' } });
    } },
  });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Administración/);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
  assert.ok(response.headers.get('Content-Security-Policy').includes("frame-ancestors 'none'"));
  assert.equal((await worker.fetch(new Request('https://chedex.app/admin.html'), {})).status, 404);
});

test('page links use supported clean URLs and every route has a target', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /href="#/);
  for (const [, href] of html.matchAll(/href="(\/[^"\s]*)"/g)) {
    const path = new URL(href, "https://chedex.app").pathname;
    if (!/\.[a-z]+$/.test(path)) assert.ok(path === '/admin' || (path === '/cuenta' || Object.hasOwn(documentRoutes,path)) || Object.hasOwn(sectionRoutes, path), path);
  }
  for (const section of Object.values(sectionRoutes)) assert.ok(html.includes(`id="${section}"`), section);
});

 test('projects has its own page, separate from the landing', async () => {
  const response = await worker.fetch(new Request('https://chedex.app/proyectos'), {
    ASSETS: { fetch: request => {
      assert.equal(new URL(request.url).pathname, '/projects.html');
      return new Response('Projects');
    } },
  });
  assert.equal(response.status, 200);
  const landing = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const projects = readFileSync(new URL('../public/projects.html', import.meta.url), 'utf8');
  assert.match(landing, /href="\/proyectos"/);
  assert.doesNotMatch(landing, /Rexher Cup|ChessDare|Escacsify|CheMatch/);
  for (const url of ['https://rexhercup.com/', 'https://chessdare.com/', 'https://escacsify.com/', 'https://chematch.chedex-chesssociety.workers.dev/landing', '/chematch-logo.webp']) assert.ok(projects.includes(url));
});

test('account shell is private, canonical and cannot be fetched through its asset filename', async () => {
  const response = await worker.fetch(new Request('https://chedex.app/cuenta'), {
    ASSETS: { fetch: request => {
      assert.equal(new URL(request.url).pathname, '/account.html');
      return new Response('Mi espacio');
    } },
  });
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, nofollow');
  assert.ok(response.headers.get('Content-Security-Policy').includes("frame-ancestors 'none'"));
  const canonical = await worker.fetch(new Request('https://chedex.app/cuenta/'), {});
  assert.equal(canonical.headers.get('Location'), 'https://chedex.app/cuenta');
  assert.equal((await worker.fetch(new Request('https://chedex.app/account.html'), {})).status, 404);
});

test('public opinions have a standalone page and workspace modules are served', async () => {
  const response = await worker.fetch(new Request('https://chedex.app/opiniones'), { ASSETS: { fetch: request => {
    assert.equal(new URL(request.url).pathname, '/reviews.html'); return new Response('Opiniones');
  } } });
  assert.equal(response.status, 200);
  for (const path of ['/site-animations.js','/vendor/animejs.js','/vendor/animejs.LICENSE.txt','/button-effects.js','/interaction-ui.js','/account-home.js','/team-workspace.js','/team-data.js','/workspace.css','/workspace-ui.js','/admin-workspace.js','/account.js','/project-data.js','/portal-nav.js','/reviews.js','/dash.css','/dash-data.js','/dash-today.js','/dash-projects.js','/dash-share.js','/account-dash.js']) {
    const asset = await worker.fetch(new Request(`https://chedex.app${path}`), { ASSETS: { fetch: () => new Response('asset') } });
    assert.equal(asset.status, 200, path);
  }
});

test('services has a dedicated page while the landing keeps its service summary',async()=>{
  const response=await worker.fetch(new Request('https://chedex.app/servicios'),{ASSETS:{fetch:request=>{
    assert.equal(new URL(request.url).pathname,'/services.html');return new Response('Servicios');
  }}});
  assert.equal(response.status,200);
  assert.equal((await worker.fetch(new Request('https://chedex.app/servicios/'),{})).headers.get('location'),'https://chedex.app/servicios');
  assert.equal((await worker.fetch(new Request('https://chedex.app/services.html'),{})).status,404);
  const page=readFileSync(new URL('../public/services.html',import.meta.url),'utf8');
  const landing=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  assert.ok(landing.includes('id="services-catalog"'));
  assert.doesNotMatch(page,/href="[^"]*#/);
  assert.ok(page.includes('data-scroll-to="edicion-video"'));
  for(const section of ['apoyo-puntual','representacion','acompanamiento','edicion-video','como-empezamos'])assert.ok(page.includes(`id="${section}"`));
  for(const expected of ['Qué incluye','Representación y eventos','Sin permanencia','Proton Meet','https://www.instagram.com/lachulapa.es','https://www.tiktok.com/@lachulapa.estudio'])assert.ok(page.includes(expected),expected);
  for(const path of ['/services.css','/la-chulapa.jpg'])assert.equal((await worker.fetch(new Request(`https://chedex.app${path}`),{ASSETS:{fetch:()=>new Response('asset')}})).status,200);
});

test('Pulse tiene página propia, beta visible y acceso externo explícito sin redirección automática', async () => {
  const response = await worker.fetch(new Request('https://chedex.app/pulse'), { ASSETS: { fetch: request => {
    assert.equal(new URL(request.url).pathname, '/pulse.html');
    return new Response('Pulse beta');
  } } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('location'), null);
  assert.equal((await worker.fetch(new Request('https://chedex.app/pulse/'), {})).headers.get('location'), 'https://chedex.app/pulse');
  assert.equal((await worker.fetch(new Request('https://chedex.app/pulse.html'), {})).status, 404);
  const html = readFileSync(new URL('../public/pulse.html', import.meta.url), 'utf8');
  assert.match(html, /Versión beta/);
  assert.match(html, /href="https:\/\/chedexpulse\.app\/" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /Los tableros interactivos están en chedexpulse\.app/);
  assert.match(html, /Aprende ajedrez/);
  assert.match(html, /Disponible ahora/);
  assert.match(html, /Ningún profesor ha revisado todavía los contenidos/);
  assert.doesNotMatch(html, /observatorio|retransmisiones de Lichess|FIDE/i);
  assert.doesNotMatch(html, /<iframe|http-equiv="refresh"/i);
  for (const file of ['index.html', 'services.html', 'projects.html', 'account.html']) {
    assert.match(readFileSync(new URL('../public/' + file, import.meta.url), 'utf8'), /href="\/pulse" class="nav-pulse">Pulse <span>Beta<\/span>/, file);
  }
  assert.equal((await worker.fetch(new Request('https://chedex.app/pulse.css'), { ASSETS: { fetch: () => new Response('css') } })).status, 200);
});

test('Launcher tiene página propia sin indexar, enlace en la navegación y assets permitidos', async () => {
  const response = await worker.fetch(new Request('https://chedex.app/launcher'), { ASSETS: { fetch: request => {
    assert.equal(new URL(request.url).pathname, '/launcher.html');
    return new Response('Launcher');
  } } });
  assert.equal(response.status, 200);
  assert.equal((await worker.fetch(new Request('https://chedex.app/launcher/'), {})).headers.get('location'), 'https://chedex.app/launcher');
  assert.equal((await worker.fetch(new Request('https://chedex.app/launcher.html'), {})).status, 404);
  const html = readFileSync(new URL('../public/launcher.html', import.meta.url), 'utf8');
  assert.match(html, /<meta name="robots" content="noindex">/);
  assert.match(html, /href="\/launcher" aria-current="page">Launcher<\/a>/);
  assert.doesNotMatch(html, /\sstyle=|<script>/);
  for (const file of ['index.html', 'services.html', 'projects.html', 'pulse.html', 'account.html', 'reviews.html', 'legal-notice.html', 'privacy.html', 'cookies.html', 'terms.html']) {
    assert.match(readFileSync(new URL('../public/' + file, import.meta.url), 'utf8'), /Pulse <span>Beta<\/span><\/a><a href="\/launcher">Launcher<\/a>/, file);
  }
  for (const path of ['/launcher.css', '/launcher.js', '/launcher-ui.js']) {
    assert.equal((await worker.fetch(new Request(`https://chedex.app${path}`), { ASSETS: { fetch: () => new Response('asset') } })).status, 200, path);
  }
});

test('/copia tiene página propia sin indexar, con el aviso literal y sus assets', async () => {
  const response = await worker.fetch(new Request('https://chedex.app/copia'), { ASSETS: { fetch: request => {
    assert.equal(new URL(request.url).pathname, '/copia.html');
    return new Response('Copia');
  } } });
  assert.equal(response.status, 200);
  assert.equal((await worker.fetch(new Request('https://chedex.app/copia/'), {})).headers.get('location'), 'https://chedex.app/copia');
  assert.equal((await worker.fetch(new Request('https://chedex.app/copia.html'), {})).status, 404);
  const html = readFileSync(new URL('../public/copia.html', import.meta.url), 'utf8');
  assert.match(html, /<meta name="robots" content="noindex">/);
  assert.ok(html.includes('Si olvidas la contraseña de copia, no hay recuperación posible. Ni nosotros podremos ayudarte: es el precio de que no podamos ver nada.'));
  assert.match(html, /<script src="\/copia\.js" type="module"><\/script>/);
  assert.doesNotMatch(html, /\sstyle=|<script>/);
  assert.equal((await worker.fetch(new Request('https://chedex.app/copia.js'), { ASSETS: { fetch: () => new Response('asset') } })).status, 200);
});

test('Tempo tiene página propia, enlace en la navegación y botón que abre la app en pestaña nueva', async () => {
  const response = await worker.fetch(new Request('https://chedex.app/tempo'), { ASSETS: { fetch: request => {
    assert.equal(new URL(request.url).pathname, '/tempo.html');
    return new Response('Tempo');
  } } });
  assert.equal(response.status, 200);
  assert.equal((await worker.fetch(new Request('https://chedex.app/tempo/'), {})).headers.get('location'), 'https://chedex.app/tempo');
  assert.equal((await worker.fetch(new Request('https://chedex.app/tempo.html'), {})).status, 404);
  const html = readFileSync(new URL('../public/tempo.html', import.meta.url), 'utf8');
  assert.match(html, /Lee la <span class="tempo-accent">posición<\/span>\./);
  assert.doesNotMatch(html, /href="\/tempo\/app\//); // la web de la app está cerrada: solo «Próximamente»
  assert.match(html, /Próximamente en<\/small><strong>Android/);
  assert.match(html, /href="\/tempo" aria-current="page">Tempo<\/a>/);
  assert.match(html, /juego de entrenamiento/);
  assert.doesNotMatch(html, /\sstyle=|<script>/);
  for (const file of ['index.html', 'services.html', 'projects.html', 'pulse.html', 'launcher.html', 'account.html', 'reviews.html', 'legal-notice.html', 'privacy.html', 'cookies.html', 'terms.html']) {
    assert.match(readFileSync(new URL('../public/' + file, import.meta.url), 'utf8'), /Launcher<\/a><a href="\/tempo">Tempo<\/a>/, file);
  }
  assert.equal((await worker.fetch(new Request('https://chedex.app/tempo.css'), { ASSETS: { fetch: () => new Response('css') } })).status, 200);
  assert.equal((await worker.fetch(new Request('https://chedex.app/tempo-pieces/bN.svg'), { ASSETS: { fetch: () => new Response('svg') } })).status, 200);
  assert.equal((await worker.fetch(new Request('https://chedex.app/tempo-pieces/xN.svg'), { ASSETS: { fetch: () => new Response('svg') } })).status, 404);
  for (const piece of html.match(/\/tempo-pieces\/\w+\.svg/g)) assert.ok(existsSync(new URL('../public' + piece, import.meta.url)), piece);
});
