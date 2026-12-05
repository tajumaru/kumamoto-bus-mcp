// バス詳細の経由リストに「乗ってから約○分」を出す回帰テスト。
// 仕様：乗る停留所（ここから乗車）より後ろの各停に、停名の下へ
// 小さく「乗ってから約○分」。数え方は乗車バス停の予測時刻から
// その停の予測時刻までの差（遅れ込みの予測同士で引く）。乗車バス停
// 自体と、それより前には付けない。60分以上は durationText の形。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

// --- rideTimeLabel：予測同士の差で文言を作る ---
const factory = new Function(
  sliceFunction("durationText") + "\n" + sliceFunction("rideTimeLabel") +
  "\nreturn { rideTimeLabel };");
const { rideTimeLabel } = factory();

const base = 7 * 3600 + 5 * 60; // 乗車バス停の予測時刻（7:05）
assert.equal(rideTimeLabel(base, base + 4 * 60), "乗ってから約4分",
  "予測時刻の差がそのまま乗車時間になる");
assert.equal(rideTimeLabel(base, base + 9 * 60), "乗ってから約9分");
// 遅れ込み：乗車・降車の両方の予測に同じ遅れ（+5分）が乗っても、
// 差は時刻表どおりの乗車時間のまま。
assert.equal(rideTimeLabel(base + 300, base + 300 + 9 * 60), "乗ってから約9分",
  "遅れは予測同士で相殺され、乗っている時間だけが残る");
// 遅れが区間内で広がった分は差に表れる（予測同士で引くため）。
assert.equal(rideTimeLabel(base + 300, base + 600 + 9 * 60), "乗ってから約14分",
  "区間内で広がった遅れは乗車時間に含まれる");
// 60分以上は durationText の形（約1時間／約1時間○分）。
assert.equal(rideTimeLabel(base, base + 60 * 60), "乗ってから約1時間",
  "60分ちょうどは「約1時間」");
assert.equal(rideTimeLabel(base, base + 65 * 60), "乗ってから約1時間5分",
  "65分は「約1時間5分」");

// --- 画面側の配線（ソースレベルの回帰チェック） ---
assert.match(html, /const boardingCall = estimate\(activeBus, activeBus\.position, false, live\);/,
  "起点は乗車バス停の予測時刻（estimate の predicted）");
assert.match(html, /if \(position > activeBus\.position\) \{\s*\n\s*main\.append\(element\("span", rideTimeLabel\(boardingCall\.predicted, call\.predicted\), "tl-ride"\)\);/,
  "乗車バス停より後ろの停にだけ ride ラベルを付ける（自停・前には付けない）");

// かんたんモードの経由リストは対象外（simple.js に持ち込まない）。
const simpleJs = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
assert.ok(!simpleJs.includes("rideTimeLabel") && !simpleJs.includes("tl-ride"),
  "かんたんモードの経由リストには持ち込まない");

// 見た目：停名の下に回り込む、小さく薄い文字。
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
assert.match(css, /\.tl-ride \{ flex: 0 0 100%; font-size: \.78rem; color: var\(--muted\); \}/,
  ".tl-ride は下段に回る小さく薄い文字");

console.log("test-ridetime OK");
