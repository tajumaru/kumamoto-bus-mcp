import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const home = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
function functionSource(name) {
  const start = home.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  const end = home.indexOf("\n}", start);
  assert.ok(end >= 0, name);
  return home.slice(start, end + 2);
}
const isRoassoWinDay = new Function("jst", "daySeconds",
  `${functionSource("isRoassoWinDay")}\nreturn isRoassoWinDay;`)(9 * 3600, 86400);

const win = { date: "2026-12-13", result: "win" };
const cases = [
  [win, "2026-12-12T14:59:59Z", false],
  [win, "2026-12-12T15:00:00Z", true],
  [win, "2026-12-13T15:00:00Z", true],
  [win, "2026-12-14T14:59:59Z", true],
  [win, "2026-12-14T15:00:00Z", false],
  [{ ...win, result: "loss" }, "2026-12-13T12:00:00Z", false],
  [{ ...win, result: "draw" }, "2026-12-13T12:00:00Z", false],
  [null, "2026-12-13T12:00:00Z", false],
  [{ ...win, date: "2026-02-30" }, "2026-03-02T12:00:00Z", false],
  [{ ...win, date: "2026-12-31" }, "2027-01-01T12:00:00Z", true],
];
for (const [result, instant, expected] of cases) {
  assert.equal(isRoassoWinDay(result, Date.parse(instant)), expected, JSON.stringify([result, instant]));
}

console.log(`test-roasso-win: ok (${cases.length} cases)`);
