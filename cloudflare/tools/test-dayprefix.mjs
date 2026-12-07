// タイムラインの日付の印（「翌日」）の出し方の単体テスト。
// 同じ旅程の行が並ぶ表示では、印は日が前の行から変わる行にだけ付く
// （毎行付くとノイズになる。本人の指摘 2026-12-07）。判定そのもの
// （実際の暦日が今日より後か）は従来の dayPrefixOf のまま。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const routeJs = await readFile(new URL("../public/js/route.js", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

const factory = new Function(
  "const jst = 9 * 3600;\nconst daySeconds = 86400;\n" +
  `${sliceFunction("dayPrefixOf")}\n${sliceFunction("dayPrefixSequence")}\n` +
  "return { dayPrefixOf, dayPrefixSequence };",
);
const { dayPrefixOf, dayPrefixSequence } = factory();

// 2026-01-01 09:00 JST を「いま」とする。
const now = Date.UTC(2026, 0, 1, 0, 0, 0) / 1000;
const jst = 9 * 3600;
const daySeconds = 86400;
const base = Math.floor((now + jst) / daySeconds) * daySeconds - jst; // 今日の JST 0時
const at = (dayOffset, h, m) => base + dayOffset * daySeconds + h * 3600 + m * 60;

function prefixes(times, baseNow = now) {
  const next = dayPrefixSequence(baseNow);
  return times.map(t => next(t));
}

// --- dayPrefixOf 自体の判定は従来どおり ---
assert.equal(dayPrefixOf(at(0, 10, 0), now), "", "当日の便には印なし");
assert.equal(dayPrefixOf(at(1, 8, 13), now), "翌日 ", "翌日の便には印");

// --- 当日の便：どの行にも印は付かない ---
assert.deepEqual(
  prefixes([at(0, 10, 0), at(0, 10, 5), at(0, 10, 30)]),
  ["", "", ""],
  "当日便では全行印なし",
);

// --- 翌日の便：最初の行だけに印が付く ---
assert.deepEqual(
  prefixes([at(1, 8, 13), at(1, 8, 14), at(1, 8, 15), at(1, 8, 36)]),
  ["翌日 ", "", "", ""],
  "翌日の便は乗車行だけに印",
);

// --- 日をまたぐ便：またぎ目の行だけに印が付く ---
assert.deepEqual(
  prefixes([at(0, 23, 50), at(0, 23, 58), at(1, 0, 5), at(1, 0, 20)]),
  ["", "", "翌日 ", ""],
  "日またぎは変わり目の行だけに印",
);

// --- 並びの途中で状態は独立している（描画ごとに作り直す） ---
{
  const a = dayPrefixSequence(now);
  const b = dayPrefixSequence(now);
  assert.equal(a(at(1, 8, 0)), "翌日 ");
  assert.equal(b(at(1, 8, 0)), "翌日 ", "別の並びでは改めて最初の行に印");
  assert.equal(a(at(1, 8, 10)), "");
}

// --- 描画側の配線：タイムライン3か所が dayPrefixSequence を使う ---
assert.equal(
  (routeJs.match(/dayPrefixSequence\(now\)/g) ?? []).length, 3,
  "案内・全体時刻表・共有文の3か所が dayPrefixSequence(now) を使う",
);
assert.ok(!routeJs.includes("dayPrefixOf(step.time"), "案内の行描画に dayPrefixOf の直呼びが残っている");
assert.ok(!routeJs.includes("dayPrefixOf(row.time"), "全体時刻表の行描画に dayPrefixOf の直呼びが残っている");

console.log("test-dayprefix: OK");
