import assert from "node:assert/strict";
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
  date, stops: { a: { dep, seq: 2 }, b: { dep, seq: 3 } }, delayAt, vehicle: { seq: vehicleSeq },
});

let records = [];
const take = (at, trips) => { records = sample(records, data, tripMap, { trips }, at); };
const byKind = (kind) => records.filter((row) => row.kind === kind);

const actual = scheduledDep + 120;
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
  "bus:no-time": { date, stops: { a: { seq: 1 } }, vehicle: { seq: 2 } },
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

take(scheduledDep + 3600, {});
assert.equal(byKind("missed").length, 0);
take(scheduledDep + 3601, {});
take(scheduledDep + 3602, {});
assert.deepEqual(byKind("missed").map(({ tripIndex }) => tripIndex), [2, 6]);

const markdown = report(records, start + 23 * 3600);
assert.match(markdown, /\| 15分以上前 \| 2\.0分 \| 50\.0% \| 2 \|/);
assert.match(markdown, /\| 10分以上15分未満 \| 3\.0分 \| 50\.0% \| 2 \|/);
assert.match(markdown, /\| 5分以上10分未満 \| 0\.5分 \| 0\.0% \| 2 \|/);
assert.match(markdown, /\| 5分未満（直前） \| 0\.2分 \| 0\.0% \| 5 \|/);
assert.match(markdown, /更新が止まっていた便と停留所 1件/);
assert.match(markdown, /配信に現れなかった便と停留所 2件/);
assert.match(markdown, /使える予測がなかった便と停留所 2件/);
assert.equal(report([], start), "記録なし\n");
assert.equal(report(records, start + 86400), "記録なし\n");
const retained = sample(records, data, tripMap, { trips: {} }, start + 13 * 86400);
assert.ok(retained.length);
assert.deepEqual(sample(retained, data, tripMap, { trips: {} }, start + 14 * 86400), []);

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
let overnightRows = sample([], overnightData, tripMap, { trips: {} }, overnight);
assert.equal(overnightRows.length, 0);
overnightRows = sample(overnightRows, overnightData, tripMap, { trips: {} }, overnight + 301);
assert.deepEqual(overnightRows, [{ kind: "missed", date: "20261211", serviceDate: date, tripIndex: 0, stopId }]);

console.log("prediction self-check tests passed");
