// 画面の分割読み込みをブラウザなしで検証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 段階3: 本体スクリプトは public/js/ へ分割した。検査対象は index.html と、
// <script src> の読み込み順に連結した JS 全文とする（検査の総量は分割前と同じ）。
const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const source = html.slice(html.indexOf("function timetableBucket"), html.indexOf("// trip-map.json（便と RT の照合表）"));
const makeLoader = new Function("getJson", "fetchRecoveryTimetable", `
  const data = { version: "v", stops: [{ id: "a" }, { id: "b" }],
    tripCount: 65, chunkCount: 32, arrivals: {}, times: {}, trips: [] };
  const stopIndexById = new Map(data.stops.map((stop, index) => [stop.id, index]));
  let timetableChunks = { arrivals: new Map(), times: new Map(), trips: new Map() };
  let fullLoadFailed = false;
  let routeInfoReady = true;
  let geoReady = true;
  let stopRoutes = [];
  let fullTimetableRequest = null;
  const buildTripIndexes = () => {};
  // キャッシュ掃除（容量改善）は test-capacity.mjs の担当。ここでは無力化する。
  const purgeVersionedDataCache = () => {};
  const dropFullTimetableCache = () => {};
  ${source}
  return { data, timetableBucket, ensureArrivalsForStops, ensureTimesForStops, ensureTripsFor };
`);
const requests = [];
let finish;
let recoveries = 0;
const full = { version: "v", stops: [{ id: "a" }, { id: "b" }], times: {}, trips: [[[0, 600]]] };
const loader = makeLoader(url => {
  requests.push(url);
  if (url.endsWith("times-0.json")) return new Promise(resolve => { finish = resolve; });
  if (url.endsWith("data.json")) return Promise.resolve(full);
  if (url.endsWith("trips-31.json")) return Promise.resolve({ version: "old", trips: { 64: [[0, 500]] } });
  return Promise.reject(new Error("offline"));
}, async () => { recoveries++; return null; });

assert.deepEqual([0, 1, 2, 3, 64, 65, -1].map(i => loader.timetableBucket(i, 65, 32)),
  [0, 0, 0, 1, 31, undefined, undefined]);
assert.equal(loader.ensureTimesForStops(["unknown"]), null);
const first = loader.ensureTimesForStops(["a", "a"]);
const second = loader.ensureTimesForStops(["a"]);
assert.deepEqual(requests, ["./times-chunks/times-0.json"]);
finish({ version: "v", times: { a: { 0: [[500, 1, 2, 64]] } } });
assert.deepEqual(await Promise.all([first, second]), [true, true]);
assert.deepEqual(loader.data.times.a, { 0: [[500, 1, 2, 64]] });
assert.equal(loader.ensureTimesForStops(["a"]), null);
assert.deepEqual(await Promise.all([loader.ensureTripsFor([64]), loader.ensureTimesForStops(["b"])]),
  [true, true]);
assert.deepEqual(requests.slice(1), [
  "./trips-chunks/trips-31.json", "./times-chunks/times-16.json", "./data.json",
]);
assert.equal(recoveries, 0);
assert.equal(loader.data.trips, full.trips, "分割取得の失敗時は本体を共有する");
assert.equal(loader.data.trips[64], undefined, "版が違うデータは混ぜない");
assert.equal(loader.ensureTripsFor([0]), null);

// --- 欠けた分割ファイルは「読み込み済み」にせず本体へ切り替える ---
// 版・形は正しくても、必要な便が入っていない trips 分割ファイルや
// 中身が空の times 分割ファイルは、そのまま使うと発車一覧が止まる。
const full2 = { version: "v", stops: [{ id: "a" }, { id: "b" }], times: {}, trips: [[[0, 600]]] };
const loader2 = makeLoader(url => {
  if (url.endsWith("trips-31.json")) return Promise.resolve({ version: "v", trips: { 63: [[0, 500]] } });
  if (url.endsWith("data.json")) return Promise.resolve(full2);
  return Promise.reject(new Error("offline"));
}, async () => null);
assert.equal(await loader2.ensureTripsFor([64]), true);
assert.equal(loader2.data.trips, full2.trips, "便が欠けた trips 分割ファイルは本体に切り替える");
const loader3 = makeLoader(url => {
  if (url.endsWith("times-0.json")) return Promise.resolve({ version: "v", times: {} });
  if (url.endsWith("data.json")) return Promise.resolve(full2);
  return Promise.reject(new Error("offline"));
}, async () => null);
assert.equal(await loader3.ensureTimesForStops(["a"]), true);
assert.equal(loader3.data.trips, full2.trips, "中身が空の times 分割ファイルは本体に切り替える");

