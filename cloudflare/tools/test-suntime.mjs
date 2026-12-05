// スプラッシュの昼夜判定（熊本の日の出・日の入り）のテスト。
// 対象は public/index.html の <head> インラインスクリプトにある
// splashSunMinutes / splashIsDay。熊本（緯度32.8039・経度130.7079）の
// 既知の日の出・日の入りと ±5分以内で一致すること、判定が日の出・
// 日の入りに追随すること（固定時刻だった頃と答えが変わる時刻帯で
// 確かめる）、計算失敗時の固定時刻フォールバックが残っていることを
// 守る。時刻は端末のローカル時刻基準なので、検証は日本時間に固定する。
process.env.TZ = "Asia/Tokyo";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");

function sliceBetween(source, startMark, endMark) {
  const start = source.indexOf(startMark);
  assert.ok(start >= 0, `${startMark} が無い`);
  const end = source.indexOf(endMark, start);
  assert.ok(end >= 0, `${endMark} が無い`);
  return source.slice(start, end + endMark.length);
}

const factory = new Function(
  `${sliceBetween(html, "function splashSunMinutes", "\n}\n")}\n` +
  `${sliceBetween(html, "function splashIsDay", "\n}\n")}\n` +
  "return { splashSunMinutes, splashIsDay };",
);
const { splashSunMinutes, splashIsDay } = factory();

const at = (year, month, day, hour = 12, minute = 0) => new Date(year, month - 1, day, hour, minute);
const near = (actual, expected, label) =>
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= 5,
    `${label}: 計算値 ${actual} が既知の値 ${expected} と ±5分以内で一致しない`);

// --- 既知の値との照合（熊本） ---
// 12月5日：日の出 7:05 ごろ・日の入り 17:11 ごろ
near(splashSunMinutes(at(2026, 12, 5), true), 7 * 60 + 5, "12/5 日の出");
near(splashSunMinutes(at(2026, 12, 5), false), 17 * 60 + 11, "12/5 日の入り");
// 6月21日（夏至）：日の出 5:08 ごろ・日の入り 19:26 ごろ
near(splashSunMinutes(at(2026, 6, 21), true), 5 * 60 + 8, "6/21 日の出");
near(splashSunMinutes(at(2026, 6, 21), false), 19 * 60 + 26, "6/21 日の入り");

// --- 年間を通じて日の出 < 日の入り で、冬は昼が短い ---
for (let month = 1; month <= 12; month++) {
  const rise = splashSunMinutes(at(2026, month, 15), true);
  const set = splashSunMinutes(at(2026, month, 15), false);
  assert.ok(Number.isFinite(rise) && Number.isFinite(set), `${month}月: 計算できる`);
  assert.ok(rise < set, `${month}月: 日の出 < 日の入り`);
}
{
  const winter = splashSunMinutes(at(2026, 12, 15), false) - splashSunMinutes(at(2026, 12, 15), true);
  const summer = splashSunMinutes(at(2026, 6, 15), false) - splashSunMinutes(at(2026, 6, 15), true);
  assert.ok(winter < summer, "冬の昼は夏より短い");
}

// --- 昼夜の判定が日の出・日の入りに追随する ---
// 冬の夕方17:30は日の入り（17:11ごろ）を過ぎているので夜。
// 固定時刻だった頃（18時まで昼）と答えが変わる時刻帯。
assert.equal(splashIsDay(at(2026, 12, 5, 17, 30)), false, "12/5 17:30 は夜（日の入り後）");
// 冬の朝6:30は日の出（7:05ごろ）前なので夜。固定時刻では昼だった。
assert.equal(splashIsDay(at(2026, 12, 5, 6, 30)), false, "12/5 6:30 は夜（日の出前）");
// 夏の夕方18:30は日の入り（19:26ごろ）前なので昼。固定時刻では夜だった。
assert.equal(splashIsDay(at(2026, 6, 21, 18, 30)), true, "6/21 18:30 は昼（日の入り前）");
// 夏の朝5:30は日の出（5:08ごろ）を過ぎているので昼。固定時刻では夜だった。
assert.equal(splashIsDay(at(2026, 6, 21, 5, 30)), true, "6/21 5:30 は昼（日の出後）");
// 昼の真ん中と夜の真ん中は季節によらず従来どおり。
assert.equal(splashIsDay(at(2026, 12, 5, 12, 0)), true, "12/5 12:00 は昼");
assert.equal(splashIsDay(at(2026, 6, 21, 0, 30)), false, "6/21 0:30 は夜");

// --- 配線とフォールバック ---
assert.ok(html.includes('document.documentElement.dataset.splash = splashIsDay(new Date()) ? "day" : "night";'),
  "dataset.splash は splashIsDay で決める");
assert.ok(!html.includes("splashHour"), "固定時刻だけの旧判定は残っていない");
{
  const isDay = sliceBetween(html, "function splashIsDay", "\n}\n");
  assert.ok(isDay.includes("hour >= 6 && hour < 18"), "計算失敗時は固定時刻（6:00–17:59）に倒す");
  assert.ok(isDay.includes("Number.isFinite"), "計算結果が有限でない時はフォールバックする");
}
// 使う方だけ読み込む仕組み（PR #263）はそのまま。
assert.ok(html.includes('dataset.splash === "day" ? "/castle-sun-v1.webp" : "/castle-moon-v1.webp"'),
  "画像の片方だけ読み込む分岐が残っている");

console.log("test-suntime: OK（日の出・日の入りの照合、昼夜判定、フォールバック）");
