// 施設名検索（searchPoiPlaces）とカテゴリ検索の速度の回帰テスト。
// 表示名（poiLabel）は最寄りバス停を全バス停走査で探すため重い。
// 以前はマッチ判定の前に全エントリ分を作っており、poi.json 約3,400件
// ×全バス停（約6,600件）の走査で検索1回に実測10秒超かかっていた。
// 返す候補（最大10件）に絞ってから表示名を作ることを保証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 本体スクリプトは public/js/ へ分割済み。検査対象は index.html と、
// <script src> の読み込み順に連結した JS 全文とする（他のテストと同じ）。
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

// distanceMeters は呼び出し回数を数えるスタブ（返す距離は概算でよい）。
let distanceCalls = 0;
function distanceMetersStub(lat, lon, stop) {
  distanceCalls++;
  return Math.hypot((stop.lat - lat) * 111000, (stop.lon - lon) * 90000);
}

// バス停フィクスチャ：50件。先頭の1件だけが対象施設の近く（500m以内）。
const stops = [{ name: "もより駅", lat: 32.8005, lon: 130.7040 }];
for (let i = 1; i < 50; i++) {
  stops.push({ name: `とおいバス停${i}`, lat: 32.2 + i * 0.01, lon: 130.2 + i * 0.01 });
}

// 施設フィクスチャ：枝番なし200件（どれも検索語に当たらない）＋対象2件。
const schoolEntries = [];
for (let i = 0; i < 200; i++) {
  schoolEntries.push([`がっこう${i}`, 32.3 + i * 0.001, 130.3, undefined]);
}
const poiFixture = {
  school: schoolEntries,
  mall: [["サクラマチ熊本", 32.8001, 130.70405, undefined]],
  convenience: [["コンビニ", 32.9, 130.8, "水前寺店"]],
};

// searchPoiPlaces は async 関数なので、宣言の先頭（async）から切り出す。
const searchPoiStart = html.indexOf("async function searchPoiPlaces");
assert.ok(searchPoiStart >= 0, "searchPoiPlaces が無い");
const searchPoiSource = html.slice(searchPoiStart, html.indexOf("\n}\n", searchPoiStart) + 3);

// 照合用索引の保持変数（poiIndexFor が使う）も一緒に切り出す。
const indexDeclStart = html.indexOf("let poiSearchIndex");
assert.ok(indexDeclStart >= 0, "poiSearchIndex の宣言が無い");
const indexDecl = html.slice(indexDeclStart, html.indexOf(";", indexDeclStart) + 1);

const factory = new Function(
  "loadPoiData", "normalize", "data", "distanceMeters",
  `${indexDecl}\n${sliceFunction("nearestStopName")}\n${sliceFunction("nearestStopNameWide")}\n` +
  `${sliceFunction("poiMatchKey")}\n${sliceFunction("poiEntryKeys")}\n${sliceFunction("poiIndexFor")}\n` +
  `${sliceFunction("poiRankFor")}\n${sliceFunction("applyPoiPlaceHints")}\n${sliceFunction("poiLabel")}\n${searchPoiSource}\n` +
  "return { searchPoiPlaces };",
);
const { searchPoiPlaces } = factory(
  async () => poiFixture,
  value => value, // normalize のスタブ（フィクスチャは表記ゆれなし）
  { stops },
  distanceMetersStub,
);

// ヒット1件：表示名に最寄りバス停の補足が付き、走査は候補分だけ。
distanceCalls = 0;
const hits = await searchPoiPlaces("サクラマチ");
assert.equal(hits.length, 1, "サクラマチは1件ヒットする");
assert.equal(hits[0].name, "サクラマチ熊本");
assert.equal(hits[0].display_name, "サクラマチ熊本（もより駅近く）",
  "表示名は従来どおり最寄りバス停の補足付き");
assert.ok(distanceCalls <= stops.length,
  `最寄り走査は返す候補分だけ（実測 ${distanceCalls} 回、全件分なら ${(200 + 2) * stops.length} 回）`);

// ヒット0件：表示名を作らないので走査は走らない。
distanceCalls = 0;
const none = await searchPoiPlaces("そんざいしないしせつ");
assert.equal(none.length, 0, "当たらない語は0件");
assert.equal(distanceCalls, 0, "0件の時は最寄り走査をしない");

// 枝番つき：表示名は「名前 枝番」で、走査なし。
distanceCalls = 0;
const branchHits = await searchPoiPlaces("コンビニ");
assert.equal(branchHits.length, 1, "コンビニは1件ヒットする");
assert.equal(branchHits[0].display_name, "コンビニ 水前寺店", "枝番つき表示名は従来どおり");
assert.equal(distanceCalls, 0, "枝番つきは最寄り走査をしない");

// カテゴリ検索（poiCategoryResults）の構造ガード：近い順に並べる前の
// 全件マップの中で poiLabel（＝全バス停走査）を呼ばないこと。
const categorySource = sliceFunction("poiCategoryResults");
const sortedBlock = categorySource.slice(
  categorySource.indexOf("const sorted"),
  categorySource.indexOf(".sort((a, b) => a.distance - b.distance)"),
);
assert.ok(sortedBlock.length > 0, "カテゴリ検索の並び替えブロックが見つかる");
assert.ok(!sortedBlock.includes("poiLabel"),
  "カテゴリ検索は全件マップの中で表示名を作らない");

console.log("test-poispeed: OK（表示名は返す候補分だけ作り、全件走査しない）");
