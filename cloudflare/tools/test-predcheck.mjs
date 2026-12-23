import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { PredcheckStore } from "../src/predcheck-store.mjs";
import { rejudgeArchive, targetTimetable } from "../src/predcheck.mjs";
import worker from "../src/worker.js";
import { report, sample } from "./predcheck.mjs";

const date = "20261210";
const start = Date.parse("2026-12-10T00:00:00+09:00") / 1000;
const scheduledDep = start + 600 * 60;
const stopId = "bus:a";
const otherStopId = "other:a";
const data = {
  stops: [
    { id: stopId, name: "保田窪一丁目" },
    { id: otherStopId, name: "保田窪一丁目" },
    { id: "bus:b", name: "保田窪一丁目入口" },
  ],
  groups: [
    { mask: "0001000", start: date, end: date },
    { mask: "1111111", start: date, end: date, rem: [date] },
    { mask: "0000000", start: date, end: date, add: [date] },
  ],
  times: {
    [stopId]: {
      0: [0, 1, 2, 3, 4].map((i) => [600, 0, 0, i]),
      1: [[600, 0, 0, 5]],
      2: [[600, 0, 0, 6]],
    },
    [otherStopId]: { 0: [[600, 0, 0, 7]] },
  },
};
const tripMap = {
  entries: [
    [["bus:normal"]], [["bus:stale"]], [["bus:missing"]], [],
    [["bus:seen"], ["bus:alias"]], [["bus:removed"]], [["bus:added"]], [["other:trip"]],
  ],
};
const trip = (dep, delayAt, vehicleSeq = 2) => ({
  date, stops: { a: { dep, seq: 2 }, b: { dep, seq: 3 } }, delayAt, feedAt: delayAt, vehicleAt: delayAt, vehicle: { seq: vehicleSeq },
});

let records = [];
const take = (at, trips, extra = {}) => {
  records = sample(records, data, tripMap, { trips, feedAt: at, ...extra }, at);
};
const byKind = (kind) => records.filter((row) => row.kind === kind);

const actual = scheduledDep + 120;
const old = actual - 1801;
take(actual, { "bus:normal": { ...trip(actual, actual, 3), vehicleAt: old } });
assert.equal(byKind("final").length, 0);
take(actual, { "bus:normal": { ...trip(actual, actual, 3), vehicleAt: undefined, lastSeen: actual } });
assert.equal(byKind("final").length, 0);
take(actual, { "bus:normal": { ...trip(actual, old, 3), vehicleAt: actual, lastSeen: old } });
assert.equal(byKind("final")[0].evidence, "vehicle");
records = [];

const forecasts = [
  [900, 180],
  [900, -60],
  [899, 179],
  [600, -180],
  [599, 60],
  [300, 0],
  [299, -60],
];
for (const [lead, error] of forecasts.sort((a, b) => a[1] - a[0] - (b[1] - b[0]))) {
  const dep = actual + error;
  const at = dep - lead;
  take(at, {
    "bus:normal": trip(dep, at - 180),
    "other:trip": trip(actual, at - 181),
    // The alternate mapped ID appears without a stop prediction.
    "bus:alias": { date },
  });
}
assert.equal(byKind("obs").filter((row) => row.tripId === "bus:normal").length, 7);
assert.ok(byKind("obs").some((row) => row.stopId === otherStopId));
assert.ok(byKind("obs").every((row) => row.stopId !== "bus:b" && row.scheduledDep === scheduledDep));

