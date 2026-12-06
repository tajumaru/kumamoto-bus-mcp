// いつものバス停カードの洗練（2026-12-06 本人承認プレビュー）の回帰テスト。
// 1. あと○分は時刻と同じ大きさで、時刻のすぐそばに置く
//    （右端に小さく離す形に戻さない）
// 2. 行き先は1回だけ：路線カードは系統行（.line）に出し、時刻行では
//    繰り返さない。バス停カードは 時刻→あと○分→行き先 の順で1回だけ
// 3. バス停名はピル型の枠を外し、大きな地の文にする
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const home = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");

function sliceFunction(source, name) {
  const start = source.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}

// --- 1. あと○分：時刻と同じ大きさ（2rem）で、右端に離さない ---
const timeRule = css.match(/#usual-stops \.bus time\s*\{[^}]*\}/)?.[0] ?? "";
assert.ok(timeRule.includes("font-size: 2rem"),
  "いつものバス停カードの時刻が主役の大きさ（2rem）になっていない");
const cdRule = css.match(/#usual-stops \.bus \.row \.cd\s*\{[^}]*\}/)?.[0] ?? "";
assert.ok(cdRule.includes("font-size: 2rem"),
  "あと○分が時刻と同じ大きさ（2rem）になっていない");
assert.ok(cdRule.includes("font-weight: 800"),
  "あと○分の太さが時刻（800）と揃っていない");
assert.ok(cdRule.includes("margin-left: 0"),
  "あと○分が右端に離れる形（margin-left: auto）のままになっている");

// --- 2. 行き先は1回だけ ---
// 路線カード：系統行は残し、時刻行の行き先は出さない
const lineCard = sliceFunction(home, "appendLineCard");
assert.ok(lineCard.includes('"line"'), "路線カードの系統行が無い");
assert.ok(!lineCard.includes("data.heads[bus.head]"),
  "路線カードの時刻行に行き先が残っている（系統行と重複）");
// バス停カード：時刻→あと○分→行き先 の順で、行き先は行に1回だけ
const stopCard = sliceFunction(home, "appendStopCard");
const timeAt = stopCard.indexOf("timeText(bus.predicted)");
const cdAt = stopCard.indexOf("countdownText(bus.predicted, now)");
const destAt = stopCard.indexOf("data.heads[bus.head]");
assert.ok(timeAt >= 0 && cdAt > timeAt && destAt > cdAt,
  "バス停カードの行が 時刻→あと○分→行き先 の順になっていない");
assert.equal(stopCard.split("data.heads[bus.head]").length - 1, 1,
  "バス停カードで行き先が複数回出ている");

// --- 3. バス停名：ピルの枠なし・大きな地の文 ---
const titleRule = css.match(/#usual-stops \.usual-title\s*\{[^}]*\}/)?.[0] ?? "";
assert.ok(titleRule.includes("border: 0"), "バス停名にピルの枠が残っている");
assert.ok(titleRule.includes("background: none"), "バス停名にボタンの地が残っている");
assert.ok(titleRule.includes("box-shadow: none"), "バス停名にボタンの影が残っている");
assert.ok(titleRule.includes("font-size: 1.55rem"), "バス停名が大きく（1.55rem）なっていない");
assert.ok(titleRule.includes("font-weight: 800"), "バス停名が太く（800）なっていない");

console.log("test-usualcard: ok");
