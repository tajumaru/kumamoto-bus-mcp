// 時刻表の復旧口（/api/timetable-recovery）のテスト。
// 端末の保存データ（SW キャッシュ）を一切通らずに分割ファイルを取り直せる
// ことが目的なので、応答がそのまま返り、no-store が付くことを確かめる。
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import worker from "../src/worker.js";

const body = JSON.stringify({ version: "test", stops: [], trips: [], times: {} });
const env = {
  ASSETS: {
    async fetch(request) {
      assert.equal(new URL(request.url).pathname, "/times-chunks/times-3.json");
      return new Response(body, { status: 200, headers: { "Content-Type": "application/json" } });
    },
  },
};

const res = await worker.fetch(new Request("https://example.test/api/timetable-recovery?file=times-chunks%2Ftimes-3.json"), env);
assert.equal(res.status, 200);
assert.equal(res.headers.get("Cache-Control"), "no-store");
assert.equal(await res.text(), body);

const post = await worker.fetch(new Request("https://example.test/api/timetable-recovery", { method: "POST" }), env);
assert.equal(post.status, 405);

const brokenEnv = { ASSETS: { async fetch() { return new Response(null, { status: 404 }); } } };
const failed = await worker.fetch(new Request("https://example.test/api/timetable-recovery?file=times-chunks%2Ftimes-3.json"), brokenEnv);
assert.equal(failed.status, 502);

for (const file of ["", "data.json", "../stops-lite.json", "times-chunks/trips-2.json", "js/core.js"]) {
  const url = new URL("https://example.test/api/timetable-recovery");
  url.searchParams.set("file", file);
  assert.equal((await worker.fetch(new Request(url), env)).status, 400);
}

// ビルド用ファイルを配信対象・取得先に戻さない。
const js = new URL("../public/js/", import.meta.url);
const paths = (await readdir(js, { recursive: true })).filter(path => path.endsWith(".js"));
for (const path of [...paths, "../../src/worker.js", "../sw.js"]) {
  assert.doesNotMatch(await readFile(new URL(path, js), "utf8"), /["'`/]data\.json[?"'`#]/, path);
}
assert.match(await readFile(new URL("../.assetsignore", js), "utf8"), /^data\.json$/m);

console.log("test-recovery OK");