take(scheduledDep + 1, {
  "bus:normal": trip(actual, scheduledDep),
  "other:trip": trip(actual, scheduledDep),
  "bus:stale": trip(actual, scheduledDep - 180),
  "bus:no-time": { date, vehicleAt: scheduledDep, stops: { a: { seq: 1 } }, vehicle: { seq: 2 } },
});
take(scheduledDep + 2, {
  "bus:normal": trip(actual, scheduledDep),
  "other:trip": trip(actual, scheduledDep),
  "bus:stale": trip(actual),
});
assert.equal(byKind("stale").length, 1);
take(actual + 1, {
  "bus:normal": trip(actual, scheduledDep, 3),
  "bus:stale": trip(actual, scheduledDep - 181, 3),
});
take(actual + 2, { "bus:normal": trip(actual, scheduledDep, 3) });
assert.equal(byKind("stale").length, 1);
assert.equal(byKind("obs").length, 0);
assert.equal(byKind("final").length, 4);
const normal = byKind("final").find(({ tripId }) => tripId === "bus:normal");
assert.equal(normal.actualDep, actual);
assert.equal(normal.evidence, "vehicle");
assert.equal(normal.noPrediction, false);
assert.equal(byKind("final").find(({ tripId }) => tripId === "other:trip").evidence, "feed");
assert.equal(byKind("final").find(({ tripId }) => tripId === "bus:stale").noPrediction, true);
assert.equal(byKind("final").find(({ tripId }) => tripId === "bus:no-time").actualDep, null);

for (let at = scheduledDep + 300; at <= scheduledDep + 3600; at += 300) take(at, {});
assert.equal(byKind("missed").length, 0);
take(scheduledDep + 3601, {});
take(scheduledDep + 3602, {});
assert.deepEqual(byKind("missed").map(({ tripIndex }) => tripIndex), [2, 4, 6]);

const markdown = report(records, start + 23 * 3600);
assert.match(markdown, /\| 15分以上前 \| 2\.0分 \| 50\.0% \| 2 \|/);
assert.match(markdown, /\| 10分以上15分未満 \| 3\.0分 \| 50\.0% \| 2 \|/);
assert.match(markdown, /\| 5分以上10分未満 \| 0\.5分 \| 0\.0% \| 2 \|/);
assert.match(markdown, /\| 5分未満（直前） \| 0\.2分 \| 0\.0% \| 5 \|/);
assert.match(markdown, /更新が止まっていた便と停留所 1件/);
assert.match(markdown, /配信に現れなかった便と停留所 3件/);
assert.match(markdown, /使える予測がなかった便と停留所 2件/);
assert.equal(report([], start), "記録なし\n");
assert.equal(report(records, start + 86400), "記録なし\n");
const retained = sample(records, data, tripMap, { trips: {}, stale: true }, start + 13 * 86400);
assert.ok(retained.length);
assert.deepEqual(sample(records, data, tripMap, { trips: {} }, start + 14 * 86400), []);

records = [];
take(actual - 100, { "bus:normal": trip(actual, actual - 100) });
take(actual - 50, {});
take(actual + 1, {});
assert.equal(byKind("final").length, 0); // Disappeared before its last predicted departure.

records = [];
take(actual - 100, { "bus:normal": trip(actual, actual - 281) });
take(actual + 10, { "bus:normal": trip(actual + 5, actual + 10) });
take(actual + 11, {});
assert.equal(byKind("final")[0].actualDep, actual + 5); // Latest dep, even after it is in the past.
assert.equal(byKind("final")[0].noPrediction, true);

const overnight = start + 25 * 3600;
const overnightData = { ...data, times: { [stopId]: { 0: [[1445, 0, 0, 0]] } } };
let overnightRows = [];
for (let at = overnight - 3600; at <= overnight + 600; at += 300) {
  overnightRows = sample(overnightRows, overnightData, tripMap, { trips: {}, feedAt: at }, at);
}
assert.deepEqual(overnightRows.filter(row => row.kind === "missed"), [
  { kind: "missed", date: "20261211", serviceDate: date, tripIndex: 0, scheduleId: "bus:normal", stopId, reportDate: "20261211" },
]);

// A 23:59 deadline can only be assessed by the next day's sample.
const midnightData = { ...data, times: { [stopId]: { 0: [[1379, 0, 0, 0]] } } };
let midnightRows = [];
for (let at = start + 1375 * 60; at <= start + 86400; at += 300) {
  midnightRows = sample(midnightRows, midnightData, tripMap, { trips: {}, feedAt: at }, at);
}
assert.equal(midnightRows.find(row => row.kind === "missed")?.reportDate, "20261211");

