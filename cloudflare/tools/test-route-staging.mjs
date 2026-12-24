import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = name => readFile(new URL(`../public/js/${name}.js`, import.meta.url), "utf8");
const dataSource = await read("data");
const route = await read("route");
function routeFunction(name) {
  const start = route.indexOf(`async function ${name}(`);
  assert.ok(start >= 0);
  return route.slice(start, route.indexOf("\n}\n", start) + 3);
}

// 1便1バケット。前日の24時台、当日の下限、翌日の上限と運休日を区別する。
const hour = 3600;
const requests = [];
const rows = {
  previous: [[1439, 0, 0, 7], [1440, 0, 0, 0]],
  today: [[0, 0, 0, 1], [1, 0, 0, 2], [301, 0, 0, 3]],
  tomorrow: [[120, 0, 0, 4], [1500, 0, 0, 5]],
  off: [[2000, 0, 0, 6]],
  later: [[60, 0, 0, 8]],
};
const { load, routeTripsHorizon } = new Function("getJson", `
  const jst = 0, daySeconds = 86400, serviceDay = start => ({ start });
  const runsOn = (group, day) => group === day.start;
  const data = { version: "v", stops: [{ id: "a" }], times: {}, trips: {},
    groups: { previous: -86400, today: 0, tomorrow: 86400, off: null, later: 172800 },
    tripCount: 9, tripChunkCount: 9, chunkCount: 1 };
  const stopIndexById = new Map([["a", 0]]);
  const timetableChunks = { times: new Map(), trips: new Map() };
  const routeInfoReady = true, fullLoadFailed = false, fullTimetableRequest = null;
  ${dataSource.slice(dataSource.indexOf("function timetableBucket("), dataSource.indexOf("function soonTripIndices"))}
  return { load: ensureRouteTripsWindow, routeTripsHorizon };
`)(async path => {
  if (path.includes("times-chunks")) {
    requests.push("times");
    return { version: "v", times: { a: rows } };
  }
  const index = Number(path.match(/trips-(\d+)/)[1]);
  requests.push(index);
  return { version: "v", trips: { [index]: [[0, 1]] } };
});
await load(["a"], 2 * hour, 5 * hour, { start: 60, exclusive: true });
assert.deepEqual(requests, ["times", 2]);
await load(["a"], 2 * hour, 5 * hour);
assert.deepEqual(requests, ["times", 2, 0, 1]);
await load(["a"], 2 * hour, 26 * hour);
assert.deepEqual(requests, ["times", 2, 0, 1, 3, 4]);
// 翌日25:00が最終発車。運休日と翌々日の便は対象外。
assert.equal(routeTripsHorizon(["a"], 2 * hour), 49 * hour);

// 分割取得に失敗した場合は全体取得の成否をそのまま返す。
for (const ok of [true, false]) {
  const fallback = new Function("getJson", "loadFullTimetable", `
    const data = { version: "v", trips: { 0: [[0, 1]] }, tripCount: 1, chunkCount: 1 };
    const timetableChunks = { trips: new Map() };
    const fullLoadFailed = false, fullTimetableRequest = null;
    ${dataSource.slice(dataSource.indexOf("function timetableBucket("), dataSource.indexOf("async function ensureTramTimes"))}
    return ensureTimetableBuckets("trips", [0], 1);
  `);
  assert.equal(await fallback(async () => { throw new Error("offline"); }, async () => ok), ok);
}

const eight = arrival => () => Array.from({ length: 8 }, (_, i) => ({ arr: arrival + i - 7 }));
async function search(directOptions, staged = true, horizon = routeTripsHorizon) {
  const events = [];
  const collect = new Function("events", "directOptions", "load", "routeTripsHorizon", `
    const stopsByName = new Map([["a", ["a"]]]), directCard = () => null, destWalkMinutes = () => 0;
    const ensureStopDepartures = ids => { events.push(Infinity); return load(ids, 0, Infinity); };
    const ensureRouteTripsWindow = (ids, now, end) => {
      events.push((end - now) / 3600);
      return load(ids, now, end);
    };
    const transferOptions = async () => { events.push("transfer"); return []; };
    ${routeFunction("collectRouteCards")}
    return collectRouteCards;
  `)(events, directOptions, load, horizon);
  const cards = await collect("a", new Set(), 2 * hour, null, { stageTrips: staged }, {}, () => true);
  return { events, cards };
}
assert.deepEqual((await search(eight(5 * hour))).events, [3, "transfer"]);
assert.deepEqual((await search(eight(5 * hour + 1))).events, [3, 6, "transfer"]);
// 最終発車の便は H の段階で初めて候補に入る。
const twoDirects = () => [4, 5].filter(index => requests.includes(index))
  .map(index => ({ index, dep: (index === 4 ? 26 : 49) * hour, arr: (index === 4 ? 27 : 50) * hour }));
const sparse = await search(twoDirects);
assert.deepEqual(sparse.cards.map(card => card.candidate.index), [4, 5]);
assert.deepEqual(sparse.events, [3, 6, 12, 24, 47, "transfer"]);
assert.deepEqual(requests, ["times", 2, 0, 1, 3, 4, 5]);
assert.deepEqual((await search(() => [], true, () => 4 * hour)).events, [3, "transfer"]);
// 上限を限定できない場合だけ全便取得に戻る。
assert.deepEqual((await search(twoDirects, true, () => Infinity)).events, [3, 6, 12, 24, Infinity, "transfer"]);
assert.deepEqual(requests, ["times", 2, 0, 1, 3, 4, 5, 7, 6, 8]);
assert.deepEqual(sparse.cards, (await search(twoDirects, false)).cards);

// 読み込み済みの区間外の便（境界ちょうど）では打ち切らない。
const slices = [];
const first = new Function("slices", `
  const jst = 0, daySeconds = 86400, stopsByName = new Map();
  const ensureRouteTripsWindow = (_, from, end, { start, exclusive }) => {
    slices.push([start - from, end - from, exclusive]);
  };
  const firstDirectDeparture = (_, ids, from) => ({ dep: from + 10800 });
  const transferOptions = async () => [];
  ${routeFunction("firstBusTomorrow")}
  return firstBusTomorrow;
`)(slices);
await first("a", new Set(), () => true, 0);
assert.deepEqual(slices, [[0, 10800, true], [10800, 21600, true]]);