// --- 後から必要になった便だけが欠けても本体へ切り替える（中5） ---
// 同じ分割ファイル（便63・64は同じ塊）で、先に便63だけを確認して
// 読み込み済みになった後、便64を求めた時に欠けへ気づけること。
// 最初の確認はその時に必要だった便しか見ていないため、素通りすると
// 便64が停車順なしとして一覧から落ちてしまう。
const full4 = { version: "v", stops: [{ id: "a" }, { id: "b" }], times: {}, trips: [[[0, 600]]] };
const loader4 = makeLoader(url => {
  if (url.endsWith("trips-31.json")) return Promise.resolve({ version: "v", trips: { 63: [[0, 500]] } });
  if (url.endsWith("data.json")) return Promise.resolve(full4);
  return Promise.reject(new Error("offline"));
}, async () => null);
assert.equal(await loader4.ensureTripsFor([63]), true);
assert.deepEqual(loader4.data.trips[63], [[0, 500]], "先に必要だった便は分割ファイルから読める");
assert.equal(await loader4.ensureTripsFor([64]), true);
assert.equal(loader4.data.trips, full4.trips,
  "後から必要になった便が欠けていれば本体へ切り替える");

// --- 必要なバス停の項目だけが欠けた times 分割ファイル（第5弾・中2） ---
// 中身が空でなくても（別のバス停の項目はある）、求めたバス停の項目が
// 無ければ欠けとして本体へ切り替える。項目が無いまま「読み込み済み」
// になると、発車があるバス停でも一覧が空になっていた。
const full5 = { version: "v", stops: [{ id: "a" }, { id: "b" }],
  times: { b: { 0: [[700, 1, 2, 64]] } }, trips: [[[0, 600]]] };
const loader5 = makeLoader(url => {
  if (url.endsWith("times-16.json")) return Promise.resolve({ version: "v", times: { a: { 0: [[500, 1, 2, 64]] } } });
  if (url.endsWith("data.json")) return Promise.resolve(full5);
  return Promise.reject(new Error("offline"));
}, async () => null);
assert.equal(await loader5.ensureTimesForStops(["b"]), true);
assert.equal(loader5.data.times, full5.times,
  "求めたバス停の項目が欠けた times 分割ファイルは本体に切り替える");
// 発車のないバス停は空の項目として収録されるので、項目があれば
// （中身が空でも）欠けではない。
const loader6 = makeLoader(url => {
  if (url.endsWith("times-16.json")) return Promise.resolve({ version: "v", times: { b: {} } });
  if (url.endsWith("data.json")) return Promise.reject(new Error("本体は取りに行かない"));
  return Promise.reject(new Error("offline"));
}, async () => null);
assert.equal(await loader6.ensureTimesForStops(["b"]), true);
assert.deepEqual(loader6.data.times.b, {}, "空の項目があるバス停は読み込み済みとして扱う");
assert.equal(loader6.ensureTimesForStops(["b"]), null);
console.log("test-chunks: OK");

for (const chunk of [{ version: "old", arrivals: { a: [] } }, { version: "v", arrivals: {} }]) {
  const urls = [];
  const arrivalLoader = makeLoader(async url => {
    urls.push(url);
    return url.endsWith("data.json") ? full : chunk;
  });
  assert.equal(await arrivalLoader.ensureArrivalsForStops(["a"]), true);
  assert.deepEqual(urls, ["./arrivals-chunks/arrivals-0.json", "./data.json"]);
  assert.equal(arrivalLoader.data.trips, full.trips);
}
