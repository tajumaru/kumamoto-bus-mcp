// public/sw.js の静的テスト。
// 構文チェックと、キャッシュ／Push 受け口の要所が残っていることを検証する。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const sw = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");

// --- 構文チェック ---
const file = join(tmpdir(), `busdoko-sw-${process.pid}.js`);
await writeFile(file, sw);
try {
  await run(process.execPath, ["--check", file]);
} catch (error) {
  assert.fail(`sw.js の構文エラー:\n${error.stderr || error.message}`);
} finally {
  await rm(file, { force: true });
}

// --- キャッシュまわり（既存の fetch ハンドラを壊していないこと） ---
const expectedCache = "busdoko-v516";
assert.ok(sw.includes(`const CACHE_NAME = "${expectedCache}";`), `キャッシュ名は ${expectedCache}`);
assert.ok(sw.includes('addEventListener("fetch"'), "fetch ハンドラがある");
assert.ok(sw.includes('url.pathname.startsWith("/api/")'), "/api/ をキャッシュしない分岐が残っている");
assert.ok(sw.includes('"/stops-lite.json"'), "install 時に stops-lite.json を先読みキャッシュする");
assert.ok(sw.includes('new Request("/", { cache: "reload" })'), "install 時にトップページ HTML を画面側キャッシュへ先読みする（監査ラウンド7・A1）");
assert.ok(sw.includes('"/style.css"'), "install 時に style.css を画面側キャッシュへ先読みする");

// クエリ付きのアクセスで既存のトップページを更新し、オフラインで通常の URL に返す。
{
  const origin = "https://busdoko.example";
  const entries = new Map([[`${origin}/`, "old"]]);
  const handlers = new Map();
  let online = true;
  let cacheName;
  let networkRequests = 0;
  const cache = {
    match: async key => entries.has(key) ? new Response(entries.get(key)) : undefined,
    put: async (key, value) => entries.set(key, await value.text()),
  };
  new Function("self", "caches", "fetch", sw)({
    location: { origin },
    addEventListener: (name, handle) => handlers.set(name, handle),
  }, { open: async name => { cacheName = name; return cache; } }, async () => {
    networkRequests++;
    if (!online) throw new Error("offline");
    return new Response("new");
  });
  async function visit(path) {
    let response, update;
    handlers.get("fetch")({
      request: new Request(origin + path),
      respondWith: promise => { response = promise; },
      waitUntil: promise => { update = promise; },
    });
    const body = await (await response).text();
    await update;
    return body;
  }
  assert.equal(await visit("/?stop=1"), "old");
  assert.deepEqual([...entries], [[`${origin}/`, "new"]]);
  assert.equal(cacheName, expectedCache);
  assert.equal(await visit("/style.css"), "new");
  assert.equal(cacheName, expectedCache, "style.css は画面側キャッシュに入る");
  for (const path of ["/times-chunks/times-0.json", "/trips-chunks/trips-31.json"]) {
    assert.equal(await visit(path), "new");
    assert.equal(cacheName, "busdoko-data");
  }
  online = false;
  assert.equal(await visit("/"), "new");
  assert.equal(await visit("/times-chunks/times-0.json"), "new");
  const before = networkRequests;
  const stored = [...entries];
  for (const path of ["/stop/tsumachi-suji/?from=search", "/stop/stop-board.js"]) {
    handlers.get("fetch")({
      request: new Request(origin + path),
      respondWith: () => assert.fail(`${path} を横取りしました`),
      waitUntil: () => assert.fail(`${path} の裏側の処理が始まりました`),
    });
  }
  assert.equal(networkRequests, before);
  assert.deepEqual([...entries], stored);
}

