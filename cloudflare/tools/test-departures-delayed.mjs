import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const read = path => readFile(new URL(path, import.meta.url), "utf8");
const [departures, rt, core] = await Promise.all([
  read("../public/js/departures.js"),
  read("../public/js/realtime.js"),
  read("../public/js/core.js"),
]);

// 実機で報告された便を、時刻表の更新に左右されない最小データで再現する。
const id = "sankobus:128501_6598_20261204";
const stopId = "sankobus:104119_1";
const timetable = {
  stops: [{ id: stopId, name: "保田窪一丁目" }],
  trips: [[[0, 472]], [[0, 472]]],
  times: { [stopId]: { 0: [[472, 0, 0, 0]], 1: [[472, 0, 0, 1]] } },
  groups: ["20261210", "20261211"].map(day => ({
    start: day, end: day, mask: "1111100", add: [], rem: [],
  })),
};
const tripMap = [[[id]], [["sankobus:tomorrow"]]];
const scheduled = Date.parse("2026-12-10T07:52:00+09:00") / 1000;
const departure = scheduled + 9 * 60;
let now = scheduled - 30;
let feed = {};
let requested;
const stopsById = new Map(timetable.stops.map(stop => [stop.id, stop]));
const context = vm.createContext({
  Date: class extends Date { static now() { return now * 1000; } },
  data: timetable, tripMap, jst: 9 * 3600, daySeconds: 86400,
  selection: { stopId, ids: [stopId] }, stopsById, expressOnly: false, simpleMode: false,
  activeBus: null, itineraryLiveTripIndex: null, fullLoaded: true, fullLoadFailed: false,
  usualNames: () => [], lineFavorites: () => [], ensureStopDeparturesFirst: () => false,
  makeGenerationGuard: () => ({}), document: { hidden: false }, renderRealtime() {}, timeoutSignal() {},
  async fetch(path) {
    const url = new URL(path, "https://example.test");
    requested = (url.searchParams.get("trips") ?? "").split(",");
    const trips = Object.fromEntries(Object.entries(feed).filter(([key]) => requested.includes(key)));
    return { ok: true, headers: new Headers(), json: async () => ({ trips, generatedAt: now, feedAt: now }) };
  },
});
const coreRt = core.slice(core.indexOf("let realtime = "), core.indexOf("function ageText("));
vm.runInContext([coreRt, departures, rt.slice(0, rt.indexOf("function renderRealtime("))].join("\n"), context);
const run = code => vm.runInContext(code, context);
const listed = () => run(`matchingBuses(selection, Date.now() / 1000).matches
  .filter(bus => bus.predicted >= Date.now() / 1000).find(bus => bus.day.key === "20261210")`);

await run("refreshRealtime()");
assert.ok(requested.includes(id));
assert.equal(listed().scheduled, scheduled);
assert.equal(listed().live, false);

now = scheduled + 30;
assert.equal(run("computeRtQuietHours([selection], Date.now() / 1000)"), false,
  "終バスの予測が未着なら期限内は更新を続ける");
await run("refreshRealtime()");
assert.equal(listed(), undefined, "予測を受け取るまでは当日の便を表示しない");

now = scheduled + 8 * 60;
const prediction = { date: "20261210", delayAt: now, stops: { "104119_1": { dep: departure } } };
feed = { [id]: prediction };
await run("refreshRealtime()");
assert.ok(requested.includes(id), "定刻後に届く予測も取得できる");
const delayed = listed();
assert.equal(delayed.scheduled, scheduled);
assert.equal(delayed.predicted, departure);
assert.equal(delayed.live, true);
assert.equal(run(`delayText(${delayed.delay})`), "9分遅れ");

now = departure + 1;
await run("refreshRealtime()");
assert.equal(listed(), undefined, "予測発車時刻を過ぎた便は一覧から消える");
assert.equal(run("computeRtQuietHours([selection], Date.now() / 1000)"), true,
  "終バスの発車時刻を過ぎたら更新を停止できる");

feed = {};
now = scheduled + 15 * 60;
await run("refreshRealtime()");
assert.equal(run("computeRtQuietHours([selection], Date.now() / 1000)"), true,
  "予測が無い終バスでも再照会の期限後は更新を停止できる");
assert.equal(listed(), undefined);
assert.ok(!requested.includes(id), "期限を過ぎた便は再照会しない");

// 定刻の予測が届いた場合は、発車直後から更新を停止できる。
now = scheduled - 30;
feed = { [id]: { ...prediction, delayAt: now, stops: { "104119_1": { dep: scheduled } } } };
await run("refreshRealtime()");
assert.equal(listed().predicted, scheduled);
assert.equal(run(`delayText(${listed().delay})`), "定刻通り");
now = scheduled + 1;
assert.equal(listed(), undefined);
assert.equal(run("computeRtQuietHours([selection], Date.now() / 1000)"), true);

console.log("test-departures-delayed: ok");
