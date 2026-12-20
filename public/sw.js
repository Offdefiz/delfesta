// Delfesta — service worker mínimo e seguro.
// Regra de ouro: NUNCA cachear /api/ (estado da festa é sempre ao vivo).
// Só a casca estática entra em cache, com rede primeiro: a versão nova
// chega na hora e o cache é só plano B sem conexão.
const CACHE = 'delfesta-shell-v1';
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icon.svg',
  '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png',
  '/apple-touch-icon.png', '/favicon-32.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // API e qualquer coisa fora da casca: direto na rede, sem cache.
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/')) return;
  if (!SHELL.includes(url.pathname)) return;
  // Casca: rede primeiro (atualiza sempre), cache como reserva offline.
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});
