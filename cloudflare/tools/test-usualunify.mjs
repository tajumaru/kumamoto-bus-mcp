// ホームの「いつものバス停」統合のテスト。
// ☆ お気に入り（バス停単位）と自動学習が別々に出ていたのを1リストに
// 統合した：☆ は開いた回数に関係なく先頭に固定し、自動学習分は
// 2回以上開いたバス停だけをその後ろに並べる。お気に入り専用の一覧
// （#favorite-results / renderFavorites）は廃止した。
// 内部参照（声の出発地フォールバック等）は usualNamesAll で記録全体
// から拾い、表示の絞り込みを混ぜないことも検証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const homeJs = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
const stopsJs = await readFile(new URL("../public/js/stops.js", import.meta.url), "utf8");
const simpleJs = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
const jsDir = new URL("../public/js/", import.meta.url);
const allJs = [];
for (const name of ["core", "simple", "home", "push", "stops", "departures", "detail", "map", "places", "route", "poi", "realtime", "data", "startup"]) {
  allJs.push(await readFile(new URL(`${name}.js`, jsDir), "utf8"));
}
const allJsText = allJs.join("\n");

function sliceFunction(source, name) {
  const start = source.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}

// usualDisplayMinCount の実物の行を取り出す（値が変わったらテストも追随させる）。
const minCountLine = homeJs.split("\n").find(line => line.startsWith("const usualDisplayMinCount"));
assert.ok(minCountLine, "usualDisplayMinCount の定義が home.js にない");

// 名前一覧の組み立てだけを、状態を差し替えて評価するハーネス。
// 自動学習分の並びは orderedUsualStops（手動順 usualOrder）が決める
// ため、それも実物を切り出して使う。
function makeHarness({ favorites = [], usualStops = [], usualOrder = [] } = {}) {
  const stopsById = new Map();
  const stopsByName = new Map();
  for (const name of ["バス停A", "バス停B", "バス停C", "バス停D", "バス停E"]) {
    const id = `id-${name}`;
    stopsById.set(id, { id, name });
    stopsByName.set(name, [id]);
  }
  const factory = new Function(
    "favorites", "usualStops", "usualOrder", "stopsById", "stopsByName",
    `"use strict";\n${minCountLine}\n` +
    // 削除の記録は未保存＝空（何も消していない状態）を再現する。
    "let usualHidden = [];\n" +
    sliceFunction(homeJs, "favoriteSelection") +
    sliceFunction(homeJs, "sameFavorite") +
    sliceFunction(homeJs, "orderedUsualStops") +
    sliceFunction(homeJs, "isUsualHidden") +
    sliceFunction(homeJs, "usualNameList") +
    sliceFunction(homeJs, "usualNames") +
    sliceFunction(homeJs, "usualNamesAll") +
    "\nreturn { usualNames, usualNamesAll };",
  );
  return factory(favorites, usualStops, usualOrder, stopsById, stopsByName);
}

const learned = (name, count) => ({ name, count, last: count });

// --- ☆ は開いた回数に関係なく先頭に固定される ---
{
  const { usualNames } = makeHarness({
    favorites: ["バス停B"],
    usualStops: [learned("バス停A", 9)],
  });
  assert.deepEqual(usualNames(), ["バス停B", "バス停A"],
    "☆ のバス停（0回）が、よく開く自動学習分より前に出る");
}

// --- 自動学習分は2回以上だけが表示用に出る ---
{
  const { usualNames, usualNamesAll } = makeHarness({
    usualStops: [learned("バス停A", 1), learned("バス停B", 2), learned("バス停C", 5)],
  });
  assert.deepEqual(usualNames(), ["バス停B", "バス停C"],
    "1回だけ開いたバス停は表示用に出ない");
  assert.deepEqual(usualNamesAll(), ["バス停A", "バス停B", "バス停C"],
    "内部参照用は1回だけのバス停も含む（記録全体）");
}

