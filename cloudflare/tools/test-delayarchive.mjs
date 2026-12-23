import assert from "node:assert/strict";
import { dailyCsv, missingDates } from "./delay-archive.mjs";

const header = "date,weekday,stop_id,band,n,sum_max_delay_sec,max_delay_sec\n";
const row = { stopId: "bus:1", band: "morning", n: 2, sumMaxDelaySec: 190, maxDelaySec: 130 };
const daily = { date: "20261222", obsRows: 2, trips: 2, coverage: [], feedOutages: [], delayedRows: [row] };
assert.equal(dailyCsv(daily), header + "20261222,2,bus:1,morning,2,190,130\n");
assert.equal(dailyCsv({ ...daily, delayedRows: [] }), header);
assert.equal(dailyCsv({ ...daily, date: "20261220", delayedRows: [{ ...row, band: "other" }] }),
  header + "20261220,0,bus:1,,2,190,130\n");
assert.equal(dailyCsv({ ...daily, date: "20261226", delayedRows: [{ ...row, stopId: 'A,"B"\nC', band: null }] }),
  header + '20261226,6,"A,""B""\nC",other,2,190,130\n');

for (const [band, expected] of [
  [5, "other"], [6, "morning"], [8, "morning"], [9, "daytime"], [15, "daytime"],
  [16, "evening"], [18, "evening"], [19, "night"], [21, "night"], [22, "other"],
]) {
  assert.equal(dailyCsv({ ...daily, delayedRows: [{ ...row, band }] }),
    header + `20261222,2,bus:1,${expected},2,190,130\n`);
}
assert.throws(() => dailyCsv({ ...daily, delayedRows: [{}] }));
assert.deepEqual(missingDates("20261222"), ["20261222"]);
assert.deepEqual(missingDates("20261231", "20270102",
  ["README.md", "delay-20270101.csv", "delay-20270102.csv.tmp"]), ["20261231", "20270102"]);
assert.deepEqual(missingDates("20280228", "20280301", ["delay-20280228.csv", "delay-20280301.csv"]), ["20280229"]);
assert.throws(() => missingDates("20260229"));
assert.throws(() => missingDates("2026-12-22"));
assert.throws(() => missingDates("20261223", "20261222"));
