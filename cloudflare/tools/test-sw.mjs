// public/sw.js の静的テスト。
// 構文チェックと、キャッシュ／Push 受け口の要所が残っていることを検証する。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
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
assert.match(sw, /const CACHE_NAME = "busdoko-v100";/, "キャッシュ名は busdoko-v100");
assert.ok(sw.includes('addEventListener("fetch"'), "fetch ハンドラがある");
assert.ok(sw.includes('url.pathname.startsWith("/api/")'), "/api/ をキャッシュしない分岐が残っている");
assert.ok(sw.includes('"/stops-lite.json"'), "install 時に stops-lite.json を先読みキャッシュする");
assert.ok(sw.includes('"/style.css"'), "install 時に style.css を画面側キャッシュへ先読みする");
for (const path of ["/js/core.js", "/js/simple.js", "/js/home.js", "/js/push.js", "/js/stops.js", "/js/departures.js", "/js/detail.js", "/js/map.js", "/js/places.js", "/js/route.js", "/js/poi.js", "/js/realtime.js", "/js/data.js", "/js/startup.js"]) {
  assert.ok(sw.includes(`"${path}"`), `install 時に ${path} を画面側キャッシュへ先読みする`);
}

// クエリ付きのアクセスで既存のトップページを更新し、オフラインで通常の URL に返す。
{
  const origin = "https://busdoko.example";
  const entries = new Map([[`${origin}/`, "old"]]);
  const handlers = new Map();
  let online = true;
  let cacheName;
  const cache = {
    match: async key => entries.has(key) ? new Response(entries.get(key)) : undefined,
    put: async (key, value) => entries.set(key, await value.text()),
  };
  new Function("self", "caches", "fetch", sw)({
    location: { origin },
    addEventListener: (name, handle) => handlers.set(name, handle),
  }, { open: async name => { cacheName = name; return cache; } }, async () => {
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
  assert.equal(cacheName, "busdoko-v100");
  assert.equal(await visit("/style.css"), "new");
  assert.equal(cacheName, "busdoko-v100", "style.css は画面側キャッシュに入る");
  for (const path of ["/times-chunks/times-0.json", "/trips-chunks/trips-31.json"]) {
    assert.equal(await visit(path), "new");
    assert.equal(cacheName, "busdoko-data");
  }
  online = false;
  assert.equal(await visit("/"), "new");
  assert.equal(await visit("/times-chunks/times-0.json"), "new");
}

// --- Push の受け口 ---
assert.ok(sw.includes('addEventListener("push"'), "push ハンドラがある");
assert.ok(sw.includes("showNotification"), "push で通知を表示する");
assert.ok(sw.includes('addEventListener("notificationclick"'), "notificationclick ハンドラがある");
assert.ok(sw.includes("openWindow"), "通知タップでアプリを開く分岐がある");

console.log("test-sw: OK（sw.js の構文、キャッシュ分岐、push / notificationclick ハンドラを確認）");
