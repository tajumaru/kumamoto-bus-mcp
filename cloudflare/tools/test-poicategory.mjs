// 業種の言葉で探す（設計書A1）の単体テスト。
// 「バーバー」「温泉」のような種類の言葉がカテゴリに届くこと、
// 名前検索（「高野病院」「熊本市役所」など言葉を含む名前）を
// 邪魔しないこと、カテゴリ一覧が近い順・重複なしで出ること、
// 店名の完全一致が先に来る合成の形を、実データで検証する。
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
function sliceFn(name, prefix = "function ") {
  const start = html.indexOf(prefix + name);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

const poiData = JSON.parse(await readFile(new URL("../public/poi.json", import.meta.url), "utf8"));
const distanceMeters = new Function(`${sliceFn("distanceMeters")}\nreturn distanceMeters;`)();

// --- 対応表と判定 ---
const tableSource = sliceBetween("const poiCategoryWords = {", "};");
const { poiCategoryWordMatch, poiCategoryKeyForQuery } = new Function(
  `${tableSource}\n${sliceFn("poiCategoryWordMatch")}\n${sliceFn("poiCategoryKeyForQuery")}\n` +
  "return { poiCategoryWordMatch, poiCategoryKeyForQuery };",
)();

const expectedWords = {
  "バーバー": "salon", "理容室": "salon", "理容": "salon", "床屋": "salon",
  "美容室": "salon", "美容院": "salon", "ヘアサロン": "salon",
  "温泉": "onsen", "銭湯": "onsen", "サウナ": "onsen", "日帰り温泉": "onsen",
  "病院": "hospital", "クリニック": "hospital", "医院": "hospital",
  "郵便局": "postoffice",
  "図書館": "museum", "美術館": "museum", "博物館": "museum",
  "公園": "park", "神社": "worship", "お寺": "worship",
  "映画館": "cinema", "ホテル": "hotel", "旅館": "hotel",
  "空港": "airport", "市役所": "public", "役場": "public",
  "スーパー": "supermarket", "コンビニ": "convenience", "薬局": "pharmacy",
  "駅": "station", "学校": "school", "商業施設": "mall",
  "銀行": "bank", "ぎんこう": "bank",
  "歯科": "dentist", "歯医者": "dentist", "歯科医院": "dentist",
  "ドラッグストア": "drugstore",
  "衣料品店": "clothes", "衣料品": "clothes",
  "100円ショップ": "variety",
  "パン屋": "bakery", "ケーキ屋": "bakery",
  "消防署": "public",
};
for (const [word, key] of Object.entries(expectedWords)) {
  assert.equal(poiCategoryKeyForQuery(word), key, `「${word}」は ${key} に届く`);
  assert.deepEqual(poiCategoryWordMatch(word), { word, key }, `「${word}」の一致の形`);
}
// 声の形（「近くの〜」）でも届き、案内文用の言葉は外した形で返る。
assert.deepEqual(poiCategoryWordMatch("近くの温泉"), { word: "温泉", key: "onsen" });
assert.deepEqual(poiCategoryWordMatch("近くの銀行"), { word: "銀行", key: "bank" });
assert.equal(poiCategoryKeyForQuery("近くのバーバー"), "salon");
// 名前の一部に言葉を含む検索は、カテゴリ扱いにしない（名前検索の保護）。
for (const nameQuery of [
  "高野病院", "熊本市役所", "ホテル日航熊本", "阿蘇くまもと空港",
  "温泉前", "バーバーショップ", "熊本城", "サクラマチ", "湯らっくす",
  "肥後銀行", "日本政策金融公庫",
  "近くの", "", "温泉に行きたい",
]) {
  assert.equal(poiCategoryKeyForQuery(nameQuery), null,
    `「${nameQuery}」は業種の言葉として扱わない`);
}

// --- カテゴリ一覧（実データ・近い順） ---
const { poiCategoryResults } = new Function(
  "loadPoiData", "distanceMeters", "dedupePoiResults", "poiLabel",
  `${sliceFn("dedupePoiResults")}\n${sliceFn("poiCategoryResults", "async function ")}\nreturn { poiCategoryResults };`,
)(async () => poiData, distanceMeters,
  new Function(`${sliceFn("dedupePoiResults")}\nreturn dedupePoiResults;`)(),
  (name, branch) => (branch ? `${name} ${branch}` : name));

const center = { lat: 32.8024, lon: 130.7060 }; // 桜町バスターミナル付近
for (const key of ["onsen", "salon", "hospital", "station", "supermarket", "postoffice", "dentist", "drugstore", "bank"]) {
  const results = await poiCategoryResults(key, center);
  assert.ok(results.length >= 1, `${key} の一覧が空でない`);
  assert.ok(results.length <= 10, `${key} の一覧は最大10件`);
  for (let i = 0; i < results.length; i++) {
    assert.ok(results[i].distance <= 10000, `${key} は半径10km以内`);
    if (i > 0) assert.ok(results[i].distance >= results[i - 1].distance, `${key} は近い順`);
    assert.ok(results[i].display_name, `${key} の候補に表示名がある`);
  }
  for (let i = 0; i < results.length; i++) {
    for (let j = i + 1; j < results.length; j++) {
      assert.ok(!(results[i].name === results[j].name &&
        distanceMeters(results[i].lat, results[i].lon, results[j]) <= 50),
        `${key} に同名・近接の重複が残らない`);
    }
  }
}
// 銀行の一覧には銀行らしい施設が入る（カテゴリ取り違えの検出）。
const bank = await poiCategoryResults("bank", center);
assert.ok(bank.some(poi => poi.name.includes("銀行") || poi.name.includes("公庫") ||
  poi.name.includes("信用金庫") || poi.name.includes("JA")),
  "銀行の一覧に銀行系の施設が含まれる");

// 温浴の一覧には温泉らしい施設が入る（カテゴリ取り違えの検出）。
const onsen = await poiCategoryResults("onsen", center);
assert.ok(onsen.some(poi => poi.name.includes("温泉") || poi.name.includes("銭湯") ||
  poi.name.includes("サウナ") || poi.name.includes("湯")),
  "温浴の一覧に温泉系の施設が含まれる");

// 住所つきと従来の5要素のデータを通常のカテゴリ一覧に表示する。
const salonAddress = "熊本市中央区水前寺3丁目35-20";
const [withAddress, withoutAddress] = await (async () => {
  const original = poiData.salon;
  poiData.salon = [
    ["住所ありの店", center.lat, center.lon, "", "じゅうしょありのみせ", salonAddress],
    ["従来の店", center.lat + 0.001, center.lon, "", "じゅうらいのみせ"],
  ];
  try {
    return await poiCategoryResults("salon", center);
  } finally {
    poiData.salon = original;
  }
})();
const { appendPoiCategoryItems } = new Function(
  "button", "element", "listItem", "distanceLabel",
  `${sliceFn("appendSalonAddress")}\n${sliceFn("appendPoiCategoryItems")}\nreturn { appendPoiCategoryItems };`,
)(
  label => ({ label, children: [], append(child) { this.children.push(child); } }),
  (tag, text, className) => ({ tag, text, className }),
  (list, item) => list.push(item),
  distance => `${Math.round(distance)}m`,
);
const items = [];
appendPoiCategoryItems(items, [withAddress, withoutAddress], () => {});
assert.match(items[0].label, /^住所ありの店/);
assert.deepEqual(items[0].children, [{ tag: "span", text: salonAddress, className: "place-salon-address" }]);
assert.match(items[1].label, /^従来の店/);
assert.deepEqual(items[1].children, []);

// --- 完全一致とカテゴリ一覧の合成 ---
const { mergeCategoryWordResults } = new Function("distanceMeters",
  `${sliceFn("mergeCategoryWordResults")}\nreturn { mergeCategoryWordResults };`,
)(distanceMeters);
const exactPlace = { name: "湯の里", lat: 32.8000, lon: 130.7000 };
const sameFacility = { name: "湯の里", lat: 32.8001, lon: 130.7001, distance: 10 };
const farFacility = { name: "山の湯", lat: 32.8100, lon: 130.7100, distance: 900 };
const sameNameFar = { name: "湯の里", lat: 32.9000, lon: 130.8000, distance: 5000 };
const merged = mergeCategoryWordResults([exactPlace], [sameFacility, farFacility, sameNameFar]);
assert.deepEqual(merged.map(p => p.name), ["湯の里", "山の湯", "湯の里"],
  "完全一致が先に来て、同じ施設（同名＋近接）だけが落ちる");
assert.equal(merged[0], exactPlace, "先頭は完全一致そのもの");

// --- 配線（通常モードのフォームと、かんたんモードの声が対応表を使う） ---
assert.ok(html.includes("poiCategoryWordMatch(query)"),
  "行き先フォームが業種の言葉の判定を使う");
assert.ok(html.includes("categoryWordPlaces(categoryMatch.key, request)"),
  "行き先フォームがカテゴリ側の材料を用意する");
assert.ok(html.includes('kind === "dutyOnly"') &&
  html.includes("showDutySearchNotice(status)"),
  "病院の言葉検索も当番日の抑制（当番医だけの日）に従う");
assert.ok(html.includes("appendPoiCategoryItems(places, rest,"),
  "行き先フォームがカテゴリ一覧をチップと同じ見せ方で足す");
assert.ok(html.includes("poiCategoryKeyForQuery(query)"),
  "かんたんモードの声が同じ対応表を使う");
assert.ok(html.includes("categoryWordCandidates(categoryKey)"),
  "かんたんモードの声がカテゴリ一覧を候補にする");

console.log("test-poicategory: OK（業種ワード→カテゴリ、近い順、完全一致優先）");
