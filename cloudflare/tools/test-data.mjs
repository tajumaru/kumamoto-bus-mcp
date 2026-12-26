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
const tripMeta = new Map();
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
      if (!tripMeta.has(tripIndex)) {
        tripMeta.set(tripIndex, { routeIndex, headIndex, groups: new Set() });
      }
      tripMeta.get(tripIndex).groups.add(groupIndex);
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
const arrivals = {};
for (const [kind, expected, indices, total, chunkCount] of [
  ["arrivals", null, key => stopIndexById.get(key), stops.length, lite.chunkCount],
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
  if (kind === "arrivals") {
    for (const { id } of stops) assert.ok(Array.isArray(merged[id]), `arrivals ${id} が配列でないか欠落`);
    Object.assign(arrivals, merged);
  } else {
    assert.deepEqual(merged, expected);
  }
}

// 便と停車位置の組は一意。同じ停留所への再訪も別の行として消し込む。
const expectedCalls = stops.map(() => new Map());
const expectedRoutes = stops.map(() => new Map());
trips.forEach((calls, trip) => {
  const meta = tripMeta.get(trip);
  if (!meta) return; // times にない便は索引の対象外
  const groups = [...meta.groups];
  calls.forEach(([stop, minutes, noDrop = 0], position) => {
    const key = `trip=${trip} position=${position}`;
    expectedCalls[stop].set(key, [trip, position, minutes, meta.routeIndex, meta.headIndex, groups, noDrop]);
    expectedRoutes[stop].set(meta.routeIndex, key);
  });
});
stops.forEach(({ id }, index) => {
  const calls = expectedCalls[index];
  for (const row of arrivals[id]) {
    const key = `trip=${row[0]} position=${row[1]}`;
    assert.deepEqual(row, calls.get(key), `arrivals ${id} ${key}`);
    calls.delete(key);
  }
  if (calls.size) assert.fail(`arrivals ${id} 欠落: ${calls.keys().next().value}`);

  const routes = expectedRoutes[index];
  const actual = routesInfo.stopRoutes[index];
  for (const [route, key] of routes) {
    assert.ok(actual.includes(route), `stopRoutes ${id} route=${route} 欠落: ${key}`);
  }
  assert.deepEqual([...actual].sort((a, b) => a - b), [...routes.keys()].sort((a, b) => a - b),
    `stopRoutes ${id} 余分な路線または重複`);
});

// 待つココの実装同士を比較する。分割側には times と trips を渡さない。
const departures = await readFile(new URL("../public/js/departures.js", import.meta.url), "utf8");
const pickupSource = departures.slice(departures.indexOf("function callAllowsDrop("),
  departures.indexOf("function pickupTiming("));
const makePickup = new Function("data", "timetableChunks", "stopIndexById", "ensureTripsFor", `
  const routeInfoReady = true;
  const ensureRouteInfo = () => null;
  const ensureArrivalsForStops = () => null;
  const stopsByName = new Map();
  for (const { name, id } of data.stops) {
    if (!stopsByName.has(name)) stopsByName.set(name, []);
    stopsByName.get(name).push(id);
  }
  ${pickupSource}
  return loadPickupCalls;
`);
const scan = makePickup(data, null);
let requested;
const lookup = makePickup({ stops, groups, arrivals }, {}, stopIndexById, indices => {
  requested = indices;
});
let hasDropOnly = false;
for (const name of ["熊本駅前", "原水駅（終点）", "桜町バスターミナル", "水道町"]) {
  const expected = await scan(name);
  assert.ok(expected.length > 0, name);
  assert.deepEqual(await lookup(name), expected, name);
  assert.deepEqual(requested, expected.map(call => call.index));
  if (name === "桜町バスターミナル") assert.ok(new Set(expected.map(c => c.stopId)).size > 1);
  if (name === "原水駅（終点）") assert.ok(expected.every(c => c.position === trips[c.index].length - 1));
  const departing = new Set(expected.map(c => c.stopId));
  const keys = new Set();
  for (const id of departing) {
    for (const rows of Object.values(times[id])) {
      for (const [minute, , , index] of rows) keys.add([id, minute, index].join());
    }
  }
  hasDropOnly ||= expected.some(c => c.position < trips[c.index].length - 1 &&
    !keys.has([c.stopId, c.minutes, c.index].join()));
  console.log(name, expected.length);
}
assert.ok(hasDropOnly, "終点以外の降車専用停車も比較する");

// --- fares: flat（均一運賃）+ zones/base/over（区間運賃）の形と範囲 ---
const fares = JSON.parse(await readFile(new URL("../public/fares-index.json", import.meta.url), "utf8"));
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
assert.equal(fares.bucketCount, 32);
fares.base = {};
fares.over = {};
for (let n = 0; n < fares.bucketCount; n++) {
  const path = new URL(`../public/fares-buckets/fares-${n}.json`, import.meta.url);
  const bucket = JSON.parse(await readFile(path, "utf8"));
  assert.equal(bucket.dataVersion, data.version);
  for (const table of [bucket.base, ...Object.values(bucket.over)]) {
    for (const origin of Object.keys(table)) assert.equal(Number(origin) % fares.bucketCount, n);
  }
  Object.assign(fares.base, bucket.base);
  for (const [route, rows] of Object.entries(bucket.over)) Object.assign(fares.over[route] ??= {}, rows);
}
checkZoneTable(fares.base, false, "fares.base");
for (const [key, table] of Object.entries(fares.over ?? {})) {
  const index = Number(key);
  assert.ok(Number.isInteger(index) && index >= 0 && index < routes.length, `fares.over のキー ${key} は路線 index の範囲内`);
  checkZoneTable(table, true, `fares.over[${key}]`);
}

console.log(`test-data: OK（バス停 ${stops.length} 件、便 ${trips.length} 件、times ${rowCount} 行の参照整合性を確認）`);