// Cold start and a gap before the deadline both produce uncovered rows.
records = [];
take(scheduledDep + 7200, {});
assert.equal(byKind("missed").length, 0);
assert.ok(byKind("uncovered").length);
assert.match(report(records, scheduledDep + 7200), /判定できなかった便と停留所 [1-9]/);
records = [];
take(scheduledDep - 10, {});
take(scheduledDep + 3601, {});
assert.equal(byKind("missed").length, 0);
assert.ok(byKind("uncovered").length);

// A trip disappearing over a gap cannot turn its own last forecast into a zero error.
records = [];
take(actual - 60, { "bus:normal": trip(actual, actual - 60) });
take(actual + 600, {});
take(actual + 900, {});
assert.equal(byKind("final").length, 0);
const firstCoverage = { kind: "coverage", sampledAt: actual - 60, coveredFrom: actual - 60 };
const afterGap = { kind: "coverage", sampledAt: actual + 600, coveredFrom: actual + 600 };
const archivedFinal = { kind: "final", evidence: "feed", bandErrors: [{ band: 0, errSec: 0 }] };
const vehicleFinal = { ...archivedFinal, evidence: "vehicle" };
const uninterrupted = { kind: "coverage", sampledAt: actual + 900, coveredFrom: actual + 600 };
const legacyMissed = { kind: "missed", date };
assert.deepEqual(rejudgeArchive([
  firstCoverage, afterGap, archivedFinal, vehicleFinal, uninterrupted, archivedFinal, legacyMissed,
]), [
  firstCoverage, afterGap, vehicleFinal, uninterrupted, archivedFinal, { ...legacyMissed, kind: "uncovered" },
]);

// Neither a stale response nor an old vehicle can confirm passage.
records = [];
take(actual - 30, { "bus:normal": trip(actual, actual - 30) });
take(actual + 1, {}, { stale: true });
take(actual + 2, {}, { feedAt: actual - 121 });
assert.equal(byKind("final").length, 0);
assert.equal(byKind("missed").length, 0);
take(actual + 3, { "bus:normal": { ...trip(actual, actual, 3), vehicleAt: actual - 1800 } });
assert.equal(byKind("final").length, 0);

// A prediction at A does not cover B. Two IDs at A share one final.
const twoStops = {
  ...data,
  stops: [...data.stops, { id: "bus:b", name: "熊本駅前" }],
  times: { [stopId]: { 0: [[600, 0, 0, 4]] }, "bus:b": { 0: [[600, 0, 0, 4]] } },
};
let shared = [];
const seenAtA = at => ({ date, delayAt: at, feedAt: at, vehicleAt: at, stops: { a: { dep: actual, seq: 2 } }, vehicle: { seq: 3 } });
for (let at = scheduledDep; at <= scheduledDep + 3900; at += 300) {
  shared = sample(shared, twoStops, tripMap, {
    feedAt: at, trips: { "bus:seen": seenAtA(at), "bus:alias": seenAtA(at) },
  }, at);
}
assert.deepEqual(shared.filter(row => row.kind === "final").map(row => row.stopId), [stopId]);
assert.deepEqual(shared.filter(row => row.kind === "missed").map(row => row.stopId), ["bus:b"]);

const sanko = "sankobus:line_20261210";
const sankoData = { ...twoStops, stops: [{ id: "sankobus:a", name: "熊本駅前" }],
  times: { "sankobus:a": { 0: [[600, 0, 0, 0]] } } };
const rawSanko = { trips: { "sankobus:line_20261209": trip(actual, scheduledDep) }, feedAt: scheduledDep };
const corrected = sample([], sankoData, { entries: [[[sanko]]] }, rawSanko, scheduledDep);
assert.equal(corrected.find(row => row.kind === "seen")?.tripId, sanko);
const ambiguous = sample([], sankoData, { entries: [[[sanko]], [["sankobus:line_20261211"]]] },
  rawSanko, scheduledDep);
assert.ok(!ambiguous.some(row => row.kind === "seen" && row.tripIndex === 0));

const late = start + 23 * 3600 + 51 * 60;
records = [];
take(late, { "bus:normal": trip(late - 120, late, 3) });
assert.equal(byKind("final")[0].date, date);
assert.doesNotMatch(report(records, late), /通過の証拠/);
assert.match(report(records, late + 86400), /使える予測がなかった便と停留所 1件/);
assert.doesNotMatch(report(records, late + 2 * 86400), /通過の証拠/);

