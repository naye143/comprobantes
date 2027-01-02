// Service worker: guarda la "cáscara" de la app para que abra rápido, y lo último que se vio
// (resumen, cuentas, comprobantes y sus fotos) para poder mirarlo sin internet.
// Con internet siempre se piden los datos frescos; lo guardado se usa solo si no hay red.
const CACHE = 'nayes-app-v52';
const DATOS = 'nayes-datos'; // respuestas de la app (listas, resumen…)
const ARCHIVOS = 'nayes-archivos'; // fotos/PDF de los comprobantes
const MAX_ARCHIVOS = 400;
const SHELL = ['./', 'icon.svg', 'manifest.webmanifest'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) =>
  e.waitUntil(
    caches
      .keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE && k !== DATOS && k !== ARCHIVOS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  )
);

// Rutas de datos que vale la pena guardar (no el QR, ni el login, ni acciones)
const GUARDABLE = /\/api\/(yo|resumen|cuentas|comprobantes?|archivo|facturas|whatsapp|deudas?)(\/|$)/;

async function guardar(nombre, req, r) {
  const cuerpo = await r.clone().blob();
  const h = new Headers(r.headers);
  h.set('x-guardado', String(Date.now()));
  const c = await caches.open(nombre);
  await c.put(req, new Response(cuerpo, { status: r.status, statusText: r.statusText, headers: h }));
  if (nombre === ARCHIVOS) {
    const ks = await c.keys();
    for (const k of ks.slice(0, Math.max(0, ks.length - MAX_ARCHIVOS))) await c.delete(k);
  }
}

async function datos(req, url) {
  const nombre = /\/api\/(archivo|facturas\/boleta)/.test(url.pathname) ? ARCHIVOS : DATOS;
  try {
    const red = fetch(req).then((r) => {
      if (r.ok) guardar(nombre, req, r).catch(() => {});
      return r;
    });
    // señal muy lenta: si hay algo guardado y la red tarda más de 8 s, se muestra lo guardado
    const lento = new Promise((_, mal) => setTimeout(() => mal(new Error('lento')), 8000));
    const g0 = await caches.match(req, { cacheName: nombre });
    return await (g0 ? Promise.race([red, lento]) : red);
  } catch (err) {
    // sin internet: lo último guardado, marcado para que la app avise
    const g = await caches.match(req, { cacheName: nombre });
    if (!g) throw err;
    const h = new Headers(g.headers);
    h.set('x-sin-red', h.get('x-guardado') || '1');
    return new Response(await g.blob(), { status: g.status, statusText: g.statusText, headers: h });
  }
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname === '/qr') return;
  if (url.pathname.includes('/api/')) {
    if (GUARDABLE.test(url.pathname)) e.respondWith(datos(e.request, url));
    return;
  }
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then((r) => {
        const copia = r.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copia));
        return r;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: false }).then((g) => g || caches.match(e.request, { ignoreSearch: true })))
  );
});

// Avisos al celu: mostrar la notificación y, al tocarla, abrir la app en esa pantalla
self.addEventListener('push', (e) => {
  let d = {};
  try {
    d = e.data ? e.data.json() : {};
  } catch {
    d = { title: 'Comprobantes', body: e.data?.text() || '' };
  }
  e.waitUntil(
    self.registration.showNotification(d.title || 'Comprobantes', {
      body: d.body || '',
      tag: d.tag,
      icon: 'icon-192.png',
      badge: 'icon-192.png',
      data: { url: d.url || '#/' },
    })
  );
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const ir = e.notification.data?.url || '#/';
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
      const c = cs.find((x) => x.url.startsWith(self.registration.scope));
      if (c) {
        c.postMessage({ ir });
        return c.focus();
      }
      return self.clients.openWindow(new URL(ir, self.registration.scope).href);
    })
  );
});