// 地図タイルは版ごとに分け、古い順に削除する。
{
  const handlers = new Map();
  const tiles = new Map();
  const tileName = expectedCache + "-tiles";
  const names = new Set([expectedCache, tileName, "busdoko-data", "busdoko-old-tiles"]);
  const cache = {
    match: async request => tiles.get(request.url)?.clone(),
    put: async (request, response) => tiles.set(request.url, response),
    keys: async () => [...tiles.keys()].map(url => new Request(url)),
    delete: async request => tiles.delete(request.url),
  };
  let calls = 0;
  new Function("self", "caches", "fetch", sw)({
    location: { origin: "https://busdoko.example" },
    addEventListener: (type, handler) => handlers.set(type, handler),
    clients: { claim: async () => {} },
  }, {
    keys: async () => [...names],
    open: async name => name === tileName ? cache : { match: async () => undefined },
    delete: async name => names.delete(name),
  }, async (request, options) => {
    calls++;
    assert.equal(options.mode, "cors");
    if (request.url.endsWith("/offline")) throw new Error("offline");
    return new Response("tile", { status: request.url.endsWith("/error") ? 503 : 200 });
  });

  const base = "https://tile.openstreetmap.org/";
  async function visitTile(path) {
    const pending = [];
    let result;
    handlers.get("fetch")({
      request: new Request(base + path, { mode: "no-cors" }),
      respondWith: promise => { result = promise; },
      waitUntil: promise => pending.push(promise),
    });
    const response = await result;
    await Promise.all(pending);
    return response;
  }
  for (const request of [new Request("https://a.tile.openstreetmap.org/1.png"),
                         new Request(base, { method: "POST" })]) {
    handlers.get("fetch")({ request, respondWith: () => assert.fail(request.url) });
  }
  assert.equal(await (await visitTile("1/0/0.png")).text(), "tile");
  assert.equal(await (await visitTile("1/0/0.png")).text(), "tile");
  assert.equal(calls, 1);
  assert.equal((await visitTile("error")).status, 503);
  await assert.rejects(visitTile("offline"), /offline/);
  assert.equal(tiles.size, 1);
  for (let i = 0; i < 300; i++) tiles.set(base + i, new Response());
  await visitTile("new");
  assert.equal(tiles.size, 300);
  assert.equal([...tiles.keys()][0], base + "1");
  assert.ok(tiles.has(base + "new"));

  let activation;
  handlers.get("activate")({ waitUntil: promise => { activation = promise; } });
  await activation;
  assert.deepEqual([...names], [expectedCache, tileName, "busdoko-data"]);
}

