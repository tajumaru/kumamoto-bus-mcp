// public/data.json と public/trip-map.json の整合性テスト。
// 時刻表データの入れ替え時に、参照切れや範囲外の index が混ざっていないか検証する。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const dataText = await readFile(new URL("../public/data.json", import.meta.url), "utf8");
const data = JSON.parse(dataText);
const tripMap = JSON.parse(await readFile(new URL("../public/trip-map.json", import.meta.url), "utf8"));
const routeMap = JSON.parse(await readFile(new URL("../public/route-map.json", import.meta.url), "utf8"));
const liteText = await readFile(new URL("../public/stops-lite.json", import.meta.url), "utf8");
const lite = JSON.parse(liteText);
const routesInfo = JSON.parse(await readFile(new URL("../public/stops-routes.json", import.meta.url), "utf8"));
const geoInfo = JSON.parse(await readFile(new URL("../public/stops-geo.json", import.meta.url), "utf8"));

const { stops, routes, heads, groups, trips, times } = data;

// --- 基本構造 ---
for (const [name, value] of Object.entries({ stops, routes, heads, groups, trips })) {
  assert.ok(Array.isArray(value) && value.length > 0, `${name} は空でない配列`);
}
assert.ok(times && typeof times === "object" && !Array.isArray(times), "times はオブジェクト");
assert.ok(Object.keys(times).length > 0, "times は空でない");

// バス停 id の一意性と、id → index の対応
const stopIndexById = new Map();
stops.forEach((stop, index) => {
  assert.equal(typeof stop.id, "string", `stops[${index}].id は文字列`);
  assert.ok(stop.id.length > 0, `stops[${index}].id は空でない`);
  assert.ok(!stopIndexById.has(stop.id), `バス停 id が重複: ${stop.id}`);
  stopIndexById.set(stop.id, index);
  assert.equal(typeof stop.name, "string", `stops[${index}].name は文字列`);
  assert.equal(typeof stop.yomi, "string", `stops[${index}].yomi は文字列`);
  assert.ok(stop.yomi.length > 0, `stops[${index}].yomi は空でない`);
});

// 運行日グループ
groups.forEach((group, index) => {
  assert.equal(typeof group.slug, "string", `groups[${index}].slug`);
  assert.match(group.mask, /^[01]{7}$/, `groups[${index}].mask は 0/1 の7文字`);
  assert.match(group.start, /^\d{8}$/, `groups[${index}].start は YYYYMMDD`);
  assert.match(group.end, /^\d{8}$/, `groups[${index}].end は YYYYMMDD`);
  assert.ok(group.start <= group.end, `groups[${index}] は start <= end`);
});

// --- trips: stop index の範囲と時刻の単調性 ---
trips.forEach((trip, tripIndex) => {
  assert.ok(Array.isArray(trip) && trip.length > 0, `trips[${tripIndex}] は空でない配列`);
  let previous = -1;
  trip.forEach(([stopIndex, minutes], callIndex) => {
    assert.ok(Number.isInteger(stopIndex) && stopIndex >= 0 && stopIndex < stops.length,
      `trips[${tripIndex}][${callIndex}] の stop index が範囲外: ${stopIndex}`);
    assert.ok(Number.isFinite(minutes) && minutes >= 0,
      `trips[${tripIndex}][${callIndex}] の時刻が不正: ${minutes}`);
    assert.ok(minutes >= previous, `trips[${tripIndex}] の時刻が逆行している`);
    previous = minutes;
  });
});

// 便ごとの「stopIndex:minutes」集合（times からの相互参照チェック用）
const tripCallSets = trips.map(trip => new Set(trip.map(([si, m]) => `${si}:${m}`)));

// --- times: キーと各行の参照整合性 ---
let rowCount = 0;
for (const [stopId, byGroup] of Object.entries(times)) {
  const stopIndex = stopIndexById.get(stopId);
  assert.ok(stopIndex !== undefined, `times のキーが実在しないバス停: ${stopId}`);
  for (const [groupKey, rows] of Object.entries(byGroup)) {
    const groupIndex = Number(groupKey);
    assert.ok(Number.isInteger(groupIndex) && groupIndex >= 0 && groupIndex < groups.length,
      `times[${stopId}] のグループ index が範囲外: ${groupKey}`);
    for (const row of rows) {
      assert.equal(row.length, 4, `times[${stopId}][${groupKey}] の行は4要素`);
      const [minutes, routeIndex, headIndex, tripIndex] = row;
      assert.ok(Number.isFinite(minutes) && minutes >= 0, "times の時刻が不正");
      assert.ok(routeIndex >= 0 && routeIndex < routes.length, `route index が範囲外: ${routeIndex}`);
      assert.ok(headIndex >= 0 && headIndex < heads.length, `head index が範囲外: ${headIndex}`);
      assert.ok(tripIndex >= 0 && tripIndex < trips.length, `trip index が範囲外: ${tripIndex}`);
      assert.ok(tripCallSets[tripIndex].has(`${stopIndex}:${minutes}`),
        `times[${stopId}] の行が trips[${tripIndex}] の停車と一致しない`);
      rowCount++;
    }
  }
}

