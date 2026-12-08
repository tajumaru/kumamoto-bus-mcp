// check-data-freshness.mjs の第1層（平日の運行抜けの連続判定）のテスト。
//
// 2026-12-08 の障害そのもの（産交バスの月〜木グループで火・水・木の
// 全部が除外日に入っていた形）を合成データで再現し、検知できること
// を固定する。あわせて、年末年始の休日運休（同じ曜日が連続して抜ける
// 形にはならない）では誤検知しないことも固定する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { analyzeWeekdayGaps } from "./check-data-freshness.mjs";

// 1. 現行の実データでは違反ゼロ。
{
  const data = JSON.parse(await readFile(new URL("../public/data.json", import.meta.url), "utf8"));
  const violations = analyzeWeekdayGaps(data);
  assert.equal(violations.length, 0,
    `現行データで誤検知: ${JSON.stringify(violations.slice(0, 3))}`);
}

// 日付ユーティリティ（合成データ用）。
const DAY_MS = 86400000;
function parseKey(key) {
  return Date.UTC(Number(key.slice(0, 4)), Number(key.slice(4, 6)) - 1, Number(key.slice(6, 8)));
}
function keyOf(ms) {
  const d = new Date(ms);
  const p = (n, w) => String(n).padStart(w, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1, 2)}${p(d.getUTCDate(), 2)}`;
}
function weekdayOf(ms) {
  return (new Date(ms).getUTCDay() + 6) % 7;
}
function keysWithWeekdays(start, end, weekdays) {
  const out = [];
  for (let ms = parseKey(start); ms <= parseKey(end); ms += DAY_MS) {
    if (weekdays.includes(weekdayOf(ms))) out.push(keyOf(ms));
  }
  return out;
}

// 2. 障害の再現：月〜木グループの除外日に火・水・木の全部が入っている。
{
  const group = {
    slug: "sankobus", mask: "1111000", start: "20261204", end: "20270311",
    add: [], rem: keysWithWeekdays("20261204", "20270311", [1, 2, 3]),
  };
  const data = {
    groups: [group],
    times: { "sankobus:104119_1": { 0: [[600, 0, 0, 0]] } },
  };
  const violations = analyzeWeekdayGaps(data);
  assert.ok(violations.length >= 3,
    `障害形を検知できるはず: ${JSON.stringify(violations)}`);
  const hitWeekdays = new Set(violations.map(v => v.weekday));
  assert.deepEqual([...hitWeekdays].sort(), [1, 2, 3],
    "火・水・木の3曜日とも検知する");
  assert.ok(violations.every(v => v.count >= 3), "連続回数も3以上で出る");
}

// 3. 年末年始の休日運休では誤検知しない（各曜日1回ずつ抜けるだけ）。
{
  const group = {
    slug: "sankobus", mask: "1111000", start: "20261204", end: "20270311",
    add: [], rem: ["20261229", "20261230", "20261231"],
  };
  const data = {
    groups: [group],
    times: { "sankobus:104119_1": { 0: [[600, 0, 0, 0]] } },
  };
  assert.equal(analyzeWeekdayGaps(data).length, 0, "休日運休は誤検知しない");
}

console.log("test-datafresh OK（障害形の検知・休日運休の非検知・現行データの無違反）");
