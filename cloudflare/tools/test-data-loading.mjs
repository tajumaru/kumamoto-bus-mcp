import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const readScript = name => readFile(new URL(`../public/js/${name}.js`, import.meta.url), "utf8");
const core = await readScript("core");
const data = await readScript("data");

// 通信と待ち時間を差し替え、路線情報の本体からの復旧も失敗させる。
const makeLoader = new Function("getJson", "setTimeout", `
  const data = { version: "v" };
  let tripMapPromise, routeMapPromise, routeInfoPromise, tripMap, routeMap, stopRoutes;
  let routeInfoReady = false;
  const loadFullTimetable = async () => false;
  ${data.slice(data.indexOf("function adoptTripMap"), data.indexOf("function onRouteInfoReady"))}
  const onRouteInfoReady = () => {};
  ${data.slice(data.indexOf("function ensureRouteInfo"), data.indexOf("function ensureFareIndex"))}
  return { ensureTripMap, ensureRouteMap, ensureRouteInfo };
`);

for (const [name, path, fields] of [
  ["ensureTripMap", "./trip-map.json", { entries: ["trip"] }],
  ["ensureRouteMap", "./route-map.json", { entries: ["route"] }],
  ["ensureRouteInfo", "./stops-routes.json", { routes: [], heads: [], groups: [], stopRoutes: [] }],
]) {
  const result = { version: "v", ...fields };
  const requests = [];
  const waits = [];
  const ensure = makeLoader(async url => {
    requests.push(url);
    if (requests.length <= 2) throw new Error("offline");
    return result;
  }, (callback, ms) => {
    waits.push(ms);
    callback();
  })[name];

  const first = ensure();
  assert.equal(ensure(), first, name);
  assert.equal(await first, null, name);
  assert.deepEqual(requests, [path, path]);
  assert.deepEqual(waits, [3000]);
  const retry = ensure();
  assert.equal(await retry, result, name);
  assert.equal(ensure(), name === "ensureRouteInfo" ? null : retry);
  assert.deepEqual(requests, [path, path, path]);
}

// home.js を読み込まず、同名・別のりば・別事業者の索引を確認する。
const build = new Function("stops", `
  const data = { stops };
  let stopIndexById, stopsById, stopsByName, stopsByLabel, stopSearch;
  ${core.slice(core.indexOf("const dakutenFold"), core.indexOf("const clock ="))}
  ${data.slice(data.indexOf("function buildStopIndexes"), data.indexOf("function buildTripIndexes"))}
  buildStopIndexes();
  return { groupKey, stopIndexById, stopsById, stopsByName, stopsByLabel, stopSearch };
`);
const stops = [
  { id: "a", name: "駅", agency: "A", yomi: "エキ" },
  { id: "b", name: "駅", agency: "A", pf: "" },
  { id: "c", name: "駅", agency: "A", pf: "1" },
  { id: "d", name: "駅", agency: "B", pf: "1" },
];
const indexes = build(stops);
assert.deepEqual(stops.map(indexes.groupKey), ["駅\n\nA", "駅\n\nA", "駅\n1\nA", "駅\n1\nB"]);
assert.deepEqual([...indexes.stopsByLabel], [
  ["駅\n\nA", ["a", "b"]], ["駅\n1\nA", ["c"]], ["駅\n1\nB", ["d"]],
]);
assert.deepEqual([...indexes.stopsByName], [["駅", ["a", "b", "c", "d"]]]);
stops.forEach((stop, i) => {
  assert.equal(indexes.stopIndexById.get(stop.id), i);
  assert.equal(indexes.stopsById.get(stop.id), stop);
});
assert.equal(indexes.stopSearch[0].search, "駅\nえき");

// 実際の案内・詳細の引き方を使い、索引と乗車ゾーンごとの通信を確認する。
const detail = await readScript("detail");
const route = await readScript("route");
const makeFares = new Function("getJson", "updateItineraryFare", `
  let fares = {}, faresPromise, faresState;
  const data = { version: "v", trips: [[[0], [1]], [[1], [0]]] };
  const activeBus = null, renderDepartures = () => {}, updateDetails = () => {};
  const renderItinDetailFare = () => {};
  ${data.slice(data.indexOf("function ensureFareIndex"), data.indexOf("function buildStopIndexes"))}
  ${detail.slice(detail.indexOf("function fareTo("), detail.indexOf("\n}", detail.indexOf("function fareTo(")) + 2)}
  ${route.slice(route.indexOf("function itineraryLegFare("), route.indexOf("\n}", route.indexOf("function itineraryLegFare(")) + 2)}
  return { ensureFareIndex, ensureFareBucketForStop, fareTo,
    leg: route => itineraryLegFare({ index: 0, position: 0, route }, "", 1) };
`);
for (const mismatch of ["index", "bucket", null]) {
  const paths = [];
  let paints = 0;
  const env = makeFares(async path => {
    paths.push(path);
    if (path === "./fares-index.json") return {
      dataVersion: mismatch === "index" ? "old" : "v", flat: { 1: 200 }, zones: [32, 1, -1], bucketCount: 32,
    };
    return {
      dataVersion: mismatch === "bucket" ? "old" : "v",
      base: { 32: { 1: 300 } }, over: { 3: { 32: { 1: 350 } }, 4: { 32: { 1: 0 } } },
    };
  }, () => paints++);
  await env.ensureFareIndex();
  assert.equal(env.leg(1), mismatch === "index" ? undefined : 200);
  assert.equal(env.fareTo(2, 2, 1), undefined);
  assert.equal(paths.length, 1);
  assert.equal(env.leg(2), undefined);
  if (mismatch === "index") {
    assert.equal(paths.length, 1);
    continue;
  }
  assert.equal(env.fareTo(2, 1, 0), undefined);
  await Promise.all([0, 1].map(env.ensureFareBucketForStop));
  assert.deepEqual(paths, ["./fares-index.json", "./fares-buckets/fares-0.json", "./fares-buckets/fares-1.json"]);
  assert.equal(paints, mismatch ? 0 : 2);
  assert.equal(env.leg(2), mismatch ? undefined : 300);
  assert.equal(env.leg(3), mismatch ? undefined : 350);
  assert.equal(env.leg(4), undefined);
  if (!mismatch) assert.equal(paths.length, 3);
}
console.log("test-data-loading: OK");
