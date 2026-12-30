/* Guarda la app entera para jugar sin conexión y la descifra en el dispositivo.
   Lo publicado está cifrado: sin la llave (que sale de la contraseña) solo se ve
   la pantalla de acceso. herramientas/construir.mjs rellena VERSION e INDICE.
   Cada fichero cifrado se llama como la huella de su contenido, así que entre
   versiones solo se descarga lo nuevo o lo que ha cambiado. */
const VERSION = '2.1.1';
const INDICE = '6e5f02938054cb6f7daa67d18fb7d36e';               // fichero cifrado con la lista: ruta -> nombre cifrado

const ALMACEN = 'al-galope-recursos', LLAVERO = 'al-galope-llave';
const BASE = self.registration.scope;
const dir = n => `${BASE}d/${n}`;
const TIPOS = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', json: 'application/json', webp: 'image/webp', png: 'image/png', woff2: 'font/woff2' };

async function trae(cache, n) {            // fichero cifrado: del almacén o de la red
  const hay = await cache.match(dir(n));
  if (hay) return hay.arrayBuffer();
  const r = await fetch(dir(n), { cache: 'no-store' });
  if (!r.ok) throw new Error(`${n}: ${r.status}`);
  const datos = await r.arrayBuffer(), suma = await crypto.subtle.digest('SHA-256', datos);
  const huella = [...new Uint8Array(suma)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
  if (huella !== n) throw new Error(`${n}: contenido distinto del esperado`);
  await cache.put(dir(n), new Response(datos));
  return datos;
}
const descifra = (llave, datos) => crypto.subtle.decrypt({ name: 'AES-GCM', iv: datos.slice(0, 12) }, llave, datos.slice(12));

async function abre(bruta) {               // { llave, lista } o null si la llave no es buena
  const cache = await caches.open(ALMACEN), datos = await trae(cache, INDICE);
  const llave = await crypto.subtle.importKey('raw', bruta, 'AES-GCM', false, ['decrypt']);
  let texto;
  try { texto = await descifra(llave, datos); } catch { return null; }
  return { llave, lista: JSON.parse(new TextDecoder().decode(texto)) };
}
let abierta;                               // se recuerda mientras viva el service worker
const acceso = () => abierta ??= (async () => {
  const guardada = await (await caches.open(LLAVERO)).match(`${BASE}llave`);
  return guardada ? abre(await guardada.arrayBuffer()) : null;
})().then(a => { if (!a) abierta = null; return a; }, e => { abierta = null; throw e; });

async function entra(bruta) {              // la pantalla de acceso manda la llave una sola vez
  const a = await abre(bruta);
  if (!a) return false;
  await (await caches.open(LLAVERO)).put(`${BASE}llave`, new Response(bruta));
  abierta = Promise.resolve(a);
  return true;
}

const esImagen = f => f.startsWith('img/');
async function completa(cuales, avisa) {
  const a = await acceso();
  if (!a) return;                          // sin contraseña no se descarga nada
  const cache = await caches.open(ALMACEN);
  const hay = new Set((await cache.keys()).map(r => r.url));
  const todos = Object.keys(a.lista).filter(cuales), total = todos.length;
  const faltan = todos.filter(f => !hay.has(dir(a.lista[f])));
  let quedan = faltan.length;
  if (quedan) avisa?.(total - quedan, total);
  let fallo;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (faltan.length) {
      const f = faltan.shift();
      try { await trae(cache, a.lista[f]); quedan--; } catch (e) { fallo = e; }
      if (quedan % 5 === 0) avisa?.(total - quedan, total);
    }
  }));
  if (fallo) throw fallo;                  // se reintentará; lo ya bajado queda guardado
}

let repaso;                                // un solo repaso a la vez aunque haya varias pestañas
const repasa = () => repaso ??= completa(() => true, async (hay, total) => {
  for (const c of await self.clients.matchAll()) c.postMessage({ hay, total });
}).catch(() => {}).finally(() => { repaso = null; });

async function limpia() {                  // borra lo que ya no vale, incluidas las copias sin cifrar de antes de la 2.1.0
  const a = await acceso(), cache = await caches.open(ALMACEN);   // si falla la red no se borra nada
  const vigentes = new Set([INDICE, ...Object.values(a?.lista ?? {})].map(dir));
  for (const r of await cache.keys()) if (!vigentes.has(r.url)) await cache.delete(r);
}

self.addEventListener('install', e => e.waitUntil(completa(f => !esImagen(f))));
self.addEventListener('activate', e => e.waitUntil(limpia().catch(() => {}).then(() => self.clients.claim())));
self.addEventListener('message', e => {
  if (e.data === 'activa') self.skipWaiting();
  if (e.data === 'repasa') e.waitUntil(repasa());
  if (e.data?.llave) e.waitUntil(entra(e.data.llave).then(ok => ok ? 'bien' : 'mal', () => 'red').then(r => e.ports[0].postMessage(r)));
});
self.addEventListener('fetch', e => {
  const url = e.request.url.split(/[?#]/)[0];
  if (e.request.method !== 'GET' || !url.startsWith(BASE)) return;
  const f = decodeURI(url.slice(BASE.length)) || 'index.html';
  if (f === 'sw.js' || f.startsWith('d/')) return;
  e.respondWith((async () => {
    try {
      const a = await acceso();
      if (a && Object.hasOwn(a.lista, f)) {
        const datos = await trae(await caches.open(ALMACEN), a.lista[f]);
        return new Response(await descifra(a.llave, datos), { headers: { 'Content-Type': TIPOS[f.split('.').pop()] ?? 'application/octet-stream' } });
      }
    } catch {}
    return fetch(e.request);               // sin llave: la pantalla de acceso, que es pública
  })());
});
