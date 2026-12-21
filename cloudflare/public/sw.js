// Kumamoto BusDoko の Service Worker。
// 画面と時刻表データを stale-while-revalidate でキャッシュし、
// 2回目以降の起動を速くする。表示は手元のキャッシュを使い、
// 裏側でネットワークから取り直して次回表示に備える
// （data.json はダイヤ改正で差し替わるため、この方式が必須）。
// キャッシュ対象には、起動時に先読みする検索用の軽量データ
// （stops-lite.json）も含まれる。fetch ハンドラが同一オリジンの
// GET を扱うほか、install 時にも lite を先に入れておく。
// /events.json は取得時に最新の定義を使えるようネットワークを優先する。
// /api/ はリアルタイム情報なので絶対にキャッシュしない。
// あわせて、サーバーからの Web Push を受けて通知を表示する
// （push / notificationclick ハンドラ）。

const CACHE_NAME = "busdoko-v518";
const TILE_CACHE_NAME = CACHE_NAME + "-tiles";
const TILE_LIMIT = 300;

// 時刻表などのデータファイルは、画面側の版（CACHE_NAME）とは別の
// キャッシュに分ける。画面の更新のたびに大きな時刻表まで捨てて
// 取り直すと、読み込みが遅くなり失敗も増えるため。データの新旧は
// ファイル自体の版（version）で判定する（アプリ側の照合がある）。
const DATA_CACHE_NAME = "busdoko-data";
const DATA_PATHS = new Set(["/data.json", "/stops-lite.json", "/stops-routes.json", "/stops-geo.json", "/poi.json", "/fares.json", "/trip-map.json", "/route-map.json", "/kansui.json", "/events.json"]);

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    // 検索用の軽量データは install の時点でキャッシュに入れておき、
    // 次回起動でネットワークを待たずに検索を使えるようにする。
    // データ側キャッシュは版をまたいで共有するので、こちらの失敗は
    // SW の有効化を止めない（fetch ハンドラ側でも拾える）。
    try {
      const cache = await caches.open(DATA_CACHE_NAME);
      await cache.add(new Request("/stops-lite.json", { cache: "reload" }));
    } catch { /* オフライン等では諦める（fetch ハンドラ側で拾える） */ }
    // 画面スタイル（style.css）は段階2で、本体スクリプト（public/js/）は
    // 段階3で index.html から分離した。オフラインでも従来どおり表示・
    // 動作できるよう、画面側キャッシュへ install の時点で入れておく。
    // 画面側の先読みは「全部そろって初めて新版を有効にする」
    // （監査ラウンド6・A6）。途中で1本でも失敗したら、半端な新
    // キャッシュを消して install 自体を失敗させる。すると新しい SW
    // は有効にならず activate（旧キャッシュの削除）も走らないため、
    // 端末は前の版のまま動き続け、次の更新機会に再挑戦できる。
    // 旧実装は失敗を握りつぶして有効化していたため、回線が不安定な
    // 更新直後は旧キャッシュだけが消え、次のオフライン起動で
    // 起動用 JS が無くアプリが開けなくなる恐れがあった。
    const appCache = await caches.open(CACHE_NAME);
    try {
      // トップページの HTML も先読みに含める（監査ラウンド7・A1）。
      // HTML が新キャッシュに無いと、更新直後にオフラインで開き直した
      // 端末は旧キャッシュ（activate で削除済み）にも新キャッシュにも
      // 起動画面が無く、保存済みの時刻表があっても起動できない。
      await appCache.add(new Request("/", { cache: "reload" }));
      await appCache.add(new Request("/style.css", { cache: "reload" }));
      await appCache.add(new Request("/castle-moon-v1.png", { cache: "reload" }));
      await appCache.add(new Request("/castle-sun-v1.png", { cache: "reload" }));
      for (const path of ["/js/core.js", "/js/qr.js", "/js/simple.js", "/js/home.js", "/js/push.js", "/js/stops.js", "/js/departures.js", "/js/detail.js", "/js/map.js", "/js/places.js", "/js/route.js", "/js/walk-direction.js", "/js/poi.js", "/js/realtime.js", "/js/data.js", "/js/startup.js"]) {
        await appCache.add(new Request(path, { cache: "reload" }));
      }
    } catch (error) {
      await caches.delete(CACHE_NAME);
      throw error;
    }
    // ここでは有効化しない。新しい SW は「待機中」のままにし、
    // 画面側が出す「新しい版があります」の知らせを本人がタップした
    // 時だけ、message ハンドラ経由で有効化する。以前は即有効化して
    // いたが、画面は古い版のまま残るため、実際に切り替わるのは
    // アプリを完全に閉じて開き直した時で、利用者に手間だった。
    // 先読みが全部そろった版だけが待機に入る点は従来どおり。
  })());
});

