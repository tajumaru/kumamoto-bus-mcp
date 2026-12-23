import { readFileSync, writeFileSync } from "node:fs";
import { targetTimetable } from "../src/predcheck.mjs";

const asset = (name) => new URL(`../public/${name}.json`, import.meta.url);
const data = JSON.parse(readFileSync(asset("data"), "utf8"));
writeFileSync(asset("predcheck-timetable"), JSON.stringify(targetTimetable(data)));

// 全停留所の時刻表を Worker に読み込まず、各便の始発・終着だけを使う。
const groupByTrip = [];
for (const groups of Object.values(data.times)) {
  for (const [group, rows] of Object.entries(groups)) {
    for (const [, , , trip] of rows) groupByTrip[trip] = Number(group);
  }
}
const groups = data.groups.map(group => ({ ...group, ranges: [] }));
data.trips.forEach((calls, trip) => {
  if (calls.length && groupByTrip[trip] != null) {
    groups[groupByTrip[trip]].ranges.push([calls[0][1], calls.at(-1)[1]]);
  }
});
writeFileSync(asset("feed-timetable"), JSON.stringify(groups));