// --- 自動学習分の手動順（編集モードの並べ替え）が名前一覧にも効く ---
{
  const { usualNames } = makeHarness({
    usualStops: [learned("バス停A", 5), learned("バス停B", 4)],
    usualOrder: ["バス停B", "バス停A"],
  });
  assert.deepEqual(usualNames(), ["バス停B", "バス停A"],
    "自動学習分は手動順（usualOrder）の並びで出る");
}

// --- ☆ と自動学習の両方に同じバス停がある場合は1回だけ（☆ 側の位置） ---
{
  const { usualNames } = makeHarness({
    // バス停単位の ☆ はバス停名の文字列で保存される（toggleFavorite）。
    favorites: ["バス停C"],
    usualStops: [learned("バス停A", 3), learned("バス停C", 1)],
  });
  assert.deepEqual(usualNames(), ["バス停C", "バス停A"],
    "☆ 兼・自動学習（1回）のバス停は ☆ の位置に1回だけ出る");
}

// --- 件数の枠：☆ は全件、自動学習分は別枠で最大3件（#283 の形） ---
{
  const { usualNames } = makeHarness({
    favorites: ["バス停D", "バス停E"],
    usualStops: [learned("バス停A", 9), learned("バス停B", 8), learned("バス停C", 7)],
  });
  assert.deepEqual(usualNames(), ["バス停D", "バス停E", "バス停A", "バス停B", "バス停C"],
    "☆ は件数上限なしで全部出て、自動学習分はその後ろに最大3件");
}
{
  const { usualNames } = makeHarness({
    favorites: ["バス停D"],
    usualStops: [learned("バス停A", 9), learned("バス停B", 8), learned("バス停C", 7), learned("バス停E", 6)],
  });
  assert.deepEqual(usualNames(), ["バス停D", "バス停A", "バス停B", "バス停C"],
    "自動学習分だけは別枠の最大3件で止まる");
}

// --- 路線お気に入りは名前一覧に出ない（カード側の扱いは従来どおり） ---
{
  const { usualNames } = makeHarness({
    favorites: [{ t: "line", sid: "id-バス停A", rid: 0, hid: 1 }],
    usualStops: [learned("バス停B", 2)],
  });
  assert.deepEqual(usualNames(), ["バス停B"],
    "路線お気に入り（路線×行き先）はバス停名の一覧には混ぜない");
}

// --- stopId 形式の ☆ も名前に直して先頭に出る ---
{
  const { usualNames } = makeHarness({
    favorites: [{ stopId: "id-バス停E" }],
    usualStops: [learned("バス停A", 4)],
  });
  assert.deepEqual(usualNames(), ["バス停E", "バス停A"],
    "stopId で保存された ☆ もバス停名に直して固定される");
}

// --- 保存形式は従来のまま（移行なし） ---
assert.ok(homeJs.includes('const favoriteKey = "kumamoto-bus-favs-v1";'),
  "お気に入りの保存キーが変わっている");
assert.ok(homeJs.includes('const usualKey = "kumamoto-bus-usual";'),
  "自動学習の保存キーが変わっている");

// --- お気に入り専用の一覧は廃止されている ---
assert.ok(!pageHtml.includes('id="favorite-results"'),
  "index.html に #favorite-results が残っている");
assert.ok(!allJsText.includes("renderFavorites("),
  "renderFavorites の定義・呼び出しが残っている");

// --- renderUsual（カード側）も同じ絞り込みを使っている ---
{
  const renderUsual = sliceFunction(homeJs, "renderUsual");
  assert.ok(renderUsual.includes("usualDisplayMinCount"),
    "renderUsual の自動学習分に2回以上の絞り込みが入っていない");
}

// --- かんたんモードの声の出発地フォールバックは記録全体から拾う ---
{
  const origin = sliceFunction(simpleJs, "simpleVoiceOriginName");
  assert.ok(origin.includes("usualNamesAll()"),
    "声の出発地フォールバックが表示用（絞り込み済み）の一覧を使っている");
}

console.log("test-usualunify: OK（☆ の先頭固定・自動学習は2回以上・内部参照は記録全体・専用一覧の廃止）");
