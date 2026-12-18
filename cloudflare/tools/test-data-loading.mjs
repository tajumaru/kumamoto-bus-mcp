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
  ${data.slice(data.indexOf("function ensureRouteInfo"), data.indexOf("function ensureFares"))}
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
console.log("test-data-loading: OK");
