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
  let fullTimetableRequest = null;
  const buildTripIndexes = () => {};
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
console.log("test-chunks: OK");
