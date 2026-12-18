// 「いつものバス停」の編集（自動学習分の手動並べ替え・削除）のテスト。
// 手動順（usualOrder）は自動学習の頻度順より優先され、recordUsual が
// 頻度で並べ替えても表示順は変わらない。新しく表示入りしたバス停は
// 手動順の後ろに付く。編集モードの操作（上へ・下へ・消す）が正しく
// 配線されていることも、実物の関数を切り出して固定する。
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

// --- 配線の固定（ソース） ---
const renderUsual = sliceFunction("renderUsual");
assert.ok(renderUsual.includes("orderedUsualStops()"),
  "renderUsual の自動学習分は手動順を反映する orderedUsualStops を使う");
assert.ok(renderUsual.includes("usualEditControls(learnedNames, index)"),
  "編集モードでは自動学習カードに usualEditControls が付く");
assert.ok(renderUsual.includes('favOrderEditing ? "完了" : "編集"'),
  "見出し横のボタンは「編集」/「完了」の切り替え");
assert.ok(pageHtml.includes('id="fav-order-toggle" hidden>編集<'),
  "index.html 側の初期ラベルも「編集」");
const removeUsualSrc = sliceFunction("removeUsual");
assert.ok(removeUsualSrc.includes("usualOrder = usualOrder.filter(") && removeUsualSrc.includes("saveUsualOrder();"),
  "削除時は手動順からも名前を落とす");
assert.ok(removeUsualSrc.includes("hideUsual(name);"),
  "学習カードの削除では、自動学習で再び出さないよう削除の記録を残す");
assert.ok(renderUsual.includes("favoriteEditControls(shownCards, index)"),
  "編集モードではお気に入りカードにも「消す」付きの操作（favoriteEditControls）が付く");
assert.ok(renderUsual.includes("shownCards.length >= 1 || learnedNames.length >= 1"),
  "編集ボタンはカードが1件でもあれば出す（☆だけ・1枚だけでも出す）");
const removeFavoriteCardSrc = sliceFunction("removeFavoriteCard");
assert.ok(removeFavoriteCardSrc.includes("sameFavorite(favoriteSelection(entry), card.favorite)"),
  "路線カードの「消す」はその路線お気に入りだけを外す");
assert.ok(!removeFavoriteCardSrc.includes("hideUsual") && !removeFavoriteCardSrc.includes("usualStops"),
  "お気に入りカードの「消す」はお気に入り解除だけ（学習の記録・削除の記録に触らない）");
const toggleFavoriteSrc = sliceFunction("toggleFavorite");
assert.ok(toggleFavoriteSrc.includes("unhideUsual(name);"),
  "☆ を付けたら削除の記録を外して当然出す");
const usualNameListSrc = sliceFunction("usualNameList");
assert.ok(usualNameListSrc.includes("orderedUsualStops()"),
  "usualNames の実体 usualNameList（かんたんホーム・リアルタイム収集も使う）も手動順を反映する");

// --- 実物の関数の振る舞い ---
const storage = new Map();
const localStorageStub = {
  getItem: key => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key),
};

const factory = new Function(
  "localStorage",
  "let usualStops = [];\n" +
  "let usualOrder = [];\n" +
  "const usualOrderKey = \"kumamoto-bus-usual-order\";\n" +
  "let renderCount = 0;\n" +
  "const renderUsual = () => { renderCount++; };\n" +
  "const removed = [];\n" +
  "const removeUsual = (name) => { removed.push(name); };\n" +
  "const element = (tag, text, cls) => {\n" +
  "  const node = { tag, text, cls, children: [], append(...kids) { node.children.push(...kids); } };\n" +
  "  return node;\n" +
  "};\n" +
  "const button = (text, onClick) => {\n" +
  "  const btn = { text, onClick, disabled: false, attrs: {}, setAttribute(k, v) { btn.attrs[k] = v; } };\n" +
  "  return btn;\n" +
  "};\n" +
  `${sliceFunction("saveUsualOrder")}\n` +
  `${sliceFunction("orderedUsualStops")}\n` +
  `${sliceFunction("moveUsualStop")}\n` +
  `${sliceFunction("usualEditControls")}\n` +
  "return {\n" +
  "  setStops(v) { usualStops = v; },\n" +
  "  setOrder(v) { usualOrder = v; },\n" +
  "  getOrder: () => usualOrder.slice(),\n" +
  "  orderedNames: () => orderedUsualStops().map(e => e.name),\n" +
  "  moveUsualStop,\n" +
  "  controls: (names, i) => usualEditControls(names, i),\n" +
  "  renders: () => renderCount,\n" +
  "  removed,\n" +
  "};",
);

const env = factory(localStorageStub);
const entry = name => ({ name, count: 1, last: 0 });

