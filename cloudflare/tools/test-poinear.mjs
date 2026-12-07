// 行き先候補の「現在地から近い順」の回帰テスト。
// 施設候補（searchPoiPlaces）とバス停候補（searchStopPlaces）は、
// アプリが既に持っている最後の現在地（5分以内）がある時だけ、
// 名前の合い具合の段（rank / tier）を崩さずに、同じ段の中を
// 現在地から近い順へ寄せる。位置が無い・古い時は従来の並びのまま。
// 本人の指摘（2026-12-07、水前寺駅前にいるのに NAOSEL水前寺整骨院が
// 3番目に出た）への対応を、実データで固定する。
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

const poiSource = [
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
// lastPosition は本体では poi.js のモジュール変数。ここでは引数で渡し、
// 「位置なし／新鮮な位置／古い位置」を差し替えて検証する。
function buildPoiSearch(lastPosition) {
  return new Function(
    "loadPoiData", "normalize", "data", "lastPosition",
    `${poiSource}\nreturn { searchPoiPlaces };`,
  )(async () => poiData, normalize, { stops }, lastPosition).searchPoiPlaces;
}

const { distanceMeters } = new Function(
  `${sliceFunction("distanceMeters")}\nreturn { distanceMeters };`,
)();

// 実データから座標を引く（水前寺＝駅ビルの NAOSEL 水前寺整骨院）。
function poiCoord(name) {
  for (const entries of Object.values(poiData)) {
    for (const entry of entries) {
      // 支店名つきの施設は「名前 支店名」の形でも引けるようにする。
      if (entry[0] === name || (entry[3] && `${entry[0]} ${entry[3]}` === name)) {
        return { lat: entry[1], lon: entry[2] };
      }
    }
  }
  throw new Error(`poi.json に無い: ${name}`);
}
const suizenji = poiCoord("NAOSEL水前寺整骨院");
const kikuyo = poiCoord("NAOSEL菊陽整骨院");
const freshAt = position => ({ ...position, at: Date.now() });

const names = results => results.map(place => place.name);

// --- 施設候補 ---
// 1. 位置が無い時は従来の並び（データ順）のまま。
const noPosition = buildPoiSearch(null);
assert.equal(names(await noPosition("NAOSEL"))[0], "NAOSELさくら通り整骨院",
  "位置なしでは従来どおりデータ順の先頭");

// 2. 水前寺駅前にいれば、水前寺の店舗が先頭に来る（本人の指摘の再現）。
const atSuizenji = buildPoiSearch(freshAt(suizenji));
const naoselNear = await atSuizenji("NAOSEL");
assert.equal(naoselNear[0].name, "NAOSEL水前寺整骨院",
  "水前寺駅前では NAOSEL水前寺整骨院が先頭");
// 同じ段の中は距離の昇順、段自体は崩れていないことを全候補で確認。
for (let i = 1; i < naoselNear.length; i++) {
  const prev = naoselNear[i - 1];
  const curr = naoselNear[i];
  assert.ok(prev.matchTier <= curr.matchTier, "段の順序が崩れている");
  if (prev.matchTier === curr.matchTier) {
    assert.ok(
      distanceMeters(suizenji.lat, suizenji.lon, prev) <=
        distanceMeters(suizenji.lat, suizenji.lon, curr),
      "同じ段の中で近い順になっていない",
    );
  }
}
// 並べ替え用の distance が候補オブジェクトに漏れていないこと。
assert.ok(naoselNear.every(place => !("distance" in place)),
  "候補に distance が残っている");

// 3. 古い位置（5分を超えた）は使わない。
const stale = buildPoiSearch({ ...suizenji, at: Date.now() - 300001 });
assert.equal(names(await stale("NAOSEL"))[0], "NAOSELさくら通り整骨院",
  "古い位置では従来の並びに戻る");

// 4. 段の維持：完全一致は、現在地の真上にある弱い一致に負けない。
const toyoko = poiCoord("東横イン 熊本城通町筋");
const atToyoko = buildPoiSearch(freshAt(toyoko));
assert.equal(names(await atToyoko("熊本城"))[0], "熊本城",
  "完全一致の熊本城が、真上の部分一致（東横イン 熊本城通町筋）に負けない");

// 5. 地名ヒントの優先は距離より強い：菊陽にいても「水前寺 NAOSEL」は
// ヒントの合う水前寺が先頭（近い菊陽の店舗が割り込まない）。
const atKikuyo = buildPoiSearch(freshAt(kikuyo));
assert.equal(names(await atKikuyo("水前寺 NAOSEL"))[0], "NAOSEL水前寺整骨院",
  "地名ヒントが距離より優先される");

// --- バス停候補 ---
const tierSource = sliceFunction("stopMatchTier");
const categoriesSource = sliceBetween("const poiCategories = {", "};");
const stopFnSource = sliceFunction("searchStopPlaces", "async function ");
const rawStops = lite.stops.map(stop => ({ ...stop }));
const stopSearch = rawStops.map(stop => ({
  stop,
  search: normalize(`${stop.name}\n${stop.yomi ?? ""}`),
  nameKey: normalize(stop.name),
  yomiKey: normalize(stop.yomi ?? ""),
}));
const ensureGeo = async () => {
  rawStops.forEach((stop, index) => {
    if (geo[index]) { stop.lat = geo[index][0]; stop.lon = geo[index][1]; }
  });
};
function buildStopSearch(lastPosition) {
  return new Function("stopSearch", "normalize", "ensureGeo", "lastPosition",
    `${tierSource}\n${categoriesSource}\n${sliceFunction("distanceMeters")}\n${stopFnSource}\nreturn searchStopPlaces;`,
  )(stopSearch, normalize, ensureGeo, lastPosition);
}
await ensureGeo();
const intlStop = rawStops.find(stop => stop.name === "福岡空港国際線ターミナル");
assert.ok(intlStop, "福岡空港国際線ターミナルが実データにある");

// 6. 位置が無い時は従来の並び（国内線→国際線）。
assert.deepEqual(names(await buildStopSearch(null)("福岡空港")),
  ["福岡空港国内線ターミナル", "福岡空港国際線ターミナル"],
  "位置なしでは従来の並びのまま");
// 7. 国際線の真上にいれば、同じ段の中で国際線が先頭に来る。
assert.deepEqual(names(await buildStopSearch(freshAt(intlStop))("福岡空港")),
  ["福岡空港国際線ターミナル", "福岡空港国内線ターミナル"],
  "現在地に近いターミナルが先頭に来る");

console.log("test-poinear: ok");