// Replay the same service with a single delayed run and with the Worker cron.
const version = "fixture";
const timetable = targetTimetable({ ...data, version });
assert.deepEqual(timetable.stops.map(stop => stop.id), [stopId, otherStopId]);
let at;
let trips;
let pushTicks = 0;
let db = new DatabaseSync(":memory:");
const storage = {
  sql: { exec(query, ...args) { const rows = db.prepare(query).all(...args); return { toArray: () => rows }; } },
  transactionSync(fn) {
    db.exec("BEGIN");
    try {
      fn();
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  },
};
const binding = fetch => ({ idFromName: name => name, get: () => ({ fetch }) });
const env = {
  ASSETS: { fetch: async request => Response.json(
    new URL(request.url).pathname === "/predcheck-timetable.json" ? timetable : { ...tripMap, version },
  ) },
  RT_STORE: binding(async () => Response.json({ feedAt: at, trips })),
  PUSH_STORE: binding(async () => {
    pushTicks++;
    return new Response(null, { status: 204 });
  }),
};
function restartStore() {
  const store = new PredcheckStore({ storage }, env);
  env.PREDCHECK_STORE = binding(request => store.fetch(request));
}
const reportUrl = new URL(`https://norukuma.com/api/predcheck?date=${date}`);
const routeStore = new PredcheckStore({ storage }, env);
for (const [method, url] of [["PUT", reportUrl], ["GET", new URL(`/sample?date=${date}`, reportUrl)]]) {
  assert.equal((await routeStore.fetch(new Request(url, { method }))).status, 404);
}
const getReport = async () => (await worker.fetch(new Request(reportUrl), env, {})).text();
async function tick(time, snapshotTrips = {}) {
  at = time;
  trips = snapshotTrips;
  const tasks = [];
  await worker.scheduled({ scheduledTime: at * 1000 }, env, { waitUntil: promise => tasks.push(promise) });
  await Promise.all(tasks);
}

const realNow = Date.now;
Date.now = () => at * 1000;
try {
  restartStore();
  await tick(scheduledDep + 7200);
  const sparse = await getReport();
  assert.match(sparse, /判定できなかった便と停留所 6件/);
  assert.match(sparse, /配信に現れなかった便と停留所 0件/);

  db.close();
  db = new DatabaseSync(":memory:");
  restartStore();
  // A non-sampling minute still runs Push, and cannot alter coverage.
  await tick(scheduledDep - 360);
  assert.equal(pushTicks, 2);
  assert.equal(await getReport(), "記録なし\n");
  for (let time = scheduledDep - 300; time <= scheduledDep + 3900; time += 300) {
    const live = time <= scheduledDep + 300 ? {
      "bus:normal": trip(actual, time, time === scheduledDep + 300 ? 3 : 2),
    } : {};
    await tick(time, live);
    if (time === scheduledDep) restartStore(); // The observations and coverage survive eviction.
  }
  const collected = await getReport();
  assert.match(collected, /判定できなかった便と停留所 0件/);
  assert.match(collected, /配信に現れなかった便と停留所 5件/);
  assert.match(collected, /\| 5分未満（直前） \| 0\.0分 \| 0\.0% \| 1 \|/);
  assert.equal((await worker.fetch(new Request(reportUrl, { method: "POST" }), env, {})).status, 405);

  let reads = 0;
  let mapVersion = version;
  const store = new PredcheckStore({ storage }, {
    ...env,
    ASSETS: { fetch: async request => {
      reads++;
      return Response.json(new URL(request.url).pathname === "/predcheck-timetable.json"
        ? timetable : { ...tripMap, version: mapVersion });
    } },
  });
  await store.collect();
  assert.equal(reads, 2);
  at += 599;
  await store.collect();
  assert.equal(reads, 2);
  at += 1;
  mapVersion = "different";
  await assert.rejects(store.collect(), /版が一致しません/);
  assert.equal(reads, 4);
  mapVersion = version;
  await store.collect();
  assert.equal(reads, 6);
} finally {
  Date.now = realNow;
  db.close();
}

console.log("prediction self-check tests passed");