// 手動順が無い時は、記録の並び（頻度順）のまま。
env.setStops([entry("A"), entry("B"), entry("C")]);
env.setOrder([]);
assert.deepEqual(env.orderedNames(), ["A", "B", "C"], "手動順なしでは頻度順のまま");

// 手動順があれば優先し、無い名前は後ろに頻度順で付く。
env.setOrder(["C", "A"]);
assert.deepEqual(env.orderedNames(), ["C", "A", "B"], "手動順が先、残りは後ろ");

// 記録から消えた名前が手動順に残っていても無視される。
env.setOrder(["X", "B"]);
assert.deepEqual(env.orderedNames(), ["B", "A", "C"], "消えた名前は無視される");

// 並べ替え：表示順が手動順として保存され、localStorage にも書かれる。
env.setOrder([]);
env.moveUsualStop(["A", "B", "C"], 0, 1);
assert.deepEqual(env.getOrder(), ["B", "A", "C"], "下へで入れ替わり手動順に保存される");
assert.equal(storage.get("kumamoto-bus-usual-order"), JSON.stringify(["B", "A", "C"]),
  "手動順は localStorage に保存される");
assert.equal(env.renders(), 1, "並べ替えで描き直す");

// 範囲外の移動は何もしない。
env.moveUsualStop(["A", "B", "C"], 0, -1);
assert.deepEqual(env.getOrder(), ["B", "A", "C"], "先頭の上へは無効");
assert.equal(env.renders(), 1, "無効な移動では描き直さない");

// 表示されていない分の手動順は、並べ替え後も失われない（後ろに残る）。
env.setOrder(["X", "A", "B"]);
env.moveUsualStop(["A", "B"], 1, -1);
assert.deepEqual(env.getOrder(), ["B", "A", "X"], "非表示分の手動順は後ろに残る");

// 編集モードの操作：上へ・下へ・消すの3つが並び、端では無効化される。
const first = env.controls(["A", "B", "C"], 0);
assert.equal(first.children.length, 3, "操作は3ボタン");
assert.equal(first.children[0].text, "↑");
assert.equal(first.children[0].disabled, true, "先頭の上へは無効");
assert.equal(first.children[0].attrs["aria-label"], "上へ移動");
assert.equal(first.children[1].disabled, false, "下へは有効");
const last = env.controls(["A", "B", "C"], 2);
assert.equal(last.children[1].disabled, true, "末尾の下へは無効");
assert.equal(last.children[2].text, "消す");
assert.equal(last.children[2].attrs["aria-label"], "Cを消す");
last.children[2].onClick();
assert.deepEqual(env.removed, ["C"], "消すはそのバス停の削除を呼ぶ");

// 下へボタンから実際の並べ替えが起きる。
env.setOrder([]);
first.children[1].onClick();
assert.deepEqual(env.getOrder(), ["B", "A", "C"], "下へボタンで並べ替えが保存される");

// --- 削除の記録とお気に入り削除（実物の関数で検証） ---
const storage2 = new Map();
const localStorage2 = {
  getItem: key => (storage2.has(key) ? storage2.get(key) : null),
  setItem: (key, value) => storage2.set(key, String(value)),
  removeItem: key => storage2.delete(key),
};
const stopNames2 = ["駅前", "市役所前", "郊外"];
const stopsById2 = new Map(stopNames2.map((name, i) => [`s${i + 1}`, { id: `s${i + 1}`, name }]));
const stopsByName2 = new Map(stopNames2.map((name, i) => [name, [`s${i + 1}`]]));

