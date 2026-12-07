// 翌日の始発の出しすぎ対策のテスト。
// 発車一覧の翌日分は最初の5本だけ出し、残りは畳む（夜に今日の便が
// 終わると翌日の始発が枠いっぱいに並ぶ。本人の指摘 2026-12-07）。
// 今日の分の並びと本数は変えない。「本日の始発」のまとまりは
// 今日の分なので畳みの対象にしない。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const departuresJs = await readFile(new URL("../public/js/departures.js", import.meta.url), "utf8");
const style = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

const limitDecl = departuresJs.match(/const nextDayCardLimit = \d+;/);
assert.ok(limitDecl, "翌日分の上限の定数が無い");

const factory = new Function(
  `${limitDecl[0]}\n${sliceFunction("nextDayFoldFlags")}\n` +
  "return { nextDayFoldFlags, nextDayCardLimit };",
);
const { nextDayFoldFlags, nextDayCardLimit } = factory();
assert.equal(nextDayCardLimit, 5, "翌日分の初期表示は5本");

// 2026-01-01 の JST 0時を境界（翌日分はこれ以後）とする。
const boundary = 1767193200 + 86400;
const todaySet = count => Array.from({ length: count }, (_, i) => ({ scheduled: boundary - (count - i) * 600 }));
const nextSet = count => Array.from({ length: count }, (_, i) => ({ scheduled: boundary + i * 600 }));

// --- 今日の分だけ：何も畳まない（通常時の並びと本数は不変） ---
assert.deepEqual(
  nextDayFoldFlags(todaySet(16), boundary),
  Array(16).fill(false),
  "今日の分は16本でも畳まない",
);

// --- 翌日分だけ（夜の状態）：最初の5本だけ出し、残りは畳む ---
assert.deepEqual(
  nextDayFoldFlags(nextSet(16), boundary),
  [...Array(5).fill(false), ...Array(11).fill(true)],
  "翌日分は5本を超えた分を畳む",
);

// --- 翌日分がちょうど5本：畳まない ---
assert.deepEqual(
  nextDayFoldFlags(nextSet(5), boundary),
  Array(5).fill(false),
  "翌日分が上限ちょうどなら畳まない",
);

// --- 混在：今日10本＋翌日6本。畳むのは翌日の6本目だけ ---
assert.deepEqual(
  nextDayFoldFlags([...todaySet(10), ...nextSet(6)], boundary),
  [...Array(15).fill(false), true],
  "混在時は翌日分の超過分だけ畳む（今日の分は数に入れない）",
);

// --- 境界ちょうどの発車は翌日分として数える（見出しの判定と同じ） ---
assert.deepEqual(
  nextDayFoldFlags([{ scheduled: boundary - 1 }, ...nextSet(5), { scheduled: boundary }], boundary),
  [false, false, false, false, false, false, true],
  "境界以後の発車が翌日分（境界ちょうども含む）",
);

// --- 描画側の配線：判定を使い、畳んだカードと開くボタンを出す ---
assert.match(departuresJs, /nextDayFoldFlags\(shown, midnight \+ daySeconds\)/,
  "描画が翌日分の畳み判定を使っていない");
assert.match(departuresJs, /classList\.add\("nextday-folded"\)/,
  "畳むカードへのクラス付けが無い");
assert.match(departuresJs, /翌日の便をもっと見る（あと\$\{foldedCards\.length\}本）/,
  "開くボタンの文言（本数つき）が無い");
assert.match(departuresJs, /"翌日の便を畳む △"/, "畳み直す文言が無い");
assert.match(departuresJs, /more\.setAttribute\("aria-expanded"/,
  "開くボタンの aria-expanded が無い");

// --- CSS：畳んだカードは隠れ、開くボタンは既存の畳みと同じ破線ピル ---
assert.match(style, /\.bus\.nextday-folded \{ display: none; \}/,
  "畳んだカードを隠す CSS が無い");
assert.match(style, /button\.nextday-more \{[^}]*border: 1\.5px dashed/,
  "開くボタンの破線スタイルが無い");

console.log("test-nextdayfold: ok");
