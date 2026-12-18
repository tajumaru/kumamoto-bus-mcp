// 行全体で追加し、一覧の×で外す。追加済みの候補は重複追加できない。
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

// --- 1) 追加と解除（実挙動） ---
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
  const nodes = {};
  const $ = id => (id === "family-results" ? box : nodes[id] ??= makeNode("div"));
  const elementStub = (tag, text, cls) => makeNode(tag, text, cls);
  const distanceMeters = (lat, lon, p) => {
    const dy = (Number(p.lat) - lat) * 111320;
    const dx = (Number(p.lon) - lon) * 111320 * Math.cos((lat * Math.PI) / 180);
    return Math.hypot(dx, dy);
  };

  const factory = new Function(
    "$", "element", "distanceMeters", "placeLabelOf", "nearestStopNameWide",
    "SIMPLE_DESTS_MAX", "familyRemoveButton",
    "let familyPicked = [];\nlet familyResults = [];\nlet familyResultsOpen = false;\n" +
    "const familyResultLimit = 5;\nconst data = null;\n" +
    sliceFunction("familySamePlace") +
    sliceFunction("familyPickedIndex") +
    "const familySearchGuard = { invalidate() {} };"+
    sliceFunction("renderFamilyPicked") +
    sliceFunction("renderFamilyResults") +
    "return { renderFamilyResults, setResults(r) { familyResults = r; }, " +
    "pickedCount() { return familyPicked.length; } };",
  );
  const api = factory(
    $, elementStub, distanceMeters,
    place => place.name || "", () => null, 3,
    (label, click) => ({ label, click }),
  );
  return { api, box, nodes };
}

{
  const { api, box, nodes } = makeHarness();
  const place = { name: "市民体育館前", lat: 32.81, lon: 130.76 };
  api.setResults([place]);
  api.renderFamilyResults();
  const row = box.children[0];
  assert.equal(row.tag, "button");
  assert.equal(row.disabled, false);
  row.click();
  assert.equal(api.pickedCount(), 1);
  assert.equal(box.children.length, 0);
  assert.equal(nodes["family-search"].hidden, true);
  assert.equal(nodes["family-to-names"].disabled, false);
  api.setResults([place]);
  api.renderFamilyResults();
  const picked = box.children[0];
  assert.ok(picked.classes.has("family-add-picked"));
  assert.equal(picked.children[1].textContent, "追加済み");
  assert.equal(picked.disabled, true);
  picked.click();
  assert.equal(api.pickedCount(), 1);
  const remove = nodes["family-picked"].children[0].children[2];
  assert.match(remove.label, /外す/);
  remove.click();
  assert.equal(api.pickedCount(), 0);
  assert.equal(box.children[0].disabled, false);
  assert.equal(nodes["family-to-names"].disabled, true);
  assert.equal(nodes["family-search"].hidden, false);
}
assert.ok(styleCss.includes(".family-result.family-add-picked"));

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

console.log("test-familyunpick: OK（行全体で追加・一覧の×で解除・候補リストはコンパクト＋高さ上限）");
