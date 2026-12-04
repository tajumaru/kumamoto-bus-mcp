// 画面の分割読み込みをブラウザなしで検証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const source = html.slice(html.indexOf("function timetableBucket"), html.indexOf("// trip-map.json（便と RT の照合表）"));
const makeLoader = new Function("getJson", "fetchRecoveryTimetable", `
  const data = { version: "v", stops: [{ id: "a" }, { id: "b" }],
    tripCount: 65, chunkCount: 32, times: {}, trips: [] };
  const stopIndexById = new Map(data.stops.map((stop, index) => [stop.id, index]));
  let timetableChunks = { times: new Map(), trips: new Map() };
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
  return { data, timetableBucket, ensureTimesForStops, ensureTripsFor };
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
console.log("test-chunks: OK");
