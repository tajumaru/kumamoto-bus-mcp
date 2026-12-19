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
  stops: [
    { id: stopId, name: "保田窪一丁目" },
    { id: "sankobus:999999_9", name: "先の停留所" },
  ],
  trips: [[[0, 472], [1, 480]], [[0, 472]]],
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
const batches = [];
const stopsById = new Map(timetable.stops.map(stop => [stop.id, stop]));
const context = vm.createContext({
  Date: class extends Date { static now() { return now * 1000; } },
  data: timetable, tripMap, jst: 9 * 3600, daySeconds: 86400,
  selection: { stopId, ids: [stopId] }, stopsById, expressOnly: false, simpleMode: false,
  activeBus: null, itineraryLiveTripIndex: null, fullLoaded: true, fullLoadFailed: false,
  usualNames: () => [], lineFavorites: () => [], myRouteRealtimeBuses: () => [],
  ensureStopDeparturesFirst: () => false,
  makeGenerationGuard: () => ({}), document: { hidden: false }, renderRealtime() {}, timeoutSignal() {},
  async fetch(path) {
    const url = new URL(path, "https://example.test");
    requested = (url.searchParams.get("trips") ?? "").split(",");
    batches.push(requested);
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
assert.equal(run("computeRtQuietHours([selection], Date.now() / 1000)"), false,
  "予測が無くても猶予（60分）の間は更新を続ける");
assert.ok(requested.includes(id), "猶予の間は再照会を続ける");
now = scheduled + 61 * 60;
await run("refreshRealtime()");
assert.equal(run("computeRtQuietHours([selection], Date.now() / 1000)"), true,
  "予測が無い終バスでも猶予の後は更新を停止できる");
assert.equal(listed(), undefined);
assert.ok(!requested.includes(id), "猶予を過ぎた便は再照会しない");

// 定刻の予測が届いた場合は、発車直後から更新を停止できる。
now = scheduled - 30;
feed = { [id]: { ...prediction, delayAt: now, stops: { "104119_1": { dep: scheduled } } } };
await run("refreshRealtime()");
assert.equal(listed().predicted, scheduled);
assert.equal(run(`delayText(${listed().delay})`), "定刻通り");
now = scheduled + 1;
assert.equal(listed(), undefined);
assert.equal(run("computeRtQuietHours([selection], Date.now() / 1000)"), true);

// 2026-12-10夜の実例（保田窪本町18:37発・約20分遅れ）：従来の15分の
// 再照会窓を超えた所で予測が届き、最新版でも終バス扱いになった。
// 猶予（60分）の内側では、予測が無くても当日分として扱い続け、
// 予測が届いたら一覧に戻ること。
feed = {};
now = scheduled + 17 * 60;
await run("refreshRealtime()");
assert.ok(requested.includes(id), "定刻17分後でも証拠が無い便は取得対象に残る");
assert.equal(run("computeRtQuietHours([selection], Date.now() / 1000)"), false,
  "証拠が無い間は終バス後の停止に入らない");
const pendingMatches = run(`matchingBuses(selection, Date.now() / 1000).matches`);
assert.ok(pendingMatches.some(bus => bus.day.key === "20261210"), "当日の便は母数に残る");
assert.ok(!pendingMatches.some(bus => bus.day.key === "20261211"), "証拠が無い間は翌日分を混ぜない");

now = scheduled + 19 * 60;
feed = { [id]: { date: "20261210", delayAt: now, stops: { "104119_1": { dep: scheduled + 20 * 60 } } } };
await run("refreshRealtime()");
const tonight = listed();
assert.equal(tonight.predicted, scheduled + 20 * 60, "20分遅れの予測で一覧に戻る");
assert.equal(tonight.live, true);
assert.equal(run(`delayText(${tonight.delay})`), "20分遅れ");

// 2026-12-10夜の実例2（保田窪一丁目19:36発）：予測自体は届いていたが
// 更新が止まって鮮度切れ（180秒超）になり、アプリは「運行情報なし」
// と出した。実際は約24分遅れで通過済みで、車両位置は乗る停留所より
// 先だった。車両位置が先を示す場合は、予測が古くても通過の証拠と
// して扱い、未確認に残さない。
now = scheduled + 24 * 60;
feed = { [id]: {
  date: "20261210",
  delayAt: now - 400,
  feedAt: now,
  stops: { "104119_1": { dep: scheduled + 20 * 60, seq: 1 } },
  vehicle: { stopId: "999999_9", seq: 2 },
} };
await run("refreshRealtime()");
await run("refreshRealtime()");
assert.equal(listed(), undefined, "車両が先にいれば、予測が古くても通過済みとして一覧に出さない");
assert.ok(!requested.includes(id), "車両が先にいれば再照会の対象からも外れる");
assert.equal(run("computeRtQuietHours([selection], Date.now() / 1000)"), true,
  "車両が先にいれば終バス後の停止に入れる");

// 車両がまだ手前なら、予測が古くても未確認のまま残す。
run("realtime.trips = {}");
run("vehiclePassedMemory.clear()");
feed = { [id]: {
  date: "20261210",
  delayAt: now - 400,
  feedAt: now,
  stops: { "104119_1": { dep: scheduled + 20 * 60, seq: 1 } },
  vehicle: { stopId: "104119_1", seq: 1 },
} };
await run("refreshRealtime()");
assert.ok(requested.includes(id), "車両が手前なら未確認として再照会を続ける");
assert.equal(run("computeRtQuietHours([selection], Date.now() / 1000)"), false,
  "車両が手前なら終バス後の停止に入らない");

// 車両位置自体が古すぎる記録は証拠にしない。
run("realtime.trips = {}");
run("vehiclePassedMemory.clear()");
feed = { [id]: {
  date: "20261210",
  delayAt: now - 400,
  feedAt: now - 3600,
  stops: { "104119_1": { dep: scheduled + 20 * 60, seq: 1 } },
  vehicle: { stopId: "999999_9", seq: 2 },
} };
await run("refreshRealtime()");
assert.ok(requested.includes(id), "車両位置が古すぎれば証拠にせず再照会を続ける");

// 日付のない車両位置は、照会するサービス日を変えても証拠にならない。
const busFor = day => `{ index: 0, position: 0, stopId: ${JSON.stringify(stopId)}, day: { key: "${day}" } }`;
const passed = day => run(`vehiclePassedStop(${busFor(day)})`);
const memory = () => Array.from(run("vehiclePassedMemory"));
const vehicle = { feedAt: now, vehicle: { stopId: "999999_9", seq: 2 } };
const setVehicle = entry => run(`realtime.trips = ${JSON.stringify({ [id]: entry })}`);
setVehicle(vehicle);
assert.equal(passed("20261210"), false);
assert.equal(passed("20261211"), false);
assert.deepEqual(memory(), []);

setVehicle({ ...vehicle, date: "20261210" });
assert.equal(passed("20261210"), true);
assert.equal(passed("20261211"), false);
setVehicle({ ...vehicle, date: "20261211" });
assert.equal(passed("20261211"), true);
assert.deepEqual(memory(), [`0|20261210|${stopId}`, `0|20261211|${stopId}`]);

// 翌日の最初の判定で前日分を消し、当日分は配信から消えても保持する。
now += 86400;
run("realtime.trips = {}");
assert.equal(passed("20261211"), true);
assert.equal(passed("20261210"), false);
assert.deepEqual(memory(), [`0|20261211|${stopId}`]);
setVehicle({ ...vehicle, feedAt: now, date: "20261210" });
assert.equal(passed("20261210"), true);
assert.deepEqual(memory(), [`0|20261211|${stopId}`], "前日の深夜便の証拠は再保存しない");

// The oldest unconfirmed departure survives both the per-stop and API limits.
run("realtime.trips = {}; vehiclePassedMemory.clear()");
const rows = timetable.times[stopId][0];
for (let index = 2; index <= 305; index++) {
  rows.push([473, 0, 0, index]);
  timetable.trips[index] = [[0, 473]];
  tripMap[index] = [[`sankobus:crowd-${index}`]];
}
now = scheduled + 25 * 60;
feed = { [id]: { ...prediction, delayAt: now, stops: { "104119_1": { dep: now + 120 } } },
  "sankobus:crowd-305": { date: "20261210", delayAt: now, delay: 1800 } };
batches.length = 0;
await run(`refreshRealtime(Array.from({ length: 300 }, (_, index) => "route:" + index))`);
assert.deepEqual(batches.map(batch => batch.length), [300, 5]);
assert.equal(batches[0][0], id);
assert.ok(batches[1].includes("sankobus:crowd-305"));
assert.ok(run('realtime.trips["sankobus:crowd-305"]'));
assert.equal(listed().predicted, now + 120);



// 待つ停留所には発車行がない。途中の乗車専用と降車専用、終点を区別する。
timetable.trips[0] = [[0, 472], [1, 474, 1], [1, 480]];
timetable.trips[2] = [[0, 473], [1, 482], [0, 490]];
now = scheduled;
run("realtime.trips = {}; pickup = { calls: pickupCalls('先の停留所') }");
const arrivals = () => run("pickupCandidates(pickup.calls, Date.now()/1000)");
assert.deepEqual(Array.from(arrivals(), bus => [bus.index, bus.position]), [[0, 2], [2, 1]]);
run("pickup.bus = pickupCandidates(pickup.calls, Date.now()/1000)[0]");
context.report = { date: "20261210", delayAt: now, sequence: { 3: { arr: scheduled + 900, dep: scheduled + 960 } } };
run('realtime.trips[tripMap[0][0][0]] = report');
assert.equal(arrivals()[0].index, 2);
const tracked = () => run("pickupTracked(Date.now()/1000)");
assert.equal(tracked().index, 0);
assert.equal(tracked().predicted, scheduled + 900);
run("realtime.trips = {}");
now = scheduled + 68 * 60 - 1;
assert.ok(arrivals().some(bus => bus.index === 0));
assert.equal(tracked().ended, false);
assert.equal(run("pickupMessage(pickup.bus)"), "到着を確認できません");
now++;
assert.ok(!arrivals().some(bus => bus.index === 0));
assert.equal(tracked().ended, true);
assert.equal(tracked().index, 0);

// 終点の定刻から1時間以上遅れても到着予測が未来なら更新する。
context.report.delayAt = now;
context.report.sequence[3] = { arr: now + 40, dep: now + 90 };
run('realtime.trips[tripMap[0][0][0]] = report');
assert.equal(run("rtQuietHours()"), false);
assert.equal(run("rtDetailOpen()"), true);
assert.equal(run("pickupMessage(pickupTracked(Date.now()/1000))"), "まもなく着きます");
now += 41;
assert.equal(tracked().status, "着きました");
assert.equal(tracked().index, 0);
assert.equal(tracked().ended, true);
assert.equal(tracked().day.key, "20261210");
assert.equal(tracked().position, 2);
assert.equal(tracked().stopId, timetable.stops[1].id);
assert.equal(run("pickupTiming({ ...pickup.bus, position: 1 }, Date.now()/1000).status"), "");
now += 50;
assert.equal(run("pickupTiming({ ...pickup.bus, position: 1 }, Date.now()/1000).status"), "すでに通過しました");
context.report.sequence = {};
context.report.delay = 0;
assert.equal(run("pickupTiming(pickup.bus, Date.now()/1000).status"), "");

// 到着後は次の便に切り替え、最後の便が終了したら結果を残す。
const home = await read("../public/js/home.js");
const panel = {
  replaceChildren(...items) { this.items = items; },
  append(item) { this.items.push(item); },
};
Object.assign(context, {
  $: () => panel, openPickup() {}, speechTimeText: () => "8時",
  element: (tag, text) => ({ tag, text, replaceChildren() {} }),
});
timetable.routes = ["A"];
timetable.heads = ["終点"];
const renderStart = home.indexOf("function renderPickup()");
run(home.slice(renderStart, home.indexOf("\n}", renderStart) + 2));
now = scheduled;
run("realtime.trips = {}; renderPickup()");
assert.equal(run("pickup.bus.index"), 0);
assert.match(panel.items[1].text, /終点ゆき/);
assert.equal(panel.items.filter(item => item.tag === "button").length, 1);
assert.equal(panel.items.at(-1).onclick, context.openPickup);
run("globalThis.fixedState = { ...pickup, fixed: true }");
now += 480;
context.report = { date: "20261210", delayAt: now, sequence: { 3: { arr: now } } };
run("realtime.trips[tripMap[0][0][0]] = report; renderPickup()");
assert.equal(run("pickup.bus.index"), 2);
assert.equal(run("pickup.done"), false);
run("globalThis.normalState = pickup; pickup = fixedState; renderPickup()");
assert.equal(run("pickup.bus.index"), 0);
assert.equal(run("pickup.done"), true);
assert.ok(panel.items.some(item => item.text === "送ってもらったバスを見ています"));
assert.equal(panel.items.find(item => item.tag === "strong").text, "着きました");
now += 60;
run("renderPickup()");
assert.equal(run("pickup.bus.index"), 0);
assert.equal(panel.items.find(item => item.tag === "strong").text, "着きました");
run("pickup = normalState");
now = scheduled + 70 * 60;
run("renderPickup()");
assert.equal(run("pickup.done"), true);
assert.equal(panel.items.find(item => item.tag === "strong").text, "到着を確認できません");
run("pickup = { calls: [] }; renderPickup()");
assert.equal(run("pickup.done"), true);
assert.equal(panel.items[1].text, "3時間以内に着くバスは見つかりません。");

console.log("test-departures-delayed: ok");