// --- trip-map: 版番号つきで、trips と同じ並びで便 ID を引けること ---
// 対応表は時刻表の配列番号で引くため、版がずれた表は別の便を指す。
// 時刻表本体と版が一致していることをここでも確かめる。
assert.equal(tripMap.version, data.version, "trip-map の版は時刻表と一致する");
assert.ok(Array.isArray(tripMap.entries), "trip-map の entries は配列");
const tripMapEntries = tripMap.entries;
assert.equal(tripMapEntries.length, trips.length, "trip-map の件数は trips と一致する");
tripMapEntries.forEach((entries, index) => {
  assert.ok(Array.isArray(entries), `trip-map[${index}] は配列`);
  for (const entry of entries) {
    assert.ok(Array.isArray(entry) && typeof entry[0] === "string" && entry[0].length > 0,
      `trip-map[${index}] の各エントリは [便ID, ...]`);
    if (entry.length > 1) {
      assert.ok(Array.isArray(entry[1]) || (entry[1] && typeof entry[1] === "object"),
        `trip-map[${index}] の2要素目は sequence の対応表`);
    }
  }
});

// --- route-map: 版番号つきで、routes と同じ並びであること ---
assert.equal(routeMap.version, data.version, "route-map の版は時刻表と一致する");
assert.ok(Array.isArray(routeMap.entries), "route-map の entries は配列");
assert.equal(routeMap.entries.length, routes.length, "route-map の件数は routes と一致する");

