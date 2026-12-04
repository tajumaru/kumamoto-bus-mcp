// 施設名検索（searchPoiPlaces）の照合品質の回帰テスト。
// Codex の POI 専用監査（2026-12-05）の上位3件への対応を、実データで
// 検証する：
//   1. 表記ゆれ・読み・駅の接尾辞で施設を取りこぼさない
//      （「熊本駅」が0件、「くまもとけんほくびょういん」が0件、
//        「セブンイレブン／セブン-イレブン」で結果が割れる）
//   2. 「地名 施設名」で地名を捨てない（「保田窪 マルショク」で
//      松橋の店舗が先頭に来る）
//   3. 候補の label に支店名・最寄りバス停の補足が入り、同名施設を
//      見分けられる（候補・選択後で共通に使う表示名）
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

function sliceBetween(startMarker, endMarker) {
  const start = html.indexOf(startMarker);
  assert.ok(start >= 0, `開始マーカーが無い: ${startMarker}`);
  const end = html.indexOf(endMarker, start);
  assert.ok(end >= 0, `終了マーカーが無い: ${endMarker}`);
  return html.slice(start, end + endMarker.length);
}

function sliceFunction(name, prefix = "function ") {
  const start = html.indexOf(prefix + name);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

const normalizeSource = sliceBetween("const dakutenFold", "dakutenFold[ch]);");
const { normalize } = new Function(`${normalizeSource}\nreturn { normalize };`)();

const poiData = JSON.parse(await readFile(new URL("../public/poi.json", import.meta.url), "utf8"));
const lite = JSON.parse(await readFile(new URL("../public/stops-lite.json", import.meta.url), "utf8"));
const geo = JSON.parse(await readFile(new URL("../public/stops-geo.json", import.meta.url), "utf8")).geo;
const stops = lite.stops.map((stop, index) => ({
  ...stop,
  lat: geo[index]?.[0],
  lon: geo[index]?.[1],
})).filter(stop => Number.isFinite(stop.lat) && Number.isFinite(stop.lon));

const indexDeclStart = html.indexOf("let poiSearchIndex");
assert.ok(indexDeclStart >= 0, "poiSearchIndex の宣言が無い");
const indexDecl = html.slice(indexDeclStart, html.indexOf(";", indexDeclStart) + 1);

const source = [
  sliceFunction("distanceMeters"),
  indexDecl,
  sliceFunction("nearestStopName"),
  sliceFunction("nearestStopNameWide"),
  sliceFunction("poiMatchKey"),
  sliceFunction("poiEntryKeys"),
  sliceFunction("poiIndexFor"),
  sliceFunction("poiRankFor"),
  sliceFunction("applyPoiPlaceHints"),
  sliceFunction("poiLabel"),
  sliceFunction("searchPoiPlaces", "async function "),
].join("\n");
const { searchPoiPlaces } = new Function(
  "loadPoiData", "normalize", "data",
  `${source}\nreturn { searchPoiPlaces };`,
)(async () => poiData, normalize, { stops });

const names = results => results.map(place => place.name);

// --- 1. 表記ゆれ・読み・駅の接尾辞 ---
const kumamotoStation = await searchPoiPlaces("熊本駅");
assert.ok(kumamotoStation.length >= 1, "「熊本駅」で候補が出る");
assert.equal(kumamotoStation[0].name, "熊本",
  "「熊本駅」は駅データの「熊本」が先頭（〜駅の形でも当たる）");

const byReading = await searchPoiPlaces("くまもとけんほくびょういん");
assert.equal(byReading.length, 1, "読み検索は1件に定まる");
assert.equal(byReading[0].name, "くまもと県北病院",
  "漢字の施設名を読み（ひらがな）で探せる");

const sevenPlain = await searchPoiPlaces("セブンイレブン");
const sevenHyphen = await searchPoiPlaces("セブン-イレブン");
assert.equal(sevenPlain.length, 10, "「セブンイレブン」は10件返る");
assert.deepEqual(names(sevenPlain), names(sevenHyphen),
  "ハイフンの有無で結果が割れない（両表記で同じ候補）");
assert.ok(sevenPlain.some(place => place.name.includes("セブン-イレブン")),
  "ハイフンなしの入力でもハイフン表記の店舗が候補に入る");

// --- 2. 地名つき検索で地名を落とさない ---
const marushoku = await searchPoiPlaces("保田窪 マルショク");
assert.ok(marushoku.length >= 2, "「保田窪 マルショク」で候補が出る");
assert.equal(marushoku[0].lat, 32.80404,
  "地名（保田窪）に近い店舗が先頭に来る（松橋の店舗ではない）");
assert.ok(marushoku[0].label.includes("上保田窪"),
  "先頭候補の補足にも保田窪側のバス停名が出る");

// --- 3. 候補の label（支店名・最寄りバス停の補足） ---
const sakuramachi = await searchPoiPlaces("サクラマチ");
assert.equal(sakuramachi.length, 1, "「サクラマチ」は1件");
assert.equal(sakuramachi[0].name, "サクラマチ熊本");
assert.equal(sakuramachi[0].label, "サクラマチ熊本（桜町バスターミナル近く）",
  "label に最寄りバス停の補足が入る");

const marushokuAll = await searchPoiPlaces("マルショク");
const shisui = marushokuAll.find(place => place.branch === "泗水店");
assert.ok(shisui, "支店つきの候補は branch を保持する");
assert.equal(shisui.label, "マルショク 泗水店",
  "label に支店名が入り、同名施設を見分けられる");

for (const place of [...kumamotoStation, ...sevenPlain, ...marushoku]) {
  assert.equal(typeof place.label, "string", "候補は共通表示名 label を持つ");
  assert.equal(place.display_name, place.label, "display_name と label は一致する");
}

console.log("test-poimatch: OK（表記ゆれ・読み・駅接尾辞／地名つき検索／候補ラベル）");
