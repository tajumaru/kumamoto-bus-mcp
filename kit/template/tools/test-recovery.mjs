// 時刻表の復旧口（/api/timetable-recovery）のテスト。
// 端末の保存データ（SW キャッシュ）を一切通らずに本体を取り直せる
// ことが目的なので、応答がそのまま返り、no-store が付くことを確かめる。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../src/worker.js";

const body = JSON.stringify({ version: "test", stops: [], trips: [], times: {} });
const env = {
  ASSETS: {
    async fetch(request) {
      assert.equal(new URL(request.url).pathname, "/data.json");
      return new Response(body, { status: 200, headers: { "Content-Type": "application/json" } });
    },
  },
};

const res = await worker.fetch(new Request("https://example.test/api/timetable-recovery"), env);
assert.equal(res.status, 200);
assert.equal(res.headers.get("Cache-Control"), "no-store");
assert.equal(await res.text(), body);

const post = await worker.fetch(new Request("https://example.test/api/timetable-recovery", { method: "POST" }), env);
assert.equal(post.status, 405);

const brokenEnv = { ASSETS: { async fetch() { return new Response(null, { status: 404 }); } } };
const failed = await worker.fetch(new Request("https://example.test/api/timetable-recovery"), brokenEnv);
assert.equal(failed.status, 502);

// 画面側に復旧経路が組み込まれていること。
// 段階3: 本体スクリプトは public/js/ へ分割した。検査対象は index.html と、
// <script src> の読み込み順に連結した JS 全文とする（検査の総量は分割前と同じ）。
const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
assert.ok(html.includes("api/timetable-recovery"), "画面が復旧口を呼ぶ");
assert.ok(html.includes("fetchRecoveryTimetable"), "復旧の取り直し関数がある");

console.log("test-recovery OK");
