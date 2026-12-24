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
const source = html.slice(html.indexOf("function validLiteData"), html.indexOf("// trip-map.json（便と RT の照合表）"));
const makeLoader = new Function("getJson", "purgeVersionedDataCache", `
  const data = { version: "v", stops: [{ id: "a" }, { id: "b" }],
    tripCount: 3, chunkCount: 2, arrivals: {}, times: {}, trips: [] };
  const stopIndexById = new Map(data.stops.map((stop, index) => [stop.id, index]));
  let fullLoadFailed = false, routeInfoReady = false, geoReady = false, stopRoutes = [];
  const buildTripIndexes = () => {};
  const setTimeout = resolve => resolve();
  ${source}
  timetableChunks = { arrivals: new Map(), times: new Map(), trips: new Map() };
  return { data, timetableBucket, ensureArrivalsForStops, ensureTimesForStops, ensureTripsFor,
    loadFullTimetable, failed: () => fullLoadFailed };
`);

const files = {
  "stops-lite.json": { stops: [{ id: "a" }, { id: "b" }], chunkCount: 2, tripCount: 3, tripChunkCount: 3 },
  "stops-routes.json": { routes: ["R"], heads: ["H"], groups: [{}], stopRoutes: [[], []] },
  "stops-geo.json": { geo: [[1, 2], [3, 4]] },
  "times-chunks/times-0.json": { times: { a: {} } },
  "times-chunks/times-1.json": { times: { b: { 0: [[500, 0, 0, 2]] } } },
  "trips-chunks/trips-0.json": { trips: { 0: [[0, 500]] } },
  "trips-chunks/trips-1.json": { trips: { 1: [[0, 501]] } },
  "trips-chunks/trips-2.json": { trips: { 2: [[1, 502]] } },
};
const requests = [];
const loader = makeLoader(async url => {
  requests.push(url);
  return { version: "v", ...files[url.slice(2)] };
});
assert.deepEqual([0, 1, 2, 3, 64, 65, -1].map(i => loader.timetableBucket(i, 65, 32)),
  [0, 0, 0, 1, 31, undefined, undefined]);
assert.equal(loader.ensureTimesForStops(["unknown"]), null);
assert.deepEqual(await Promise.all([loader.ensureTimesForStops(["a", "a"]), loader.ensureTimesForStops(["a"])]), [true, true]);
assert.deepEqual(requests.splice(0), ["./times-chunks/times-0.json"]);
assert.equal(loader.ensureTimesForStops(["a"]), null);
assert.deepEqual(await Promise.all([loader.loadFullTimetable(), loader.loadFullTimetable()]), [true, true]);
assert.deepEqual(requests, Object.keys(files).map(file => "./" + file));
assert.deepEqual(loader.data.trips, [[[0, 500]], [[0, 501]], [[1, 502]]]);
assert.deepEqual(loader.data.times.b, files["times-chunks/times-1.json"].times.b);
assert.equal(loader.data.stops[1].lon, 4);
assert.deepEqual(loader.data.routes, ["R"]);
assert.deepEqual(loader.data.heads, ["H"]);
assert.deepEqual(loader.data.groups, [{}]);
assert.equal(loader.ensureTripsFor([0]), null);

// 部分取得の欠落・版違いから全件取得へ。通常経路が3回失敗したら復旧口だけを使う。
for (const broken of ["times", "trips", "arrivals", "offline"]) {
  let attempts = 0;
  let purged = false;
  const recovered = [];
  const client = makeLoader(async (url, opts) => {
    if (url.startsWith("./api/timetable-recovery?")) {
      assert.ok(purged);
      assert.equal(opts.cache, "no-store");
      const file = new URL(url, "https://example.test").searchParams.get("file");
      recovered.push(file);
      return { version: broken === "offline" && file === "stops-geo.json" ? "old" : "v", ...files[file] };
    }
    const file = url.slice(2);
    if (file === "stops-lite.json") attempts++;
    if (file.includes("arrivals-")) return { version: "old", arrivals: { a: [] } };
    if (file.includes("times-0")) return { version: "v", times: { b: {} } };
    if (file.includes("trips-0")) return { version: "v", trips: { 0: [[0, 500]] } };
    return { version: "v", ...files[file] };
  }, async includeStops => { await Promise.resolve(); purged = includeStops; });
  if (broken === "trips") assert.equal(await client.ensureTripsFor([0]), true);
  const ok = await (broken === "trips" ? client.ensureTripsFor([1]) :
    broken === "arrivals" ? client.ensureArrivalsForStops(["a"]) : client.ensureTimesForStops(["a"]));
  assert.equal(attempts, 3);
  assert.equal(ok, broken !== "offline");
  assert.equal(client.failed(), !ok);
  if (ok) {
    assert.deepEqual(recovered, Object.keys(files));
    assert.deepEqual(client.data.trips, loader.data.trips);
  }
}
console.log("test-chunks: OK");
