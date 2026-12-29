// Service Worker: Damit die App auch ohne Internet aufgeht.
// Immer zuerst das Netz fragen (damit Updates sofort ankommen). Nur wenn das
// nicht klappt oder zu lange dauert, die zuletzt geladene Version zeigen.
// Die Daten der Liste (Supabase) laufen nicht hier durch.
const CACHE = "einkaufsliste-seite-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(networkFirst(req));
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  const network = fetch(req).then(async (res) => {
    if (res.ok) {
      await cache.put(req, res.clone());
      await removeOldVersions(cache, req.url);
    }
    return res;
  });
  const cached = (await cache.match(req)) || (await cache.match(req, { ignoreSearch: true }));
  if (!cached) return network;
  const slow = new Promise((resolve) => setTimeout(() => resolve(cached), 4000));
  return Promise.race([network.catch(() => cached), slow]);
}

// Von app.js?v=alt nur die neueste Version behalten
async function removeOldVersions(cache, url) {
  const u = new URL(url);
  if (!u.search) return;
  for (const old of await cache.keys()) {
    const o = new URL(old.url);
    if (o.pathname === u.pathname && o.search !== u.search) await cache.delete(old);
  }
}
