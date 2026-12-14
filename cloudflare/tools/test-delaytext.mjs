// 遅れの言い方の線引きのテスト（2026-12-08 本人判断）。
// 遅れ・早着が1分未満の時は、時刻表（分単位）と配信の更新粒度から
// 見て誤差の範囲なので「○秒遅れ」と言い切らず「定刻通り」と出す。
// 対象は画面表示の delayText と読み上げの speechDelayText（どちらも
// public/js/departures.js）。予測計算は秒のまま使うので、ここで
// 固定するのは文言だけ。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const departures = await readFile(new URL("../public/js/departures.js", import.meta.url), "utf8");

function sliceFunction(source, name) {
  const start = source.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}

const factory = new Function(
  `${sliceFunction(departures, "delayText")}\n` +
  `${sliceFunction(departures, "speechDelayText")}\n` +
  "return { delayText, speechDelayText };",
);
const { delayText, speechDelayText } = factory();

// 画面表示：境界値（59秒は定刻通り、60秒から分表示）
assert.equal(delayText(0), "定刻通り");
assert.equal(delayText(27), "定刻通り"); // 本人の実機スクショのケース
assert.equal(delayText(45), "定刻通り");
assert.equal(delayText(59), "定刻通り");
assert.equal(delayText(60), "1分遅れ");
assert.equal(delayText(61), "1分遅れ");
assert.equal(delayText(180), "3分遅れ");
assert.equal(delayText(300), "5分遅れ");
// 早着側も対称
assert.equal(delayText(-45), "定刻通り");
assert.equal(delayText(-59), "定刻通り");
assert.equal(delayText(-60), "1分早い");
assert.equal(delayText(-61), "1分早い");
assert.equal(delayText(-300), "5分早い");
// 不明と遅れゼロを区別する
assert.equal(delayText(null), "遅れ不明");
assert.equal(delayText(undefined), "遅れ不明");
assert.equal(delayText(NaN), "遅れ不明");

// 読み上げ：同じ線引き（言い方だけ読み上げ専用）
assert.equal(speechDelayText(59), "定刻通りだよ。");
assert.equal(speechDelayText(60), "1分遅れとるよ。");
assert.equal(speechDelayText(61), "1分遅れとるよ。");
assert.equal(speechDelayText(-59), "定刻通りだよ。");
assert.equal(speechDelayText(-60), "1分早かよ。");
assert.equal(speechDelayText(-61), "1分早かよ。");

console.log("test-delaytext: ok");