// 画面側の「更新する」タップで有効化する受け口。
self.addEventListener("message", event => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    // 旧キャッシュに時刻表データが残っていれば、先にデータ側へ
    // 引き継ぐ（大きなファイルの取り直しを避ける）。
    const dataCache = await caches.open(DATA_CACHE_NAME);
    const names = await caches.keys();
    for (const name of names) {
      if (!name.startsWith("busdoko-") || name === CACHE_NAME || name === DATA_CACHE_NAME || name === TILE_CACHE_NAME) continue;
      const old = await caches.open(name);
      for (const path of DATA_PATHS) {
        if (await dataCache.match(path)) continue;
        const hit = await old.match(path);
        if (hit) await dataCache.put(path, hit);
      }
    }
    // バージョンが古い画面側キャッシュは捨てる（データ側は残す）。
    await Promise.all(names
      .filter(name => name.startsWith("busdoko-") && name !== CACHE_NAME && name !== DATA_CACHE_NAME && name !== TILE_CACHE_NAME)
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
    icon: "/icon-192-v4.png",
    badge: "/icon-192-v4.png",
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
  if (url.hostname === "tile.openstreetmap.org") {
    event.respondWith((async () => {
      const cache = await caches.open(TILE_CACHE_NAME).catch(() => null);
      const hit = await cache?.match(request).catch(() => null);
      if (hit) return hit;

      // Leaflet の画像リクエストでも HTTP ステータスを確認できるようにする。
      const response = await fetch(request, { mode: "cors", credentials: "omit" });
      if (cache && response.ok) {
        event.waitUntil(cache.put(request, response.clone()).then(async () => {
          const keys = await cache.keys();
          await Promise.all(keys.slice(0, -TILE_LIMIT).map(key => cache.delete(key)));
        }).catch(() => {}));
      }
      return response;
    })());
    return;
  }
  // その他の外部リクエストには関与しない。
  if (url.origin !== self.location.origin) return;
  // リアルタイム情報は絶対にキャッシュしない。
  if (url.pathname.startsWith("/api/")) return;
  if (url.pathname.startsWith("/stop/")) return;
  // SW 自身の更新チェックを邪魔しない。
  if (url.pathname === "/sw.js") return;

  // 勝利演出はその時点で取得できた結果だけを使う。
  if (url.pathname === "/roasso-result.json") {
    event.respondWith(fetch(request, { cache: "no-cache" }));
    return;
  }

  url.search = "";
  const key = url.href;
  const cache = caches.open((DATA_PATHS.has(url.pathname) || /^(?:\/times-chunks\/times|\/trips-chunks\/trips)-\d+\.json$/.test(url.pathname))
    ? DATA_CACHE_NAME : CACHE_NAME);
  const cached = cache.then(store => store.match(key)).catch(() => null);
  const networkFirst = url.pathname === "/events.json";
  const network = (networkFirst ? fetch(request, { cache: "no-cache" }) : fetch(request)).catch(() => null);
  const update = network.then(async response => {
    if (!response?.ok) return;
    const copy = response.clone();
    await (await cache).put(key, copy);
  });
  event.waitUntil(update.catch(() => {}));
  event.respondWith((async () => {
    if (networkFirst) {
      const fresh = await network;
      if (fresh?.ok) return fresh;
    }
    const stored = await cached;
    if (stored) return stored;
    const fresh = await network;
    if (fresh) return fresh;
    throw new Error("network unavailable and no cache");
  })());
});
