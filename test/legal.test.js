import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../worker/index.js';
import { documentRoutes } from '../public/routes.js';

test('legal pages have standalone canonical routes and their HTML assets cannot be requested directly',async()=>{
  for(const path of ['/aviso-legal','/privacidad','/cookies','/terminos']){
    const response=await worker.fetch(new Request('https://chedex.app'+path),{ASSETS:{fetch:request=>{assert.equal(new URL(request.url).pathname,'/'+documentRoutes[path]);return new Response('Legal');}}});
    assert.equal(response.status,200);
    const canonical=await worker.fetch(new Request('https://chedex.app'+path+'/'),{});assert.equal(canonical.headers.get('location'),'https://chedex.app'+path);
    assert.equal((await worker.fetch(new Request('https://chedex.app/'+documentRoutes[path]),{})).status,404);
  }
});
test('Android app privacy policy has its own public route and describes every network destination',async()=>{
  const path='/privacidad-app';
  const response=await worker.fetch(new Request('https://chedex.app'+path),{ASSETS:{fetch:request=>{assert.equal(new URL(request.url).pathname,'/'+documentRoutes[path]);return new Response('Legal');}}});
  assert.equal(response.status,200);
  assert.equal((await worker.fetch(new Request('https://chedex.app/'+documentRoutes[path]),{})).status,404);
  const html=readFileSync(new URL('../public/'+documentRoutes[path],import.meta.url),'utf8');
  assert.match(html,/<link rel="canonical" href="https:\/\/chedex\.app\/privacidad-app">/);
  for(const text of ['app.chedex.profesores','lichess.org','github.com','chedexapp@proton.me'])assert.ok(html.includes(text),text);
  assert.doesNotMatch(html,/name="robots" content="noindex"|POR COMPLETAR/);
});
test('legal footer and privacy information are available on public and private entry points',()=>{
  for(const file of ['index.html','projects.html','account.html','admin.html','reviews.html',...['/aviso-legal','/privacidad','/cookies','/terminos'].map(path=>documentRoutes[path])]){
    const html=readFileSync(new URL('../public/'+file,import.meta.url),'utf8');
    for(const path of ['/aviso-legal','/privacidad','/cookies','/terminos'])assert.ok(html.includes(`href="${path}"`),file+path);
    assert.ok(html.includes('data-cookie-settings'),file);
    assert.ok(html.includes('/cookie-ui.js'),file);
    assert.doesNotMatch(html,/href="#/);
  }
});
test('fonts are self-hosted and their assets and licence are reachable without weakening private-page CSP',async()=>{
  const css=readFileSync(new URL('../public/style.css',import.meta.url),'utf8');assert.doesNotMatch(css,/fonts\.(googleapis|gstatic)\.com/);assert.match(css,/\/fonts\/dm-sans-latin\.woff2/);
  for(const path of ['/fonts/dm-sans-latin.woff2','/fonts/dm-sans-latin-ext.woff2','/fonts/OFL.txt','/legal.css','/cookie-ui.js','/legal.js']){
    assert.equal((await worker.fetch(new Request('https://chedex.app'+path),{ASSETS:{fetch:()=>new Response('asset')}})).status,200,path);
  }
  const account=await worker.fetch(new Request('https://chedex.app/cuenta'),{ASSETS:{fetch:()=>new Response('Private')}});
  assert.ok(account.headers.get('content-security-policy').includes("font-src 'self'"));assert.ok(!account.headers.get('content-security-policy').includes('google'));
});
test('las políticas de la web y de la app explican la copia cifrada en la nube con revisión nueva',()=>{
  for(const file of ['privacy.html','privacy-app.html']){
    const html=readFileSync(new URL('../public/'+file,import.meta.url),'utf8');
    assert.ok(html.includes('<time datetime="2026-12-02">'),file);
    for(const text of ['copia cifrada en tu dispositivo','ID de Lichess','no puede leer','copia actual y la anterior','12 meses sin actividad','«Borrar copia de la nube»','sin la contraseña de copia no hay forma de recuperarla'])assert.ok(html.includes(text),file+': '+text);
  }
  assert.doesNotMatch(readFileSync(new URL('../public/privacy-app.html',import.meta.url),'utf8'),/sin cuenta ni servidor de Chedex|no envía tus datos a un servidor de Chedex|Como Chedex no almacena estos datos/);
});
