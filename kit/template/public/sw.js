// __MANIFEST_NAME__ の Service Worker。
// 画面と時刻表データを stale-while-revalidate でキャッシュし、
// 2回目以降の起動を速くする。表示は手元のキャッシュを使い、
// 裏側でネットワークから取り直して次回表示に備える
// （data.json はダイヤ改正で差し替わるため、この方式が必須）。
// /api/ はリアルタイム情報なので絶対にキャッシュしない。
const CACHE_NAME = "busdoko-v1";

self.addEventListener("install", () => {
  // 新しい SW を待機させず、すぐ有効化する。
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    // バージョンが古いキャッシュは捨てる。
    const names = await caches.keys();
    await Promise.all(names
      .filter(name => name.startsWith("busdoko-") && name !== CACHE_NAME)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  // 同一オリジン以外（地図タイル・外部APIなど）は関与しない。
  if (url.origin !== self.location.origin) return;
  // リアルタイム情報は絶対にキャッシュしない。
  if (url.pathname.startsWith("/api/")) return;
  // SW 自身の更新チェックを邪魔しない。
  if (url.pathname === "/sw.js") return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request, { ignoreSearch: true });
    const network = fetch(request).then(async response => {
      if (response.ok) {
        await cache.put(request, response.clone());
      }
      return response;
    }).catch(() => null);
    if (cached) {
      // キャッシュを即返し、裏で新しいものに取り替える。
      event.waitUntil(network);
      return cached;
    }
    const fresh = await network;
    if (fresh) return fresh;
    // キャッシュもネットワークも無い場合は通常通り失敗させる。
    throw new Error("network unavailable and no cache");
  })());
});
