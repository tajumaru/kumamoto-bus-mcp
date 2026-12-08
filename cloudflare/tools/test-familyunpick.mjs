// 家族が用意する画面：2点の固定テスト（本人の指摘・要望 2026-12-08）。
// 1) 検索結果の「入ってます」ピルを押すと解除できる（今までは
//    下の「ボタンに入れた行き先」まで行って✕を押すしかなかった）。
//    解除は即時で、ピルは「＋ 入れる」に戻る。下の一覧・「つぎへ」の
//    有効条件は renderFamilyPicked の再描画で連動する。
// 2) バス停候補リスト（.family-board-results）の間延び対策：
//    行は1行のコンパクトな形（44px確保）、リスト全体は高さ上限＋
//    リスト内スクロール。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const simpleJs = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
const styleCss = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = simpleJs.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return simpleJs.slice(start, simpleJs.indexOf("\n}\n", start) + 3);
}

// --- 1) 「入ってます」ピルの解除（実挙動） ---
function makeNode(tag, text, cls) {
  const node = {
    tag, textContent: text ?? "", children: [], listeners: {}, attrs: {},
    classes: new Set(cls ? [cls] : []),
    disabled: false, hidden: false, type: "",
    append(...kids) { node.children.push(...kids); },
    replaceChildren() { node.children = []; },
    addEventListener(type, fn) { node.listeners[type] = fn; },
    setAttribute(k, v) { node.attrs[k] = v; },
    click() { node.listeners.click?.(); },
  };
  node.classList = {
    add(c) { node.classes.add(c); },
    contains(c) { return node.classes.has(c); },
  };
  return node;
}

function makeHarness() {
  const box = makeNode("div");
  const status = makeNode("p");
  const $ = id => (id === "family-results" ? box : status);
  const elementStub = (tag, text, cls) => makeNode(tag, text, cls);
  const distanceMeters = (lat, lon, p) => {
    const dy = (Number(p.lat) - lat) * 111320;
    const dx = (Number(p.lon) - lon) * 111320 * Math.cos((lat * Math.PI) / 180);
    return Math.hypot(dx, dy);
  };
  let pickedRenderCount = 0;
  const factory = new Function(
    "$", "element", "distanceMeters", "placeLabelOf", "nearestStopNameWide",
    "SIMPLE_DESTS_MAX", "renderFamilyPicked",
    "let familyPicked = [];\nlet familyResults = [];\nlet familyResultsOpen = false;\n" +
    "const familyResultLimit = 5;\nconst data = null;\n" +
    sliceFunction("familySamePlace") +
    sliceFunction("familyPickedIndex") +
    sliceFunction("renderFamilyResults") +
    "return { renderFamilyResults, setResults(r) { familyResults = r; }, " +
    "pickedCount() { return familyPicked.length; } };",
  );
  const api = factory(
    $, elementStub, distanceMeters,
    place => place.name || "", () => null, 3,
    () => { pickedRenderCount += 1; },
  );
  return { api, box, pickedRenderCount: () => pickedRenderCount };
}

{
  const { api, box, pickedRenderCount } = makeHarness();
  const place = { name: "市民体育館前", lat: 32.81, lon: 130.76 };
  api.setResults([place]);
  api.renderFamilyResults();
  const buttonOf = () => box.children[0].children[1];

  let btn = buttonOf();
  assert.equal(btn.textContent, "＋ 入れる", "未追加の候補は「＋ 入れる」");
  assert.equal(btn.disabled, false, "「＋ 入れる」は押せる");

  btn.click();
  assert.equal(api.pickedCount(), 1, "押すと行き先に入る");
  assert.ok(pickedRenderCount() >= 1, "下の一覧も描き直される");

  btn = buttonOf();
  assert.equal(btn.textContent, "入ってます\n押すと外す", "追加済みは押すと外せることを示す");
  assert.equal(btn.disabled, false, "「入ってます」も押せる（解除できる）");
  assert.ok(btn.classes.has("family-add-picked"), "追加済みの見た目の印が付く");
  assert.ok((btn.attrs["aria-label"] || "").includes("外す"), "解除の意味が aria-label にある");

  btn.click();
  assert.equal(api.pickedCount(), 0, "「入ってます」を押すと解除される");
  btn = buttonOf();
  assert.equal(btn.textContent, "＋ 入れる", "解除後は「＋ 入れる」に戻る");
}

// --- 配線の固定（文字列） ---
assert.ok(!simpleJs.includes("btn.disabled = picked"),
  "「入ってます」ピルが無効化されたままになっている");
assert.ok(styleCss.includes(".family-add-btn.family-add-picked"),
  "追加済みピルの見た目（弱い色）が style.css に無い");

// --- 2) バス停候補リストの間延び対策（文字列） ---
{
  const resultsRule = styleCss.match(/\.family-board-results \{[^}]*\}/)?.[0] ?? "";
  assert.ok(resultsRule.includes("max-height: 16rem"), "候補リストに高さ上限が無い");
  assert.ok(resultsRule.includes("overflow-y: auto"), "候補リストが内側でスクロールしない");
  const btnRule = styleCss.match(/\.family-board-result-btn \{[^}]*\}/)?.[0] ?? "";
  assert.ok(btnRule.includes("min-height: 2.75rem"), "候補の行のタップ領域（44px）が保たれていない");
  assert.ok(btnRule.includes("white-space: nowrap"), "候補の行が1行に収まらない");
  assert.ok(btnRule.includes("text-overflow: ellipsis"), "長いバス停名が1行で省略されない");
}

console.log("test-familyunpick: OK（「入ってます」を押すと解除・候補リストはコンパクト＋高さ上限）");
