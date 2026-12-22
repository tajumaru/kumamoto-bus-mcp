import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// --- poi.json: カテゴリ検索用の静的施設データ（tools/build-poi.py が生成） ---
// 実行時は端末内でこのデータだけを探すため、空・欠落した生成物を混ぜない
// よう件数と形を検証する。下限は OSM 側の増減で揺れるので実績より
// 十分低く置き、「生成が壊れて空になった」ことだけを検出する。
const poi = JSON.parse(await readFile(new URL("../public/poi.json", import.meta.url), "utf8"));
// build-poi.py の CATEGORIES は JSON としても読める文字列リスト。
const generator = await readFile(new URL("build-poi.py", import.meta.url), "utf8");
const definition = generator.match(/^CATEGORIES\s*=\s*(\[[^\]]*\])/m);
assert.ok(definition, "build-poi.py の CATEGORIES が見つからない");
const poiCategories = JSON.parse(definition[1]);
assert.deepEqual(Object.keys(poi).sort(), [...poiCategories].sort(),
  "poi.json のキーは build-poi.py の CATEGORIES と一致する");
// カテゴリごとの下限。商業施設（mall）は県内のモール・デパート自体が
// 少ないため、他のカテゴリより低く置く。名前検索専用のカテゴリも
// 実績の半分程度に置き、「生成が壊れて空になった」ことを検出する。
const poiMinimums = { hospital: 30, supermarket: 30, convenience: 30, pharmacy: 30, station: 30, school: 30, mall: 10,
  salon: 60,
  hotel: 100, onsen: 100, sightseeing: 100, airport: 3, public: 100, cinema: 10,
  museum: 80, park: 100, sports: 50, worship: 300, cemetery: 10, community: 500,
  postoffice: 300, market: 5,
  bank: 30, diy: 20, electronics: 10, books: 10,
  dentist: 25, drugstore: 20, clothes: 25, variety: 15, bakery: 20, company: 10 };
