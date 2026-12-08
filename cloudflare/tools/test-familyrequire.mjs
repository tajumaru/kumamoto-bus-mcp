// 家族が用意する画面：行き先必須化の固定テスト（本人の決定
// 2026-12-08「行き先がないと次へは押せない。自宅だけ渡すのはなし」）。
// - 「つぎへ」は行き先が1件以上ある時だけ押せる（自宅のバス停が
//   入っていても、行き先0件なら押せない）
// - リンク作成も行き先0件では止まる
// - 「自宅だけを渡す」使い方（v231 で入れた仕様）は廃止。②自宅の
//   バス停は、行き先リンクへの任意の付け足しとして残る
// 受け取り側（自宅だけの旧リンクの取り込み）は従来どおりで、
// test-simpledests 側で固定している。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const simpleJs = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = simpleJs.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return simpleJs.slice(start, simpleJs.indexOf("\n}\n", start) + 3);
}

// --- 「つぎへ」の有効・無効（実挙動） ---
// renderFamilyPicked を切り出し、スタブ DOM で disabled を見る。
// 自宅のバス停は条件に混ぜない。
function makePickedHarness() {
  const toNames = { disabled: false };
  const box = { replaceChildren() {}, append() {} };
  const $ = id => (id === "family-to-names" ? toNames : box);
  const elementStub = () => ({ append() {} });
  const factory = new Function(
    "$", "element", "familyRemoveButton", "renderFamilyResults", "SIMPLE_DESTS_MAX",
    "let familyPicked = [];\nlet familyHomeStop = null;\n" +
    sliceFunction("renderFamilyPicked") +
    "return { renderFamilyPicked, setPicked(p) { familyPicked = p; }, setHome(s) { familyHomeStop = s; } };",
  );
  const api = factory($, elementStub, () => ({}), () => {}, 3);
  return { api, toNames };
}
{
  const { api, toNames } = makePickedHarness();
  const home = { name: "保田窪", lat: 32.81, lon: 130.75 };
  const dest = { name: "市民体育館前", lat: 32.81, lon: 130.76 };
  api.setHome(home);
  api.setPicked([]);
  api.renderFamilyPicked();
  assert.equal(toNames.disabled, true,
    "自宅のバス停が入っていても、行き先0件なら「つぎへ」は押せない");
  api.setPicked([dest]);
  api.renderFamilyPicked();
  assert.equal(toNames.disabled, false, "行き先が1件あれば「つぎへ」が押せる");
  api.setHome(null);
  api.setPicked([]);
  api.renderFamilyPicked();
  assert.equal(toNames.disabled, true, "行き先0件なら「つぎへ」は押せない");
}

// --- 配線の固定（文字列） ---
assert.ok(!simpleJs.includes("!familyPicked.length && !familyHomeStop"),
  "「つぎへ」の条件に自宅のバス停が残っている");
{
  const handler = simpleJs.slice(simpleJs.indexOf('$("family-to-names").addEventListener'));
  assert.ok(handler.slice(0, 200).includes("if (!familyPicked.length) return;"),
    "「つぎへ」のクリック側ガードが行き先だけを見ていない");
}
{
  const handler = simpleJs.slice(simpleJs.indexOf('$("family-prepare-handoff").addEventListener'));
  assert.ok(handler.slice(0, 400).includes("if (!familyPicked.length) return;"),
    "リンク作成が行き先0件で止まらない");
}

// --- 廃止した文言が残っていない ---
for (const gone of [
  "自宅のバス停だけを送ります",
  "自宅のバス停だけの時は",
  "自宅のバス停を用意しました",
]) {
  assert.ok(!simpleJs.includes(gone), `simple.js に廃止した文言「${gone}」が残っている`);
}
assert.ok(!pageHtml.includes("行き先がなくても、自宅のバス停だけを渡せます"),
  "②の説明文に「自宅だけを渡せる」趣旨が残っている");
assert.ok(pageHtml.includes("決めておくと、行き先と一緒に渡せます。受け取った側のホームの一番上に、大きなボタンで出ます。"),
  "②の説明文が、行き先と一緒に渡せる任意項目の文言になっていない");
// ②の見出し（任意の付け足し）は残る。
assert.ok(pageHtml.includes("② 自宅のバス停（任意）"), "②の見出しが消えている");

console.log("test-familyrequire: OK（行き先がないと次へは押せない・自宅だけ渡すは廃止）");
