// node tools/build-holidays.mjs [--check]
// 現行制度の対象年のみ。2027年までの春分・秋分は内閣府の公表日（月日）を使用。
// https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html
import { readFile, writeFile } from "node:fs/promises";

// 2028年の春分・秋分は推算。2027年2月の内閣府の公表後に確認し、違えば差し替える。
const equinoxes = new Map([[2025, [20, 23]], [2026, [20, 23]], [2027, [21, 23]], [2028, [20, 22]]]);
const day = 86400000;
function holidays(year) {
  const [spring, autumn] = equinoxes.get(year);
  const date = (month, d) => Date.UTC(year, month - 1, d);
  const weekday = ms => new Date(ms).getUTCDay();
  const monday = (month, n) => date(month, 1) +
    ((8 - weekday(date(month, 1))) % 7 + 7 * (n - 1)) * day;
  const national = new Set([
    date(1, 1), monday(1, 2), date(2, 11), date(2, 23), date(3, spring),
    date(4, 29), date(5, 3), date(5, 4), date(5, 5), monday(7, 3),
    date(8, 11), monday(9, 3), date(9, autumn), monday(10, 2),
    date(11, 3), date(11, 23),
  ]);
  const all = new Set(national);
  for (const ms of national) {
    if (national.has(ms + 2 * day)) all.add(ms + day);
    if (weekday(ms) === 0) {
      let next = ms + day;
      while (national.has(next)) next += day;
      all.add(next);
    }
  }
  return [...all].sort((a, b) => a - b).map(ms =>
    new Date(ms).toISOString().slice(0, 10).replaceAll("-", ""));
}

// test-generation.mjs からも --check で両表の収録期限を検証する。
const nextYear = Number(new Intl.DateTimeFormat("en", {
  year: "numeric", timeZone: "Asia/Tokyo",
}).format(new Date())) + 1;
for (const [path, name, last] of [
  ["../public/js/departures.js", "jpHolidays", 2028],
  ["../src/bus-lookup.mjs", "holidays", 2028],
]) {
  if (process.argv.includes("--check") && last < nextYear) {
    throw new Error(path + " の祝日表を" + nextYear + "年末まで更新してください");
  }
  const file = new URL(path, import.meta.url);
  const source = await readFile(file, "utf8");
  const start = source.indexOf("const " + name + " = new Set([");
  const end = source.indexOf("]);", start);
  if (start < 0 || end < 0) throw new Error(path);
  const lines = ["const " + name + " = new Set(["];
  for (let year = 2025; year <= last; year++) {
    const keys = holidays(year);
    for (let i = 0; i < keys.length; i += 6) {
      lines.push("  " + keys.slice(i, i + 6).map(key => JSON.stringify(key)).join(", ") + ",");
    }
  }
  const result = source.slice(0, start) + lines.join("\n") + "\n" + source.slice(end);
  if (source === result) continue;
  if (process.argv.includes("--check")) throw new Error(path + " の祝日表が生成結果と異なります");
  await writeFile(file, result);
}
