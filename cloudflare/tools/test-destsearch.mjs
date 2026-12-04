// 行き先検索のバス停候補（searchStopPlaces）の単体テスト。
// 地名検索（Nominatim / Overpass）は熊本周辺に範囲を絞っているため、
// 県外のバス停は同梱のバス停データからでないと行き先に選べない。
// その検索の照合（駅の付け外し・段付け・汎用語の除外）を、
// stops-lite.json / stops-geo.json の実データで検証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 本体スクリプトは public/js/ へ分割済み。検査対象は index.html と、
// <script src> の読み込み順に連結した JS 全文とする（他のテストと同方式）。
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

const normalizeSource = sliceBetween("const dakutenFold", "dakutenFold[ch]);");
const tierStart = html.indexOf("function stopMatchTier");
assert.ok(tierStart >= 0, "stopMatchTier が無い");
const tierSource = html.slice(tierStart, html.indexOf("\n}\n", tierStart) + 3);
const categoriesSource = sliceBetween("const poiCategories = {", "};");
const fnStart = html.indexOf("async function searchStopPlaces");
assert.ok(fnStart >= 0, "searchStopPlaces が無い");
const fnSource = html.slice(fnStart, html.indexOf("\n}\n", fnStart) + 3);

// 実データで索引を組み立てる（buildStopIndexes と同じ形）。
const lite = JSON.parse(await readFile(new URL("../public/stops-lite.json", import.meta.url), "utf8"));
const geo = JSON.parse(await readFile(new URL("../public/stops-geo.json", import.meta.url), "utf8")).geo;
const { normalize } = new Function(`${normalizeSource}\nreturn { normalize };`)();
const stops = lite.stops.map(stop => ({ ...stop }));
const stopSearch = stops.map(stop => ({
  stop,
  search: normalize(`${stop.name}\n${stop.yomi ?? ""}`),
  nameKey: normalize(stop.name),
  yomiKey: normalize(stop.yomi ?? ""),
}));
const ensureGeo = async () => {
  stops.forEach((stop, index) => {
    if (geo[index]) { stop.lat = geo[index][0]; stop.lon = geo[index][1]; }
  });
};
const searchStopPlaces = new Function("stopSearch", "normalize", "ensureGeo",
  `${tierSource}\n${categoriesSource}\n${fnSource}\nreturn searchStopPlaces;`,
)(stopSearch, normalize, ensureGeo);

const names = results => results.map(place => place.name);

// --- 県外のバス停が行き先候補に出る ---
assert.deepEqual(names(await searchStopPlaces("博多駅")), ["博多バスターミナル（高速）"],
  "「博多駅」はバス停名と少しずれても博多バスターミナル（高速）に届く");
assert.deepEqual(names(await searchStopPlaces("はかたえき")), ["博多バスターミナル（高速）"],
  "読み（ひらがな）でも同じく届く");
assert.deepEqual(names(await searchStopPlaces("博多")), ["博多バスターミナル（高速）"]);
assert.ok(names(await searchStopPlaces("天神")).includes("西鉄天神高速バスターミナル"),
  "「天神」で西鉄天神高速バスターミナルが出る");
assert.deepEqual(names(await searchStopPlaces("福岡空港")),
  ["福岡空港国内線ターミナル", "福岡空港国際線ターミナル"]);
assert.ok(names(await searchStopPlaces("大分駅")).includes("要町（大分駅）"),
  "「大分駅」で大分駅のバス停（要町）が出る");
assert.equal(names(await searchStopPlaces("別府駅"))[0], "別府駅前本町");
assert.equal(names(await searchStopPlaces("延岡駅"))[0], "延岡駅");

// --- 候補の形（座標つき・同名は1つ・最大5件） ---
for (const query of ["博多駅", "天神", "大分駅", "熊本駅"]) {
  const results = await searchStopPlaces(query);
  assert.ok(results.length >= 1 && results.length <= 5, `「${query}」の候補は1〜5件`);
  assert.equal(new Set(names(results)).size, results.length, `「${query}」に同名の重複が無い`);
  for (const place of results) {
    assert.ok(Number.isFinite(place.lat) && Number.isFinite(place.lon),
      `「${query}」の候補 ${place.name} に座標がある`);
    assert.equal(place.display_name, place.name, "候補は場所と同じ形（display_name）を持つ");
  }
}

// --- 汎用語・種類の言葉はバス停候補で塞がない（従来の地名検索に進ませる） ---
assert.deepEqual(await searchStopPlaces("病院"), [], "カテゴリの言葉（病院）は対象外");
assert.deepEqual(await searchStopPlaces("駅"), [], "カテゴリの言葉（駅）は対象外");
assert.deepEqual(await searchStopPlaces(""), [], "空の検索語は対象外");

// --- 県内のバス停も行き先に選べる ---
assert.equal(names(await searchStopPlaces("熊本駅"))[0], "熊本駅前");
assert.equal(names(await searchStopPlaces("桜町"))[0], "桜町バスターミナル");

// --- 配線: 施設データで見つからない時にバス停候補を探し、
//     それでも無ければ従来の地名検索（キャッシュ→外部）へ進む ---
const poiCall = html.indexOf("searchPoiPlaces(query)");
const stopCall = html.indexOf("searchStopPlaces(query)");
const cacheCall = html.indexOf("placeCache.get(query)");
assert.ok(poiCall >= 0 && stopCall > poiCall, "バス停候補は施設検索の次に探す");
assert.ok(cacheCall > stopCall, "バス停候補でも無ければ従来の地名検索に進む");

console.log("test-destsearch: ok");