let poiTotal = 0;
for (const category of poiCategories) {
  const entries = poi[category];
  // 実績のない新カテゴリも空配列は許さない。
  const minimum = Object.prototype.hasOwnProperty.call(poiMinimums, category) ? poiMinimums[category] : 1;
  assert.ok(Array.isArray(entries) && entries.length >= minimum,
    `poi.${category} は${minimum}件以上（現在 ${entries?.length} 件）`);
  entries.forEach((entry, index) => {
    const maxFields = category === "salon" ? 6 : 5;
    assert.ok(Array.isArray(entry) && entry.length >= 3 && entry.length <= maxFields,
      `poi.${category}[${index}] の要素数は3〜${maxFields}`);
    const [name, lat, lon, branch, yomi, address] = entry;
    assert.ok(branch === undefined || typeof branch === "string", `poi.${category}[${index}] の店舗名は文字列`);
    assert.ok(branch !== "" || entry.length >= 5, `poi.${category}[${index}] の店舗名が空なら読みの欄がある`);
    assert.ok(yomi === undefined || (typeof yomi === "string" && (yomi.length > 0 || category === "salon")),
      `poi.${category}[${index}] の読みの形式`);
    assert.ok(entry.length < 6 || (typeof address === "string" && address.trim().length > 0),
      `poi.${category}[${index}] の住所は空でない文字列`);
    assert.ok(typeof name === "string" && name.length > 0, `poi.${category}[${index}] の名前は空でない文字列`);
    // 範囲は build-poi.py の収録範囲に合わせる。OSM 取得分は BBOX
    // （32.35〜33.22 / 130.15〜131.38）内だが、公式補完（EXTRA_PLACES）は
    // 熊本県境まで収録するため、検証範囲は県全域の固定範囲
    // （南32.08・西129.94・北33.22・東131.38）を使う。
    assert.ok(Number.isFinite(lat) && lat >= 32.08 && lat <= 33.22, `poi.${category}[${index}] の緯度が範囲外: ${lat}`);
    assert.ok(Number.isFinite(lon) && lon >= 129.94 && lon <= 131.38, `poi.${category}[${index}] の経度が範囲外: ${lon}`);
  });
  poiTotal += entries.length;
}
assert.ok(poiTotal >= 1000, `poi.json は合計1000件以上（現在 ${poiTotal} 件）`);
// 主要な商業施設が名前で探せること（build-poi.py の NAME_OVERRIDES /
// EXTRA_PLACES で手当てしている分。再生成で落とさないよう固定する）。
for (const landmark of ["サクラマチ熊本", "アミュプラザ熊本"]) {
  assert.ok(poi.mall.some(([name]) => name === landmark), `poi.mall に ${landmark} がある`);
}
// 名前検索専用カテゴリの代表施設（build-poi.py の NAME_OVERRIDES /
// EXTRA_PLACES / leisure=garden 収録で手当てしている分。再生成で
// 落とさないよう固定する）。
for (const [category, landmark] of [
  ["hotel", "ホテル日航熊本"],
  ["onsen", "湯らっくす"],
  ["sightseeing", "熊本城"],
  ["sightseeing", "水前寺成趣園"],
  ["airport", "阿蘇くまもと空港"],
  ["public", "熊本中央警察署"],
  ["public", "熊本市消防局健軍消防署"],
  ["bank", "日本政策金融公庫 熊本支店"],
  ["company", "株式会社RKKCS"],
  ["company", "株式会社熊本計算センター"],
]) {
  assert.ok(poi[category].some(([name]) => name === landmark),
    `poi.${category} に ${landmark} がある`);
}
// 名前違いの重複除け（build-poi.py の dedupe_by_name）の固定：正式名と
// 略称で二重登録された施設は1件に寄っていること。判定は生成側と揃える
// （同カテゴリ・50m以内・短い名前が長い名前の先頭か末尾に一致し、残りに
// 「店」を含まない）。誤爆ガードの代表例として、複合施設そのものと
// 入居店舗は両方残ること。
const poiDistanceM = (a, b) => {
  const lat1 = a[1] * Math.PI / 180, lon1 = a[2] * Math.PI / 180;
  const lat2 = b[1] * Math.PI / 180, lon2 = b[2] * Math.PI / 180;
  const x = (lon2 - lon1) * Math.cos((lat1 + lat2) / 2);
  return 6371000 * Math.hypot(x, lat2 - lat1);
};
const poiContainment = (nameA, nameB) => {
  if (nameA === nameB || nameA.length === nameB.length) return false;
  const [short, long] = nameA.length < nameB.length ? [nameA, nameB] : [nameB, nameA];
  if (short.length < 3) return false;
  let rest;
  if (long.startsWith(short)) rest = long.slice(short.length);
  else if (long.endsWith(short)) rest = long.slice(0, -short.length);
  else return false;
  return !rest.includes("店");
};
assert.deepEqual(
  poi.hospital.filter(([name]) => name.includes("高野病院")).map(([name]) => name),
  ["高野会高野病院"],
  "poi.hospital の高野病院は正式名の1件だけ");
const daisoTazaki = poi.supermarket.find(([name]) => name === "ダイソー イオンタウン熊本田崎店");
assert.ok(daisoTazaki, "poi.supermarket に ダイソー イオンタウン熊本田崎店 がある");
assert.ok(poi.supermarket.some((entry) => entry[0] === "イオン" && poiDistanceM(entry, daisoTazaki) <= 50),
  "ダイソーと同じ複合施設の イオン も別エントリで残る");
for (const category of poiCategories) {
  const entries = poi[category];
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      assert.ok(
        !(poiDistanceM(entries[i], entries[j]) <= 50 && poiContainment(entries[i][0], entries[j][0])),
        `poi.${category} に名前違いの近接重複が残っている: ${entries[i][0]} / ${entries[j][0]}`);
    }
  }
}

console.log(`test-data-poi: OK（施設 ${poiTotal} 件を確認）`);
