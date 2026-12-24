import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
const html = pageHtml + "\n" + scriptParts.join("\n");
assert.ok(!html.includes("scheduleRestLoad("));
assert.match(html, /fulldayMode = !fulldayMode;\s+renderDepartures\(\)/);
assert.match(html, /function renderSimpleDepartures[^{]*\{[^]*?ensureStopDeparturesFirst\([^]*?target, limit: 3,/);
// ホームのカードとリアルタイム情報のキー収集は先行分だけを使う。
const homeJs = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
for (const fname of ["appendStopCard", "appendLineCard", "paintNearbyHomeCard"]) {
  const part = homeJs.slice(homeJs.indexOf(`function ${fname}`), homeJs.indexOf("\nfunction ", homeJs.indexOf(`function ${fname}`) + 10));
  const pendingLine = part.split("\n").find(l => l.includes("const pending"));
  assert.ok(pendingLine?.includes("ensureStopDeparturesFirst("), `${fname} は先行分で描く`);
  assert.ok(!part.includes("scheduleRestLoad("), `${fname} は後追いを予約しない`);
  assert.ok(!part.includes("ensureStopDepartures("), `${fname} は全便分を読み込まない`);
}
const realtimeJs = await readFile(new URL("../public/js/realtime.js", import.meta.url), "utf8");
const collectPart = realtimeJs.slice(realtimeJs.indexOf("const collect"), realtimeJs.indexOf("if (!selection"));
assert.ok(collectPart.includes("ensureStopDeparturesFirst("), "キー収集は先行分だけを見る");
assert.ok(!collectPart.replace(/ensureStopDeparturesFirst\(/g, "").includes("ensureStopDepartures("),
  "キー収集は全便分を即読みしない");

// 実際の全便切替・窓選択を、同じ便を再取得しないキャッシュで動かす。
const dataJs = await readFile(new URL("../public/js/data.js", import.meta.url), "utf8");
const departures = await readFile(new URL("../public/js/departures.js", import.meta.url), "utf8");
const rows = Array.from({ length: 50 }, (_, i) => [10 + i, 0, 0, i]);
const data = { times: { s: { today: rows, yesterday: [[1445, 0, 0, 60], [1451, 0, 0, 61]] } },
  groups: { today: { rem: [], add: ["20261224"] }, yesterday: { rem: [], add: ["20261223"] } } };
const loaded = new Set();
let now = Date.parse("2026-12-24T00:10:00+09:00");
let pending = null;
let current = true;
const load = new Function("data", "clock", "isCurrent", "ensureTimesForStops", "ensureTripsFor", `
  const jst = 32400, daySeconds = 86400, routeInfoReady = true;
  const stopsByName = new Map(), stopsById = new Map(), targetIds = ["s"];
  const target = {}, selection = target, generation = 1, departureRenderGuard = { isCurrent };
  const expressOnly = false, headFilter = null, platformFilter = null;
  const fullLoaded = true, fullLoadFailed = false;
  const Date = class extends globalThis.Date { static now() { return clock(); } };
  ${departures.slice(departures.indexOf("function serviceDay("), departures.indexOf("// ダイヤ種別"))}
  ${dataJs.slice(dataJs.indexOf("function tripIndicesAtStops"), dataJs.indexOf("async function assembleTimetable"))}
  return (fulldayMode = false) => {
    ${departures.slice(departures.indexOf("function loadDepartures()"), departures.indexOf("function appendStopActions"))}
    return loadDepartures();
  };
`)(data, () => now, () => current, () => pending, indices => {
  for (const index of indices) loaded.add(index);
});
load();
assert.ok(loaded.has(60) && loaded.has(61), "前日運行の遅延候補・深夜便も含む");
assert.equal(loaded.size, 17);
now += 5000;
load();
assert.ok(!loaded.has(49), "時間が経っても残り全便は読まない");
now += 14 * 60000;
load();
assert.ok(loaded.has(28) && !loaded.has(49), "再描画で次の窓だけ読む");
load(true);
assert.equal(loaded.size, 52, "全便に切り替えると残りを読む");

loaded.clear();
pending = Promise.resolve(true);
const stale = load();
current = false;
await stale;
assert.equal(loaded.size, 0, "時刻取得中に別の画面に移ったら停車順を取得しない");
