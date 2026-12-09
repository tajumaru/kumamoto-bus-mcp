import assert from "node:assert/strict";
import { computeSegments, median, qualifiesTrend, summarizeTrends, tripDelaySample } from "./delay-report.mjs";

assert.equal(median([]), null);
assert.equal(median([30, 10, 20]), 20);
assert.equal(median([120, -10, 60, 0]), 60);
const stops = { a: { delay: 120 }, b: { delay: -10 }, c: { delay: "600" } };
assert.equal(tripDelaySample({ delay: 0, stops }), 0);
assert.equal(tripDelaySample({ stops }), 120);
assert.equal(tripDelaySample({ stops: { a: { delay: null } } }), null);

const trips = {
  "bus:1": { date: "20261201", stops: {
    c: { seq: 3, delay: 70 }, a: { seq: 1, delay: 30 }, b: { seq: 2, delay: 90 },
    d: { seq: 5, delay: 200 }, e: { seq: 6, delay: null }, f: { seq: 7, delay: 300 },
  } },
  "bus:2": { date: "20261202", stops: { a: { seq: 1, delay: 10 }, b: { seq: 2, delay: 50 } } },
  "bus:unknown": { date: "20261201", stops: { a: { seq: 1, delay: 0 }, b: { seq: 2, delay: 500 } } },
};
const stopById = new Map(["a", "b", "c", "d", "e", "f"].map((name) => [`bus:${name}`, { name }]));
const segs = computeSegments(
  { trips }, new Map([["bus:1", 0], ["bus:2", 1]]),
  () => ({ route: "R", head: "H" }), stopById, 0,
);
assert.equal(segs.size, 2);
const growing = segs.get("bus|R|H|bus:a>bus:b");
assert.deepEqual(growing.total, { sum: 100, n: 2 });
assert.deepEqual(growing.byDate, new Map([
  ["20261201", { sum: 60, n: 1 }],
  ["20261202", { sum: 40, n: 1 }],
]));
assert.deepEqual(segs.get("bus|R|H|bus:b>bus:c").total, { sum: -20, n: 1 });

const dates = ["20261125", "20261126", "20261201", "20261202", "20261205", "20261209"];
const records = dates.map((date, i) => ({
  date,
  samples: {
    inclusive: { d: date, s: i === 0 ? 0 : 180 },
    belowAverage: { d: date, s: 179 },
    ...(i === 1 ? {} : { belowDays: { d: date, s: 600 } }),
  },
}));
records.push({ date: "20261209", samples: { belowDays: { d: "20261209", s: 300 } } });
const { trends, recordedDays, observedTrips } = summarizeTrends(records, "20261209");
assert.equal(recordedDays, 5);
assert.equal(observedTrips, 3);
assert.deepEqual(trends.get("inclusive"), { days: 5, avg: 180 });
assert.deepEqual(trends.get("belowDays"), { days: 4, avg: 540 });
assert.deepEqual([...trends].filter(([, trend]) => qualifiesTrend(trend)).map(([id]) => id), ["inclusive"]);

console.log("delay report tests passed");