// --- stops-lite.json: 起動時に先読みする検索用コアが data.json と一致すること ---
// lite は検索用コアだけを持ち、trips / times / 路線情報 / 緯度経度を含まない。
// stops は空の pf を省き、緯度経度を除いた形で入っているので、
// 比較時は data 側も揃える。路線情報は stops-routes.json、緯度経度は
// stops-geo.json に分かれており、版は3ファイルとも本体と一致する。
assert.deepEqual(Object.keys(lite).sort(), ["chunkCount", "stops", "tripChunkCount", "tripCount", "version"]);
assert.match(dataText, /^\{"version":"[a-f0-9]{64}",/);
const content = dataText.replace(/^\{"version":"[a-f0-9]{64}",/, "{");
assert.equal(data.version, createHash("sha256").update(content).digest("hex"), "本体の版は内容と一致する");
assert.equal(lite.version, data.version, "軽量版と本体の版が一致する");
const slimStops = stops.map(stop => {
  const { lat, lon, pf, ...rest } = stop;
  return stop.pf ? { ...rest, pf } : rest;
});
assert.deepEqual(lite.stops, slimStops, "stops-lite.json の stops が data.json と一致しない（build-lite.mjs の再実行が必要）");
assert.ok(lite.stops.every(stop => !("lat" in stop) && !("lon" in stop)), "lite の stops に緯度経度は含めない");
assert.deepEqual(Object.keys(routesInfo).sort(), ["groups", "heads", "routes", "stopRoutes", "version"]);
assert.equal(routesInfo.version, data.version, "stops-routes.json と本体の版が一致する");
assert.deepEqual(routesInfo.routes, routes, "stops-routes.json の routes が data.json と一致しない");
assert.deepEqual(routesInfo.heads, heads, "stops-routes.json の heads が data.json と一致しない");
assert.deepEqual(routesInfo.groups, groups, "stops-routes.json の groups が data.json と一致しない");
assert.equal(routesInfo.stopRoutes.length, stops.length, "stopRoutes はバス停と同数");
assert.deepEqual(Object.keys(geoInfo).sort(), ["geo", "version"]);
assert.equal(geoInfo.version, data.version, "stops-geo.json と本体の版が一致する");
assert.deepEqual(geoInfo.geo, stops.map(stop => [stop.lat, stop.lon]), "stops-geo.json の緯度経度が data.json と一致しない");
assert.deepEqual(
  lite.stops.map(({ id }, i) => [id, ...geoInfo.geo[i]]),
  stops.map(({ id, lat, lon }) => [id, lat, lon]),
  "停留所IDと座標の組み合わせが data.json と一致しない",
);
assert.ok(Buffer.byteLength(liteText) < 1200 * 1024,
  `stops-lite.json は 1200KiB 以下（現在 ${Buffer.byteLength(liteText)} バイト）`);

// --- 分割ファイルの版・範囲・重複・欠落を確認する ---
assert.equal(lite.tripCount, trips.length);
assert.equal(lite.chunkCount, 32);
assert.equal(lite.tripChunkCount, 256);
for (const [kind, expected, indices, total, chunkCount] of [
  ["times", times, key => stopIndexById.get(key), stops.length, lite.chunkCount],
  ["trips", Object.assign({}, trips), Number, trips.length, lite.tripChunkCount],
]) {
  const merged = {};
  for (let bucket = 0; bucket < chunkCount; bucket++) {
    const file = new URL(`../public/${kind}-chunks/${kind}-${bucket}.json`, import.meta.url);
    const chunk = JSON.parse(await readFile(file, "utf8"));
    assert.equal(chunk.version, data.version);
    assert.deepEqual(Object.keys(chunk).sort(), [kind, "version"]);
    for (const [key, value] of Object.entries(chunk[kind])) {
      const index = indices(key);
      assert.ok(Number.isInteger(index) && index >= 0 && index < total);
      assert.equal(Math.floor(index * chunkCount / total), bucket);
      assert.ok(!Object.hasOwn(merged, key), `${kind}: ${key} が複数のファイルに存在する`);
      merged[key] = value;
    }
  }
  assert.deepEqual(merged, expected);
}

// --- fares: flat（均一運賃）+ zones/base/over（区間運賃）の形と範囲 ---
const fares = JSON.parse(await readFile(new URL("../public/fares.json", import.meta.url), "utf8"));
assert.ok(fares && typeof fares === "object" && !Array.isArray(fares), "fares はオブジェクト");
// 運賃表は停留所・路線の並び順に index で結びつくため、どの版の時刻表に
// 合わせて作ったか（dataVersion）が本体の版と一致しなければ、件数や
// 範囲が同じでも別の運賃を出すおそれがある。ずれていたら作り直す。
assert.equal(fares.dataVersion, data.version,
  "fares.dataVersion が data.json の版と一致しない（build-fares.py の再実行が必要）");
for (const [key, price] of Object.entries(fares.flat ?? {})) {
  const index = Number(key);
  assert.ok(Number.isInteger(index) && index >= 0 && index < routes.length, `fares.flat のキー ${key} は路線 index の範囲内`);
  assert.ok(Number.isInteger(price) && price > 0, `fares.flat[${key}] は正の整数（円）`);
}
assert.ok(Array.isArray(fares.zones) && fares.zones.length === stops.length, "fares.zones はバス停と同数");
const zoneCount = Math.max(...fares.zones) + 1;
for (const zone of fares.zones) {
  assert.ok(Number.isInteger(zone) && zone >= 0 && zone < zoneCount, "fares.zones の要素はゾーン index の範囲内");
}
const checkZoneTable = (table, allowZero, label) => {
  for (const [oz, dests] of Object.entries(table ?? {})) {
    assert.ok(Number.isInteger(Number(oz)) && Number(oz) >= 0 && Number(oz) < zoneCount, `${label} の乗車ゾーン ${oz} は範囲内`);
    for (const [dz, price] of Object.entries(dests)) {
      assert.ok(Number.isInteger(Number(dz)) && Number(dz) >= 0 && Number(dz) < zoneCount, `${label} の降車ゾーン ${dz} は範囲内`);
      assert.ok(Number.isInteger(price) && (allowZero ? price >= 0 : price > 0), `${label}[${oz}][${dz}] は${allowZero ? "0以上" : "正"}の整数（円）`);
    }
  }
};
checkZoneTable(fares.base, false, "fares.base");
for (const [key, table] of Object.entries(fares.over ?? {})) {
  const index = Number(key);
  assert.ok(Number.isInteger(index) && index >= 0 && index < routes.length, `fares.over のキー ${key} は路線 index の範囲内`);
  checkZoneTable(table, true, `fares.over[${key}]`);
}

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

console.log(`test-data: OK（バス停 ${stops.length} 件、便 ${trips.length} 件、times ${rowCount} 行の参照整合性、施設 ${poiTotal} 件を確認）`);