const factory2 = new Function(
  "localStorage", "stopsById", "stopsByName",
  'const favoriteKey = "kumamoto-bus-favs-v1";\n' +
  'const usualKey = "kumamoto-bus-usual";\n' +
  'const usualOrderKey = "kumamoto-bus-usual-order";\n' +
  'const usualHiddenKey = "kumamoto-bus-usual-hidden";\n' +
  'const favOrderKey = "kumamoto-bus-fav-order";\n' +
  "const usualDisplayMinCount = 2;\n" +
  "const savedLists = new Map();\n" +
  `${sliceFunction("rememberList")}\n` +
  `${sliceFunction("readList")}\n` +
  `${sliceFunction("saveList")}\n` +
  `${sliceFunction("loadFavorites")}\n` +
  `${sliceFunction("saveUsualStops")}\n` +
  "for (const key of [favoriteKey, usualKey, usualHiddenKey, favOrderKey]) rememberList(key, []);\n" +
  "let favorites = [];\n" +
  "let usualStops = [];\n" +
  "let usualOrder = [];\n" +
  "let usualHidden = [];\n" +
  "let favOrder = [];\n" +
  "const renderUsual = () => {};\n" +
  "const renderDepartures = () => {};\n" +
  "const $ = () => ({ hidden: false, textContent: \"\" });\n" +
  `${sliceFunction("favoriteSelection")}\n` +
  `${sliceFunction("sameFavorite")}\n` +
  `${sliceFunction("saveFavorites")}\n` +
  `${sliceFunction("toggleFavorite")}\n` +
  `${sliceFunction("saveUsualOrder")}\n` +
  `${sliceFunction("saveUsualHidden")}\n` +
  `${sliceFunction("isUsualHidden")}\n` +
  `${sliceFunction("hideUsual")}\n` +
  `${sliceFunction("unhideUsual")}\n` +
  `${sliceFunction("recordUsual")}\n` +
  `${sliceFunction("orderedUsualStops")}\n` +
  `${sliceFunction("usualNameList")}\n` +
  `${sliceFunction("usualNames")}\n` +
  `${sliceFunction("removeUsual")}\n` +
  `${sliceFunction("removeFavoriteCard")}\n` +
  "return {\n" +
  "  setFavorites(v) { favorites = rememberList(favoriteKey, v); localStorage.setItem(favoriteKey, JSON.stringify(v)); },\n" +
  "  getFavorites: () => favorites.slice(),\n" +
  "  setStops(v) { usualStops = rememberList(usualKey, v); localStorage.setItem(usualKey, JSON.stringify(v)); },\n" +
  "  getStops: () => usualStops.slice(),\n" +
  "  setFavOrder(v) { favOrder = rememberList(favOrderKey, v); localStorage.setItem(favOrderKey, JSON.stringify(v)); },\n" +
  "  getFavOrder: () => favOrder.slice(),\n" +
  "  getHidden: () => usualHidden.slice(),\n" +
  "  toggleFavorite, recordUsual, usualNames, removeUsual, removeFavoriteCard,\n" +
  "};",
);
const env2 = factory2(localStorage2, stopsById2, stopsByName2);

// 学習カードを消すと削除の記録が残り、何回開いても自動学習では出ない。
env2.setStops([{ name: "駅前", count: 5, last: 0 }, { name: "市役所前", count: 3, last: 0 }]);
env2.removeUsual("駅前");
assert.deepEqual(env2.getHidden(), ["駅前"], "削除の記録が残る");
assert.equal(storage2.get("kumamoto-bus-usual-hidden"), JSON.stringify(["駅前"]),
  "削除の記録は localStorage に保存される");
env2.recordUsual({ stopName: "駅前" });
env2.recordUsual({ stopName: "駅前" });
env2.recordUsual({ stopName: "駅前" });
assert.deepEqual(env2.usualNames(), ["市役所前"],
  "消したバス停は開き直しても自動学習では出ない（学習枠も消費しない）");

// ☆ を付けたら当然出て、削除の記録も外れる。☆ を外した後は学習分で出る。
env2.toggleFavorite({ stopName: "駅前" });
assert.deepEqual(env2.getHidden(), [], "☆ 付けで削除の記録が外れる");
assert.deepEqual(env2.usualNames(), ["駅前", "市役所前"], "☆ のバス停は先頭に出る");
env2.toggleFavorite({ stopName: "駅前" });
assert.deepEqual(env2.usualNames(), ["駅前", "市役所前"],
  "☆ を外した後は自動学習分として出る（削除の記録はもう無い）");

// ☆カードの「消す」はお気に入り解除だけ（学習の記録は残り、削除の記録は残らない）。
env2.setFavorites(["市役所前"]);
env2.setStops([{ name: "市役所前", count: 4, last: 0 }]);
env2.setFavOrder(["stop:市役所前"]);
env2.removeFavoriteCard({ kind: "stop", name: "市役所前", id: "stop:市役所前" });
assert.deepEqual(env2.getFavorites(), [], "☆ が外れる");
assert.deepEqual(env2.getFavOrder(), [], "並び順の記録からも落ちる");
assert.deepEqual(env2.getStops().map(e => e.name), ["市役所前"], "自動学習の記録は残る");
assert.deepEqual(env2.getHidden(), [], "削除の記録は残らない");
assert.deepEqual(env2.usualNames(), ["市役所前"], "解除後は自動学習分として出る");

// 路線カードの「消す」はその路線お気に入りだけを外す。
env2.setFavorites(["郊外", { t: "line", sid: "s1", rid: 0, hid: 0 }]);
env2.removeFavoriteCard({ kind: "line", favorite: { stopId: "s1", route: "0", head: "0" }, id: "line:s1:0:0" });
assert.deepEqual(env2.getFavorites(), ["郊外"], "路線お気に入りだけが外れ、バス停の ☆ は残る");

console.log("test-usualedit: ok");
