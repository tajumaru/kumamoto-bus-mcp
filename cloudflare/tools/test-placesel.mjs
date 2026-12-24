// 行き先候補の「選択中」表示のテスト。実機報告：候補を選ぶとベージュの
// ハイライトが付くが、別の場所をタップすると消えて、どれを選んでいる
// か分からなくなる。正体は :hover の残像（タップで付いて、別のタップ
// で外れる）で、選択状態そのものは保持されていなかった。ここでは、
// 選択をクラス（is-selected）で保持する配線と、その見た目のルールが
// あることを検証する（ブラウザ実操作の再現は別途実施済み）。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 本体スクリプトは public/js/ へ分割済み。検査対象は index.html と、
// <script src> の読み込み順に連結した JS 全文とする（他のテストと同方式）。
const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

// --- 選択中マークを付ける側 ---
const mark = sliceFunction("markSelectedPlace");
assert.ok(mark.includes('classList.add("is-selected")'), "選択中クラスを付けていない");
assert.ok(mark.includes('setAttribute("aria-pressed", "true")'), "選択中の aria-pressed を付けていない");

// 候補ボタンのクリックは、showNearby の後に自分のマークを付け直す
// （showNearby 側で前回のマークが落ちるため、この順序で常に1つだけ）。
const itemAt = html.indexOf("const item = button(parts.main,");
assert.ok(itemAt >= 0, "行き先候補ボタンの生成が無い");
const itemHandler = html.slice(itemAt, itemAt + 200);
const showAt = itemHandler.indexOf("showNearby(place)");
const markAt = itemHandler.indexOf("markSelectedPlace(item)");
assert.ok(showAt >= 0 && markAt > showAt, "候補クリックで showNearby→マーク付け直しの順になっていない");

// --- 前回のマークを落とす側 ---
const show = sliceFunction("showNearby");
assert.ok(show.includes('querySelectorAll("button.is-selected")'), "showNearby が前回の選択中マークを探していない");
assert.ok(show.includes('classList.remove("is-selected")'), "showNearby が前回の選択中マークを落としていない");
assert.ok(show.includes('setAttribute("aria-pressed", "false")'), "showNearby が前回の aria-pressed を戻していない");

// --- 見た目：選択中はベージュ（--hover）を保持するルール ---
const rule = css.match(/#places button\.is-selected \{([^}]*)\}/);
assert.ok(rule, "#places button.is-selected のスタイルが無い");
assert.ok(rule[1].includes("background: var(--hover)"), "選択中の背景がベージュ（--hover）でない");
assert.ok(rule[1].includes("border-color: var(--accent)"), "選択中に金の枠が無い");

// 行き先・施設、近くのバス停、出発地は短い名前でも行いっぱいに広げる。
const candidates = css.match(/#places button, #nearby button, #route-origin-results button \{([^}]*)\}/);
assert.ok(candidates, "行き方検索の候補ボタンの共通スタイルが無い");
assert.match(candidates[1], /(?:^|;)\s*width:\s*100%;/, "候補ボタンが全幅でない");

console.log("test-placesel: OK（選択中マークの保持・付け替え・見た目）");
