// バス詳細の経由リスト「通過済みを畳む」のテスト。
// バスがもう過ぎた区間（今ここより前。今ここが無い便では乗る停留所
// より前）を「通過済み ○停留所」の1行に畳み、タップで広げられる。
// 対象が0〜1停の時は畳まず全部出す。広げた／畳んだ状態は、その便を
// 見ている間は RT 再描画でも保たれる。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const detailJs = await readFile(new URL("../public/js/detail.js", import.meta.url), "utf8");
const style = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

// 畳みの状態＋判定関数＋トグルのブロックを丸ごと切り出して評価する。
function foldBlock() {
  const start = html.indexOf("let routeFoldKey");
  assert.ok(start >= 0, "routeFoldKey の状態が無い");
  const toggleAt = html.indexOf("function toggleRouteFold", start);
  assert.ok(toggleAt >= 0, "toggleRouteFold が無い");
  return html.slice(start, html.indexOf("\n}\n", toggleAt) + 3);
}
function makeFold(updateDetails) {
  const factory = new Function("updateDetails",
    foldBlock() + "\nreturn { routeFoldBoundary, routeFoldPlan, toggleRouteFold,"
    + " expanded: () => routeFoldExpanded };");
  return factory(updateDetails);
}

// --- 畳む区間の終端: 今ここ優先、無ければ乗る停留所 ---
{
  const { routeFoldBoundary } = makeFold(() => {});
  assert.equal(routeFoldBoundary(12, 14), 12, "今ここがあればその位置まで");
  assert.equal(routeFoldBoundary(0, 14), 0, "今ここが始発なら畳む区間なし");
  assert.equal(routeFoldBoundary(-1, 14), 14, "今ここが無ければ乗る停留所まで");
  assert.equal(routeFoldBoundary(-1, 0), 0, "乗る停留所が始発なら畳む区間なし");
}

// --- 畳む件数と畳むかどうか: 0〜1停は畳まない ---
{
  const { routeFoldPlan } = makeFold(() => {});
  assert.deepEqual(routeFoldPlan(34, 0), { count: 0, fold: false }, "対象0停は畳まない");
  assert.deepEqual(routeFoldPlan(34, 1), { count: 1, fold: false }, "対象1停は畳まない");
  assert.deepEqual(routeFoldPlan(34, 2), { count: 2, fold: true }, "対象2停から畳む");
  assert.deepEqual(routeFoldPlan(34, 12), { count: 12, fold: true }, "対象12停は畳む");
  assert.deepEqual(routeFoldPlan(5, 12), { count: 5, fold: true }, "終端が便の長さを超えたら丸める");
  assert.deepEqual(routeFoldPlan(34, -1), { count: 0, fold: false }, "負の終端は0に丸める");
}

// --- トグル: 状態が反転し、そのたびに再描画される（状態保持の要） ---
{
  let renders = 0;
  const fold = makeFold(() => { renders++; });
  assert.equal(fold.expanded(), false, "初期状態は畳んでいる");
  fold.toggleRouteFold();
  assert.equal(fold.expanded(), true, "タップで広がる");
  assert.equal(renders, 1, "トグルで再描画される");
  fold.toggleRouteFold();
  assert.equal(fold.expanded(), false, "もう一度タップで畳める");
  assert.equal(renders, 2, "畳む時も再描画される");
}

// --- 配線: updateDetails が畳み行を出し、畳んだ行を飛ばし、便ごとに状態を戻す ---
{
  const start = detailJs.indexOf("function updateDetails");
  const body = detailJs.slice(start, detailJs.indexOf("\n}\n", start));
  assert.ok(body.includes("routeFoldPlan(calls.length, routeFoldBoundary(at, activeBus.position))"),
    "updateDetails が畳み計画を立てていない");
  assert.ok(body.includes("通過済み ${foldPlan.count}停留所"), "畳み行の文言が無い");
  assert.ok(body.includes("routeFoldExpanded ? \"‹\" : \"›\""), "畳み行の開閉マークが無い");
  assert.ok(body.includes("if (foldPlan.fold && !routeFoldExpanded && position < foldPlan.count) continue;"),
    "畳んでいる時に畳んだ行を飛ばしていない");
  assert.ok(body.includes("routeFoldKey !== foldKey"), "便が替わったら状態を戻していない");
  assert.ok(body.includes("routeFoldExpanded = false;"), "便が替わったら畳んだ状態に戻していない");
  // aria-pressed を付けると全体の濃色スタイルが効くので付けない。
  const buttonLine = body.split("\n").find(line => line.includes("button(`通過済み"));
  assert.ok(buttonLine && !buttonLine.includes("routeFoldExpanded"), "畳み行に aria-pressed を渡している");
  assert.ok(body.includes('setAttribute("aria-expanded", String(routeFoldExpanded))'),
    "畳み行に aria-expanded が無い");
}

// --- 見た目: 畳み行は破線枠で、タイムラインの縦線は引かない ---
{
  const foldRule = style.indexOf(".route-fold {");
  assert.ok(foldRule >= 0, ".route-fold のルールが無い");
  const foldBody = style.slice(style.indexOf("{", foldRule) + 1, style.indexOf("}", foldRule));
  assert.ok(foldBody.includes("dashed"), "畳み行が破線枠になっていない");
  assert.ok(style.includes(".route-list li.fold-row::before { content: none; }"),
    "畳み行に縦線を引かない指定が無い");
}

console.log("test-routefold: ok");
