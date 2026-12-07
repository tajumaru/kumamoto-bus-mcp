// 家族が用意する画面：閉じた後に用意する側の入力が残らないことの
// 固定テスト（本人の実機指摘 2026-12-08「閉じた後に情報が残るのは
// うざい」）。開く時・閉じる時に resetFamilyForm で全消しし、リンク
// 作成後も clearFamilyInputs で入力だけを消す（リンク自体は閉じる
// までコピー・送信に使う）。受け取り側の保存（localStorage の
// 行き先ボタン・自宅のバス停）には触れないことも固定する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const simpleJs = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");

function sliceFunction(name) {
  let start = simpleJs.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  if (simpleJs.slice(start - 6, start) === "async ") start -= 6;
  return simpleJs.slice(start, simpleJs.indexOf("\n}\n", start) + 3);
}

// --- 配線の固定（文字列） ---
assert.ok(simpleJs.includes('$("family-close").addEventListener("click", () => {\n  $("family-modal").hidden = true;\n  unlockBodyScroll();\n  resetFamilyForm();\n});'),
  "閉じるボタンでモーダルを閉じ、背景の固定を解き、入力をリセットしていない");
{
  const open = sliceFunction("openFamilyModal");
  assert.ok(open.includes("resetFamilyForm();"), "開く時にリセットしていない");
  assert.ok(open.indexOf("resetFamilyForm();") < open.indexOf('$("family-modal").hidden = false'),
    "リセットはモーダル表示より前に行う");
}
{
  const makeLink = simpleJs.slice(simpleJs.indexOf('$("family-make-link")'));
  const boxAt = makeLink.indexOf('$("family-link-box").hidden = false;');
  const clearAt = makeLink.indexOf("clearFamilyInputs();");
  assert.ok(boxAt >= 0 && clearAt > boxAt, "リンク作成後に入力を消していない");
}
// リセット側は受け取り側の保存に触れない。
for (const name of ["clearFamilyInputs", "resetFamilyForm"]) {
  const body = sliceFunction(name);
  assert.ok(!body.includes("localStorage"), `${name} が localStorage に触れている`);
  assert.ok(!body.includes("saveSimpleDests") && !body.includes("saveSimpleHomeStop"),
    `${name} が受け取り側の保存を消している`);
}

// --- 実挙動の固定（関数を切り出してスタブ DOM で回す） ---
function makeHarness() {
  const els = new Map();
  const el = () => ({
    value: "残っていた検索語",
    textContent: "残っていた文",
    hidden: false,
    href: "https://line.me/R/msg/text/?old",
    children: 1,
    replaceChildren() { this.children = 0; },
  });
  const $ = id => {
    if (!els.has(id)) els.set(id, el());
    return els.get(id);
  };
  const renders = [];
  const factory = new Function(
    "$",
    "renderFamilyResults", "renderFamilyPicked", "renderFamilyHome",
    "let familyPicked = [{ name: '市民体育館前', lat: 32.8, lon: 130.7, label: '体育館へ行く' }];\n" +
    "let familyResults = [{ name: '候補', lat: 32.8, lon: 130.7 }];\n" +
    "let familyLinkUrl = 'https://norukuma.com/#d=old';\n" +
    "let familyHomeStop = { name: '保田窪', lat: 32.81, lon: 130.75 };\n" +
    "let familyHomeResults = [{ name: '保田窪', lat: 32.81, lon: 130.75 }];\n" +
    "let familyHomeSearched = true;\n" +
    "let familyBoardResults = [{ name: '桜町バスターミナル', lat: 32.8, lon: 130.7 }];\n" +
    "let familyBoardIndex = 0;\n" +
    sliceFunction("clearFamilyInputs") +
    sliceFunction("resetFamilyForm") +
    "return { clearFamilyInputs, resetFamilyForm, state: () => ({ familyPicked, familyResults, familyLinkUrl, familyHomeStop, familyHomeResults, familyHomeSearched, familyBoardResults, familyBoardIndex }) };",
  );
  const api = factory(
    $,
    () => renders.push("results"),
    () => renders.push("picked"),
    () => renders.push("home"),
  );
  return { api, $, renders };
}

{
  const { api, $, renders } = makeHarness();
  api.resetFamilyForm();
  const s = api.state();
  assert.deepEqual(s.familyPicked, [], "行き先が残っている");
  assert.deepEqual(s.familyResults, [], "検索結果が残っている");
  assert.equal(s.familyLinkUrl, "", "作ったリンクが残っている");
  assert.equal(s.familyHomeStop, null, "自宅のバス停が残っている");
  assert.deepEqual(s.familyHomeResults, [], "自宅の検索結果が残っている");
  assert.equal(s.familyHomeSearched, false, "自宅の検索済み印が残っている");
  assert.deepEqual(s.familyBoardResults, [], "乗るバス停の検索結果が残っている");
  assert.equal(s.familyBoardIndex, -1, "乗るバス停の対象印が残っている");
  assert.equal($("family-query").value, "", "行き先の検索語が残っている");
  assert.equal($("family-status").hidden, true, "状態文が出たままになっている");
  assert.equal($("family-status").textContent, "", "状態文が残っている");
  assert.equal($("family-names").children, 0, "ボタン名の欄が残っている");
  assert.equal($("family-link-box").hidden, true, "リンクの箱が出たままになっている");
  assert.equal($("family-copy-status").hidden, true, "コピーの状態文が出たままになっている");
  assert.ok(renders.includes("results") && renders.includes("picked") && renders.includes("home"),
    "ステップ1の欄を空で描き直していない");
}

{
  // リンク作成後の clearFamilyInputs：入力は消えるが、リンクは
  // 閉じるまでコピー・送信に使うので残る。
  const { api } = makeHarness();
  api.clearFamilyInputs();
  const s = api.state();
  assert.deepEqual(s.familyPicked, [], "リンク作成後も行き先が残っている");
  assert.equal(s.familyHomeStop, null, "リンク作成後も自宅のバス停が残っている");
  assert.equal(s.familyLinkUrl, "https://norukuma.com/#d=old", "リンク作成直後にリンクまで消えている");
}

console.log("test-familyreset: OK（閉じた後に用意する側の入力が残らないことを確認）");
