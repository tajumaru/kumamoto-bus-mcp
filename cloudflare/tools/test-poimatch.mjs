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

const pirateNamesSource = sliceBetween("const pirateStatueNames = new Set(", ");");
const source = [
  pirateNamesSource,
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
const makePoiSearch = new Function(
  "loadPoiData", "normalize", "data",
  `${source}\nreturn { searchPoiPlaces };`,
);
const { searchPoiPlaces } = makePoiSearch(async () => poiData, normalize, { stops });

const salonAddress = "水前寺3丁目35-20";
const { searchPoiPlaces: searchSalons } = makePoiSearch(async () => ({
  salon: [
    ["アン美容室", 32.8, 130.7, "", "あんびようしつ", salonAddress],
    ["イチ美容室", 32.81, 130.7, "", "いちびようしつ"],
  ],
}), normalize, { stops });
assert.equal((await searchSalons("あんびようしつ"))[0]?.salonAddress, salonAddress);
assert.equal((await searchSalons("イチ美容室"))[0]?.salonAddress, undefined);
assert.deepEqual(await searchSalons(salonAddress), [], "住所は検索対象にしない");

for (const query of ["菊池高校", "菊池高等学校", "きくちこうこう", "きくちこうとうがっこう"]) {
  const results = await searchPoiPlaces(query);
  assert.equal(results[0]?.name, "県立菊池高等学校", `「${query}」の同梱施設候補の先頭`);
}

const { searchPoiPlaces: searchAbbreviatedSchool } = makePoiSearch(async () => ({
  school: [["検証高校", 32.8, 130.7, "", "けんしょうこうこう"]],
}), normalize, { stops });
for (const query of ["検証高等学校", "けんしょうこうとうがっこう"]) {
  const results = await searchAbbreviatedSchool(query);
  assert.equal(results[0]?.name, "検証高校", `「${query}」で略称の収録データにも当たる`);
}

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
// 郵便局の収録が増え、大牟田桜町郵便局（読みの部分一致）が弱い候補
// として後ろに付くようになった。先頭は従来どおりサクラマチ熊本。
assert.equal(sakuramachi[0].name, "サクラマチ熊本", "「サクラマチ」の先頭はサクラマチ熊本");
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

// --- 4. 名前検索専用カテゴリ（チップには出さない施設） ---
const yulax = await searchPoiPlaces("ゆらっくす");
assert.ok(yulax.some(place => place.name === "湯らっくす"),
  "「ゆらっくす」で湯らっくす（読みで一致）が候補に出る");

const castle = await searchPoiPlaces("熊本城");
assert.equal(castle[0].name, "熊本城", "「熊本城」は同名の観光地が先頭");

const airport = await searchPoiPlaces("阿蘇くまもと空港");
assert.ok(airport.some(place => place.name === "阿蘇くまもと空港"),
  "「阿蘇くまもと空港」が候補に出る");
const airportByReading = await searchPoiPlaces("あそくまもとくうこう");
assert.ok(airportByReading.some(place => place.name === "阿蘇くまもと空港"),
  "読み「あそくまもとくうこう」でも空港が出る");

const nikko = await searchPoiPlaces("ホテル日航熊本");
assert.ok(nikko.some(place => place.name === "ホテル日航熊本"),
  "「ホテル日航熊本」が候補に出る");

// --- 5. 日本政策金融公庫（EXTRA_PLACES収録分が名前・略称・読みで引ける） ---
const kouko = await searchPoiPlaces("日本政策金融公庫");
assert.ok(kouko.some(place => place.name === "日本政策金融公庫 熊本支店"),
  "「日本政策金融公庫」で熊本支店が候補に出る");
assert.ok(kouko.some(place => place.name === "日本政策金融公庫 八代支店"),
  "「日本政策金融公庫」で八代支店が候補に出る");
const koukoShort = await searchPoiPlaces("公庫");
assert.ok(koukoShort.some(place => place.name === "日本政策金融公庫 熊本支店"),
  "「公庫」でも熊本支店が候補に出る");
assert.ok(koukoShort.some(place => place.name === "日本政策金融公庫 八代支店"),
  "「公庫」でも八代支店が候補に出る");
const koukoYomi = await searchPoiPlaces("にっぽんせいさくきんゆうこうこ");
assert.ok(koukoYomi.some(place => place.name === "日本政策金融公庫 熊本支店"),
  "読み「にっぽんせいさくきんゆうこうこ」でも公庫が出る");

// 美容室はチップ対象の独立カテゴリ。名前検索でも引ける。
const salon = await searchPoiPlaces("BEAUTY SALON DOLL");
assert.ok(salon.some(place => place.name === "BEAUTY SALON DOLL"),
  "美容室が名前検索で候補に出る");

// --- 6. 脱毛サロン N_coco（EXTRA_PLACES収録分が店名・読み・種別で引ける） ---
const ncoco = await searchPoiPlaces("N_coco");
assert.ok(ncoco.some(place => place.name === "脱毛サロン N_coco"),
  "「N_coco」で脱毛サロン N_coco が候補に出る");
const ncocoYomi = await searchPoiPlaces("エヌココ");
assert.ok(ncocoYomi.some(place => place.name === "脱毛サロン N_coco"),
  "「エヌココ」でも脱毛サロン N_coco が候補に出る");
const ncocoYomiHira = await searchPoiPlaces("えぬここ");
assert.ok(ncocoYomiHira.some(place => place.name === "脱毛サロン N_coco"),
  "読み「えぬここ」でも脱毛サロン N_coco が候補に出る");
const datsumou = await searchPoiPlaces("脱毛");
assert.ok(datsumou.some(place => place.name === "脱毛サロン N_coco"),
  "「脱毛」でも脱毛サロン N_coco が候補に出る");

// --- 7. 麦わらの一味像（座標を確認できた EXTRA_PLACES 収録分） ---
const buildPoi = await readFile(new URL("build-poi.py", import.meta.url), "utf8");
const extraPlaces = buildPoi.match(/^EXTRA_PLACES = \[\n([\s\S]*?)^\]/m)[1];
const extraStatues = [...extraPlaces.matchAll(/^\s+\("sightseeing", "([^"]+像)",/gm)].map(match => match[1]);
const pirateNames = new Function(`${pirateNamesSource} return [...pirateStatueNames];`)();
const statueQueries = [
  ["ルフィ", "るふぃぞう"],
  ["サンジ", "さんじぞう"],
  ["ゾロ", "ぞろぞう"],
  ["ウソップ", "うそっぷぞう"],
  ["チョッパー", "ちょっぱーぞう"],
  ["ブルック", "ぶるっくぞう"],
  ["フランキー", "ふらんきーぞう"],
  ["ナミ", "なみぞう"],
  ["ロビン", "ろびんぞう"],
  ["ジンベエ", "じんべえぞう"],
];
assert.deepEqual(extraStatues.sort(), pirateNames.sort(), "EXTRA_PLACES と海賊ピンの対象が一致する");
assert.deepEqual(pirateNames, statueQueries.map(([character]) => character + "像").sort());
for (const [character, reading] of statueQueries) {
  const name = character + "像";
  assert.equal(poiData.sightseeing.filter(entry => entry[0] === name).length, 1);
  for (const query of [character, name, reading, reading.slice(0, -2)]) {
    assert.ok(names(await searchPoiPlaces(query)).includes(name), `「${query}」で${name}が候補に出る`);
  }
}

for (const query of ["ワンピース", "わんぴーす"]) {
  const results = await searchPoiPlaces(query);
  assert.deepEqual(names(results).sort(), pirateNames, `「${query}」で像10体すべてが候補に出る`);
  assert.ok(results.every(place => place.matchTier === 0), "像10体は同じ完全一致の段に入る");
}

const updateFacilities = sliceBetween("const updateFacilities = () => {", "facilityGroup).bindTooltip");
assert.match(updateFacilities, /pirateStatueNames\.has\(entry\.name\)/);
assert.match(updateFacilities, /isPirateStatue \? "map-pin-pirate" : "map-poi-pin"/);
assert.ok(updateFacilities.includes('html: `<div class="${pinClass}"></div>`'));
const placeMap = sliceFunction("openPlaceMap()", "async function ");
assert.match(placeMap, /pirateStatueNames\.has\(place\.name\) \? "place-pin-pirate map-pin-pirate" : "place-pin-mark"/);
assert.ok(placeMap.includes('<span class="place-pin">行き先</span><span class="${pinClass}"></span>'));
const style = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
assert.match(style, /\.map-pin-pirate\s*\{[^}]*data:image\/svg\+xml/);
assert.match(style, /\.place-pin-pirate\s*\{/);

// くまモンの拠点は、表記と読みのどちらでも観光施設として1件ずつ出る。
const kumamonPlaces = ["くまモンスクエア", "くまモンビレッジ", "くまモンポート八代"];
for (const query of ["くまモン", "くまもん"]) {
  const results = await searchPoiPlaces(query);
  assert.deepEqual(names(results).sort(), [...kumamonPlaces].sort(), `「${query}」で3拠点が候補に出る`);
}
for (const name of kumamonPlaces) {
  const categories = Object.entries(poiData).flatMap(([category, entries]) =>
    entries.filter(entry => entry[0] === name).map(() => category));
  assert.deepEqual(categories, ["sightseeing"], `${name}は観光施設として1件だけ収録される`);
}

// チップ（カテゴリボタン）の対象は従来の7種＋美容室の8種だけ。
// 名前検索専用のカテゴリ（宿泊・温浴・観光など）は poi.js の
// poiCategories に足さない（画面のカテゴリボタンを増やさないための
// 契約。build-poi.py 側の収録とは独立）。
const poiCategoriesSource = sliceBetween("const poiCategories = {", "};");
const chipKeys = [...poiCategoriesSource.matchAll(/^\s+([a-z]+): \{ label:/gm)].map(m => m[1]);
assert.deepEqual(chipKeys.sort(),
  ["convenience", "hospital", "mall", "pharmacy", "salon", "school", "station", "supermarket"],
  "カテゴリチップは従来の7種＋美容室だけ");

console.log("test-poimatch: OK（表記ゆれ・読み・駅接尾辞／地名つき検索／候補ラベル／名前検索専用カテゴリ）");