// --- install の成否（監査ラウンド6・A6） ---
// 画面側の先読みが途中で失敗したら、新しい SW は有効にならず
// （install が失敗し、半端な新キャッシュは消え、skipWaiting も
// 呼ばれない）、前の版が動き続ける。全部そろっても即有効化はせず、
// 待機中のままにし、画面側の「更新する」タップ（SKIP_WAITING の
// message）で初めて有効化する（閉じて開き直す手間をなくすため）。
{
  const origin = "https://busdoko.example";
  class FakeRequest {
    constructor(url) { this.url = new URL(url, origin).href; }
  }
  const makeEnv = failPath => {
    const handlers = new Map();
    const stores = new Map();
    const deleted = [];
    const appScripts = [];
    let skipped = false;
    const cachesMock = {
      open: async name => {
        if (!stores.has(name)) stores.set(name, new Map());
        const entries = stores.get(name);
        return {
          add: async request => {
            if (failPath && request.url.endsWith(failPath)) throw new Error("network error");
            if (name === expectedCache && request.url.startsWith(`${origin}/js/`)) {
              appScripts.push(request.url.slice(origin.length));
            }
            entries.set(request.url, "ok");
          },
        };
      },
      delete: async name => { deleted.push(name); return stores.delete(name); },
      keys: async () => [...stores.keys()],
    };
    new Function("self", "caches", "fetch", "Request", sw)({
      location: { origin },
      addEventListener: (name, handle) => handlers.set(name, handle),
      skipWaiting: () => { skipped = true; },
    }, cachesMock, async () => new Response("x"), FakeRequest);
    return { handlers, stores, deleted, appScripts, wasSkipped: () => skipped };
  };

  const okEnv = makeEnv(null);
  let okDone;
  okEnv.handlers.get("install")({ waitUntil: promise => { okDone = promise; } });
  await okDone;
  assert.ok(!okEnv.wasSkipped(), "先読みが全部そろっても即有効化せず待機中にとどまる");
  // 画面側の「更新する」タップが送る message で初めて有効化する。
  assert.equal(typeof okEnv.handlers.get("message"), "function", "message ハンドラがある");
  okEnv.handlers.get("message")({ data: { type: "OTHER" } });
  assert.ok(!okEnv.wasSkipped(), "関係ない message では有効化しない");
  okEnv.handlers.get("message")({ data: { type: "SKIP_WAITING" } });
  assert.ok(okEnv.wasSkipped(), "SKIP_WAITING の message で有効化する");
  const pageScripts = [...html.matchAll(/<script\b[^>]*?\s+src\s*=\s*(["'])(\/js\/[^"']+)\1/gi)]
    .map(([, , path]) => path);
  assert.ok(pageScripts.length > 0, "index.html に /js/ の読み込みがある");
  // PR 用の JS は通常ホームの描画後に動的に読み込む。
  assert.ok(html.includes('script.src = "/js/appbeport-promo.js"'));
  assert.ok(!okEnv.appScripts.includes("/js/appbeport-promo.js"), "広告 SDK は先読みしない");
  assert.deepEqual(okEnv.appScripts, pageScripts, "index.html と SW の JS 一覧が順序も含めて一致する");
  assert.ok(okEnv.stores.get(expectedCache)?.has(`${origin}/style.css`),
    "style.css が画面側キャッシュに先読みされる");
  for (const path of ["/castle-moon-v1.png", "/castle-sun-v1.png"]) {
    assert.ok(okEnv.stores.get(expectedCache)?.has(origin + path), path + " が先読みされる");
  }
  // 監査ラウンド7・A1：更新直後のオフライン起動に必要な HTML が
  // 新キャッシュに入っていること（入っていないと起動できない）。
  assert.ok(okEnv.stores.get(expectedCache)?.has(`${origin}/`),
    "トップページ HTML が新キャッシュに先読みされる（A1）");

  assert.ok(okEnv.stores.get(expectedCache)?.has(`${origin}/js/walk-direction.js`),
    "徒歩方向判定の JS が画面側キャッシュに先読みされる");

  const ngEnv = makeEnv("/js/stops.js");
  let ngDone;
  ngEnv.handlers.get("install")({ waitUntil: promise => { ngDone = promise; } });
  await assert.rejects(ngDone, "先読みが途中で失敗したら install が失敗する");
  assert.ok(!ngEnv.wasSkipped(), "失敗時は新しい SW を有効にしない");
  assert.ok(ngEnv.deleted.includes(expectedCache), "半端な新キャッシュを消す");
  assert.ok(!ngEnv.stores.has(expectedCache), "新キャッシュは残らない（旧版が動き続ける）");
}

// --- 版番号の三者一致（画面・JS・SW） ---
// 更新の途中で画面と JS の版が混ざると、新しい版で足した要素が無い
// 画面で起動が止まる（行き方検索が固まった実例）。startup.js は画面の
// 印（meta）と JS の APP_VERSION を照合して読み直すので、三者が常に
// 同じ番号であることをここで守る。
{
  assert.ok(html.includes("AppBePortPromo.showIfEligible("), "ホームで PR の表示条件を確認する");
  const core = await readFile(new URL("../public/js/core.js", import.meta.url), "utf8");
  const swVersion = Number(sw.match(/const CACHE_NAME = "busdoko-v(\d+)";/)?.[1]);
  const pageVersion = Number(html.match(/<meta name="busdoko-app-version" content="(\d+)">/)?.[1]);
  const jsVersion = Number(core.match(/const APP_VERSION = (\d+);/)?.[1]);
  assert.ok(Number.isInteger(swVersion) && swVersion > 0, "SW のキャッシュ名から版番号が取れる");
  assert.equal(pageVersion, swVersion, "index.html の版の印が SW の版と一致する");
  assert.equal(jsVersion, swVersion, "core.js の APP_VERSION が SW の版と一致する");
  // 照合と読み直しは、一番最初に読み込まれる core.js で行う（後段の
  // JS の配線が、古い画面に無い要素を触って止まる前に読み直すため）。
  assert.ok(core.includes("location.reload()"), "core.js に版の照合と読み直しがある");
  // 読み込み時に無防備に触ると、そのファイルの後ろの配線ごと止まる。
  // 新しい要素への読み込み時アクセスは、存在確認とセットで書く。
  const route = await readFile(new URL("../public/js/route.js", import.meta.url), "utf8");
  assert.ok(!route.includes('$("detail-back-itinerary").addEventListener'), "route.js の戻るボタン配線に存在確認がある");
  const startup = await readFile(new URL("../public/js/startup.js", import.meta.url), "utf8");
  assert.ok(!startup.includes('$("place-voice-button").disabled'), "startup.js の音声ボタン有効化に存在確認がある");
  // 更新の知らせと切り替えの配線（閉じて開き直す手間をなくす）：
  // 待機中 SW の検知→画面内の知らせ→タップで有効化を依頼→切り替え
  // 完了で1回だけ読み直し、がそろっていること。勝手に読み直す配線
  // （タップを介さない postMessage）が無いことも見る。
  assert.ok(html.includes('id="sw-update-bar"'), "index.html に更新の知らせバーがある");
  assert.ok(html.includes('id="sw-update-button"'), "知らせバーに更新ボタンがある");
  assert.ok(startup.includes("registration.waiting"), "待機中の SW を検知する");
  assert.ok(startup.includes("updatefound"), "新しい SW の出現を監視する");
  assert.ok(startup.includes("SKIP_WAITING"), "タップで待機中 SW の有効化を依頼する");
  assert.ok(startup.includes("controllerchange"), "切り替え完了を検知して読み直す");
  assert.ok(startup.includes("visibilitychange") && startup.includes("registration.update()"),
    "アプリに戻ってきた時に更新が無いか確認する");
}

// --- Push の受け口 ---
assert.ok(sw.includes('addEventListener("push"'), "push ハンドラがある");
assert.ok(sw.includes("showNotification"), "push で通知を表示する");
assert.ok(sw.includes('addEventListener("notificationclick"'), "notificationclick ハンドラがある");
assert.ok(sw.includes("openWindow"), "通知タップでアプリを開く分岐がある");

console.log("test-sw: OK（sw.js の構文、キャッシュ分岐、push / notificationclick ハンドラを確認）");
