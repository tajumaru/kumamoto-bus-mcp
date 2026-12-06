import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("../public/js/places.js", import.meta.url), "utf8");
const [nearestMapPickStop, nearbyMapPickFacilities, mapPickWalkMinutes] = runInNewContext(
  source + "\n;[nearestMapPickStop, nearbyMapPickFacilities, mapPickWalkMinutes]", {
    $: () => ({ addEventListener() {} }),
    document: { addEventListener() {} },
  });

const east = { name: "東", lat: 32.8, lon: 130.71 };
const west = { name: "西", lat: 32.8, lon: 130.70 };
const stops = [{ lat: 32.8 }, { lat: NaN, lon: 130.70 }, east, west];
assert.equal(nearestMapPickStop([], 32.8, 130.70), null);
assert.equal(nearestMapPickStop(stops.slice(0, 2), 32.8, 130.70), null);

const exact = nearestMapPickStop(stops, 32.8, 130.70);
assert.equal(exact.stop, west);
assert.equal(exact.distance, 0);

const nearby = nearestMapPickStop(stops, 32.8, 130.709);
assert.equal(nearby.stop, east);
assert.equal(Math.round(nearby.distance), 93);
assert.equal(nearestMapPickStop([east, { ...east }], 32.8, 130.71).stop, east);
console.log("test-mappick: OK（最寄り順・直線距離・座標欠損・同距離）");

// --- 地図ピッカーの施設ピン（300m以内・近い順・最大6件） ---
// 緯度 0.001° ≒ 111m として、中心 (32.8, 130.70) からの距離で組む。
const facility = (name, dLat) => ({ name, lat: 32.8 + dLat, lon: 130.70 });
const entries = [
  facility("遠い", 0.0028),      // 約311m：半径の外
  facility("近い", 0.0005),      // 約56m
  facility("中ほど", 0.0015),    // 約167m
  facility("際どい内側", 0.0026), // 約289m：半径の中
  { name: "座標なし", lat: NaN, lon: 130.70 },
  { name: "座標欠け", lon: 130.70 },
  null,
];
const found = nearbyMapPickFacilities(entries, 32.8, 130.70);
assert.deepEqual([...found.map(({ entry }) => entry.name)], ["近い", "中ほど", "際どい内側"]);
assert.ok(found[0].distance < found[1].distance && found[1].distance < found[2].distance);
assert.ok(found.every(({ distance }) => distance <= 300));
assert.equal(nearbyMapPickFacilities([], 32.8, 130.70).length, 0);
assert.equal(nearbyMapPickFacilities(null, 32.8, 130.70).length, 0);

// 7件以上あっても近い順に6件まで。
const many = Array.from({ length: 8 }, (_, i) => facility(`施設${i}`, 0.0002 * (i + 1)));
const six = nearbyMapPickFacilities(many, 32.8, 130.70);
assert.equal(six.length, 6);
assert.equal(six[0].entry.name, "施設0");
assert.equal(six[5].entry.name, "施設5");
console.log("test-mappick: OK（施設ピン：半径300m・近い順・最大6件・座標欠損）");

// --- 配線の固定（ピッカー本体に施設ピンが組み込まれていること） ---
assert.ok(source.includes("loadPoiData()"), "places.js が施設データを読み込んでいない");
assert.ok(source.includes("poiIndexFor(poiData)"), "places.js が施設の索引を使っていない");
assert.ok(source.includes("map-poi-pin"), "places.js に施設ピンの見た目がない");
assert.ok(source.includes("pickedFacility"), "places.js に施設タップの選択がない");
console.log("test-mappick: OK（施設ピンの配線）");

// --- 歩く線の徒歩分（直線距離 ÷ 80m/分・切り上げ・最小1分） ---
assert.equal(mapPickWalkMinutes(0), 1);
assert.equal(mapPickWalkMinutes(39), 1);
assert.equal(mapPickWalkMinutes(80), 1);
assert.equal(mapPickWalkMinutes(81), 2);
assert.equal(mapPickWalkMinutes(800), 10);
console.log("test-mappick: OK（歩く線の徒歩分）");

// --- 配線の固定（ピッカー本体に歩く線が組み込まれていること） ---
assert.ok(source.includes("resolveWalkLatLngs"), "places.js が行き方案内と同じ徒歩ルート解決を使っていない");
assert.ok(source.includes("mapWalkPane"), "places.js に歩く線の pane がない");
assert.ok(source.includes("map-walk-label"), "places.js に徒歩チップの見た目がない");
assert.ok(source.includes("#cf3a00"), "places.js の歩く線が濃いオレンジ（#cf3a00）でない");
assert.ok(source.includes("徒歩の道なりを取得できないため、直線で表示しています。"),
  "places.js に徒歩ルート失敗時の扱い（破線＋その旨）がない");
console.log("test-mappick: OK（歩く線の配線）");
