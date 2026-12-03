// Kumamoto BusDoko の Service Worker。
// 画面と時刻表データを stale-while-revalidate でキャッシュし、
// 2回目以降の起動を速くする。表示は手元のキャッシュを使い、
// 裏側でネットワークから取り直して次回表示に備える
// （data.json はダイヤ改正で差し替わるため、この方式が必須）。
// キャッシュ対象には、起動時に先読みする検索用の軽量データ
// （stops-lite.json）も含まれる。fetch ハンドラが同一オリジンの
// GET を一律に扱うほか、install 時にも lite を先に入れておく。
// /api/ はリアルタイム情報なので絶対にキャッシュしない。
// あわせて、サーバーからの Web Push を受けて通知を表示する
// （push / notificationclick ハンドラ）。

const CACHE_NAME = "busdoko-v19";

self.addEventListener("install", event => {
  // 新しい SW を待機させず、すぐ有効化する。
  self.skipWaiting();
  // 検索用の軽量データは install の時点でキャッシュに入れておき、
  // 次回起動でネットワークを待たずに検索を使えるようにする。
  // 失敗しても SW の有効化は止めない。
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(CACHE_NAME);
      await cache.add(new Request("/stops-lite.json", { cache: "reload" }));
    } catch { /* オフライン等では諦める（fetch ハンドラ側で拾える） */ }
  })());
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

self.addEventListener("push", event => {
  // ペイロードは { title, body, url? } の JSON。壊れていても
  // 通知自体は必ず出す（出さないとブラウザに嫌われる）。
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    try {
      payload = { body: event.data ? event.data.text() : "" };
    } catch {
      payload = {};
    }
  }
  const title = typeof payload.title === "string" && payload.title
    ? payload.title : "Kumamoto BusDoko";
  const options = {
    body: typeof payload.body === "string" ? payload.body : "",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    data: { url: typeof payload.url === "string" && payload.url ? payload.url : "/" },
  };
  event.waitUntil((async () => {
    try {
      await self.registration.showNotification(title, options);
    } catch {
      // 表示に失敗しても SW を落とさない。
    }
  })());
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "/";
  const url = new URL(target, self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin !== self.location.origin) continue;
      // 既に開いているアプリがあれば、遷移してから前面に出す。
      try {
        if (client.url !== url && "navigate" in client) await client.navigate(url);
      } catch { /* 遷移できなくてもフォーカスは試す */ }
      return client.focus();
    }
    return self.clients.openWindow(url);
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

  url.search = "";
  const key = url.href;
  const cache = caches.open(CACHE_NAME);
  const cached = cache.then(store => store.match(key));
  const network = fetch(request).catch(() => null);
  const update = network.then(async response => {
    if (!response?.ok) return;
    const copy = response.clone();
    await (await cache).put(key, copy);
  });
  event.waitUntil(update.catch(() => {}));
  event.respondWith((async () => {
    const stored = await cached.catch(() => null);
    if (stored) return stored;
    const fresh = await network;
    if (fresh) return fresh;
    throw new Error("network unavailable and no cache");
  })());
});
