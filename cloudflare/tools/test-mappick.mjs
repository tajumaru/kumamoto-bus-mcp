import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("../public/js/places.js", import.meta.url), "utf8");
const poiSource = await readFile(new URL("../public/js/poi.js", import.meta.url), "utf8");
const partsStart = poiSource.indexOf("function placeLabelParts");
const placeLabelPartsSource =
  poiSource.slice(partsStart, poiSource.indexOf("\n}\n", partsStart) + 3);
const [nearestMapPickStop, nearestMapPickFacility, nearbyMapPickFacilities, clusteredMapPickFacilities] = runInNewContext(
  source + "\n;[nearestMapPickStop, nearestMapPickFacility, nearbyMapPickFacilities, clusteredMapPickFacilities]", {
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
const inside = facility("49m", 49 / 111195);
const outside = facility("51m", 51 / 111195);
const closer = facility("10m", 10 / 111195);
const snap = entries => nearestMapPickFacility(entries, 32.8, 130.70, 50);
assert.equal(snap([inside]), inside);
assert.equal(snap([outside]), null);
assert.equal(snap([inside, closer]), closer);
assert.equal(snap(null), null);
assert.equal(snap([null, inside, { ...inside }]), inside);
assert.equal(nearestMapPickFacility([inside], 32.8, 130.70, 40), null);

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

// --- 密集タップ補助の対象抽出（半径80m・近い順・最大6件） ---
const clusterEntries = [
  facility("中心", 0),          // 0m
  facility("近い", 0.0003),     // 約33m
  facility("際どい内側", 0.0007), // 約78m：半径の中
  facility("際どい外側", 0.0008), // 約89m：半径の外
  facility("遠い", 0.002),      // 約222m：ピンは出るが密集には入らない
  { name: "座標なし", lat: NaN, lon: 130.70 },
  null,
];
const cluster = clusteredMapPickFacilities(clusterEntries, 32.8, 130.70);
assert.deepEqual([...cluster.map(({ entry }) => entry.name)], ["中心", "近い", "際どい内側"]);
assert.ok(cluster.every(({ distance }) => distance <= 80));
assert.equal(clusteredMapPickFacilities([], 32.8, 130.70).length, 0);
assert.equal(clusteredMapPickFacilities(null, 32.8, 130.70).length, 0);
// 孤立した施設は1件だけ返る（シートを出さず従来どおり即選びになる側）。
assert.equal(clusteredMapPickFacilities([facility("単独", 0)], 32.8, 130.70).length, 1);
console.log("test-mappick: OK（密集抽出：半径80m・近い順・座標欠損・単独は1件）");

// DOM と Leaflet の境界を代用し、実際のクリックハンドラと出発地選択を通す。
const routeSource = await readFile(new URL("../public/js/route.js", import.meta.url), "utf8");
const originSource = routeSource.slice(0, routeSource.indexOf('$("route-geo-button")'));
const nodes = new Map();
const $ = id => {
  if (!nodes.has(id)) {
    const classes = new Set();
    nodes.set(id, {
      hidden: true,
      classList: {
        add: name => classes.add(name),
        remove: name => classes.delete(name),
        contains: name => classes.has(name),
      },
      children: [],
      addEventListener(type, handler) { this[type] = handler; },
      replaceChildren(...children) { this.children = children; },
      append(...children) { this.children.push(...children); },
      querySelectorAll() { return []; },
      setAttribute() {},
      focus() {},
    });
  }
  return nodes.get(id);
};

function eventTarget() {
  const handlers = new Map();
  return {
    on(type, handler) { handlers.set(type, handler); return this; },
    off(type, handler) {
      if (handlers.get(type) === handler) handlers.delete(type);
      return this;
    },
    fire(type, event) { handlers.get(type)?.(event); },
  };
}

const map = {
  ...eventTarget(),
  layers: [],
  attributionControl: { setPrefix() {} },
  invalidateSize() {},
  fitBounds() {},
};
function layer(kind) {
  return {
    kind,
    addTo(parent) { parent.layers.push(this); this.parent = parent; return this; },
    remove() { this.parent.layers = this.parent.layers.filter(item => item !== this); },
    bindTooltip(content, options) { this.tooltip = { content, options }; return this; },
  };
}

const tap = { lat: 32.8, lng: 130.7049 };
const shop = { name: "施設", lat: tap.lat, lon: 130.7051 };
let poiEntries = [shop];
let geolocation;
let renderedOrigin;
const readOrigin = runInNewContext(originSource + placeLabelPartsSource + source + "\n;() => routeOrigin", {
  $,
  document: { body: { style: {} }, addEventListener() {} },
  L: {
    map: () => map,
    tileLayer: () => layer("tiles"),
    layerGroup: () => ({
      ...layer("group"), layers: [],
      clearLayers() { this.layers = []; },
    }),
    divIcon: options => options,
    marker: ([lat, lng], options) => ({
      ...eventTarget(),
      ...layer("marker"),
      options,
      position: { lat, lng },
      getLatLng() { return this.position; },
      setLatLng(position) {
        this.position = Array.isArray(position) ? { lat: position[0], lng: position[1] } : position;
        this.fire("move");
        return this;
      },
    }),
    polyline: () => layer("polyline"),
    tooltip: options => ({ ...layer("tooltip"), options }),
  },
  ensureLeaflet: async () => true,
  loadPoiData: async () => poiEntries,
  poiIndexFor: entries => entries,
  data: { stops: [east, west] },
  ensureGeo: () => null,
  currentPosition: async () => null,
  placeRequest: null,
  hideDutyBlock() {},
  hideRainRadarUi() {},
  lockBodyScroll() {},
  unlockBodyScroll() {},
  clearStatusError() {},
  // 本物と同じく、文を入れて要素を出すところまでを再現する
  // （帯クラスとスクロールは このハーネスでは扱わない）。
  showStatusError(el, text) { el.textContent = text; el.hidden = false; },
  stopsByName: new Map([[east.name, ["east"]], [west.name, ["west"]]]),
  selection: null,
  element: (tag, text, className) => ({
    tag, text, className,
    children: [],
    append(...children) { this.children.push(...children); },
    addEventListener(type, handler) { this[type] = handler; },
    setAttribute() {},
  }),
  placeLabelOf: place => place.label ?? place.name,
  navigator: { geolocation: {
    getCurrentPosition(success, failure) { geolocation = { success, failure }; },
  } },
  renderRouteResults() { renderedOrigin = readOrigin(); },
});

const trigger = $("place-map-pick");
const bar = $("place-map-nearest");
const openPicker = async () => {
  trigger.click({ currentTarget: trigger });
  await new Promise(resolve => setImmediate(resolve));
};
const assertBar = text => {
  assert.equal(bar.textContent, text);
  assert.equal(bar.title, text);
};
const assertPickerLayers = facilityNames => {
  const [tiles, group] = map.layers;
  assert.equal(map.layers.length, 2);
  assert.equal(tiles.kind, "tiles");
  assert.equal(group.kind, "group");
  assert.deepEqual(group.layers.map(item => item.kind), ["marker", "group"]);
  const [pin, facilities] = group.layers;
  assert.equal(pin.tooltip, undefined);
  assert.deepEqual(facilities.layers.map(item => item.kind), facilityNames.map(() => "marker"));
  assert.deepEqual(
    facilities.layers.map(({ tooltip }) => [tooltip.content.text, tooltip.options.className]),
    facilityNames.map(name => [name, "map-poi-label"]),
  );
};

const freeTap = { lat: tap.lat, lng: 130.704 };
await openPicker();
map.fire("click", { latlng: tap, originalEvent: {} });
assert.equal(map.layers[1].layers[0].getLatLng().lng, shop.lon);
assertBar("降りるバス停（候補）：東");
map.fire("click", { latlng: freeTap, originalEvent: {} });
assertBar("降りるバス停（候補）：西");
assertPickerLayers(["施設"]);

assert.match($("place-map-status").textContent, /施設のピン/);
const dragged = map.layers[1].layers[0];
dragged.fire("dragstart");
for (let i = 0; i < 20; i++) dragged.setLatLng([32.8, 130.71]);
assertBar("降りるバス停（候補）：西");
assertPickerLayers(["施設"]);
assert.equal($("place-map-confirm").disabled, true);
dragged.fire("dragend");
assertBar("降りるバス停（候補）：東");
assertPickerLayers([]);
assert.equal($("place-map-confirm").disabled, false);
map.fire("click", { latlng: freeTap, originalEvent: {} });

const facilityPin = map.layers[1].layers[1].layers[0];
const originalEvent = {};
facilityPin.fire("click", { originalEvent });
map.fire("click", { latlng: freeTap, originalEvent });
assertBar("降りるバス停（候補）：東");
assertPickerLayers(["施設"]);
map.fire("click", { latlng: freeTap, originalEvent: {} });
assertBar("降りるバス停（候補）：西");
facilityPin.fire("click", { originalEvent: {} });
assertBar("降りるバス停（候補）：東");
console.log("test-mappick: OK（バー全文・施設タップの伝播・地図レイヤー）");

dragged.fire("dragstart");
dragged.setLatLng([tap.lat, tap.lng]);
assert.equal(dragged.getLatLng().lng, tap.lng);
dragged.fire("dragend");
assert.equal(dragged.getLatLng().lng, shop.lon);

function confirmPicker() {
  $("nearby").children = ["前回の周辺バス停"];
  $("nearby-heading").hidden = false;
  geolocation = undefined;
  assert.equal($("place-map-confirm").disabled, false);
  const modal = $("place-map-modal");
  modal.classList.add("home-place-map");
  $("place-map-confirm").click();
  assert.equal(modal.hidden, true);
  assert.equal(modal.classList.contains("home-place-map"), false);
  assert.deepEqual($("nearby").children, []);
  assert.equal($("nearby-heading").hidden, true);
  assert.equal($("route-panel").hidden, false);
  assert.equal($("route-origin-form").hidden, true);
  assert.ok(geolocation);
}

confirmPicker();
// 行き先の名前は薄い状態文ではなく行き先カードが担う。地図ピッカー
// 確定では状態文は重ねず隠し、カードに選んだ施設名が出る。
assert.equal($("place-status").hidden, true);
assert.equal($("place-status").textContent, "");
assert.equal($("place-actions").hidden, false);
assert.equal($("place-actions-name").textContent, "施設");
geolocation.success({ coords: { latitude: west.lat, longitude: west.lon } });
assert.equal(renderedOrigin, readOrigin());
assert.equal(renderedOrigin.name, west.name);
assert.equal(renderedOrigin.lat, west.lat);
assert.equal(renderedOrigin.lon, west.lon);
assert.equal(renderedOrigin.geo, true);
assert.equal($("route-origin-form").hidden, true);

for (const code of [1, 2]) {
  await openPicker();
  confirmPicker();
  geolocation.failure({ code });
  assert.equal(readOrigin(), null);
  assert.equal($("route-origin-form").hidden, false);
  assert.equal($("route-origin-status").hidden, false);
}
console.log("test-mappick: OK（確定後の周辺一覧・現在地での出発地選択・手入力への切り替え）");

// --- 密集タップ：シートが出て、名前で選べる ---
// tap の近くに3件（80m以内）＋少し離れた1件（ピンは出るが密集の外）。
const school = { name: "A小学校", lat: tap.lat, lon: 130.7050 };
const hospital = { name: "B病院", lat: tap.lat + 0.0003, lon: 130.7050 };
const shopC = { name: "店C", branch: "駅前店", lat: tap.lat + 0.0006, lon: 130.7050 };
const shopD = { name: "店D", lat: tap.lat + 0.002, lon: 130.7050 };
poiEntries = [shopD, shopC, hospital, school];

await openPicker();
map.fire("click", { latlng: freeTap, originalEvent: {} });
// 300m以内のピンは近い順に4件すべて出る。
const clusterPins = map.layers[1].layers[1].layers;
assert.equal(clusterPins.length, 4);
const extra = $("place-map-extra");
assert.equal(extra.hidden, true);
const mainPin = map.layers[1].layers[0];

// A小学校のピンをタップ → 密集（A・B・C）なのでシートが出て、まだ選ばれない。
const sheetEvent = {};
clusterPins[0].fire("click", { originalEvent: sheetEvent });
map.fire("click", { latlng: tap, originalEvent: sheetEvent });
assert.equal(extra.hidden, false);
const sheet = extra.children[0];
assert.equal(sheet.className, "mappick-sheet");
const [head, list] = sheet.children;
assert.equal(head.children[0].text, "この近くの施設");
// 行は密集の3件だけ・名前（＋店舗名）と距離だけ・近い順。
assert.deepEqual(list.children.map(row => row.children[0].text), ["A小学校", "B病院", "店C 駅前店"]);
const dists = list.children.map(row => Number(row.children[1].text.replace(/[^0-9]/g, "")));
assert.ok(dists[0] <= dists[1] && dists[1] <= dists[2]);
// シートが出ている間、ピンは freeTap の位置のまま（A小学校へ飛ばない）。
assert.deepEqual([mainPin.getLatLng().lat, mainPin.getLatLng().lng], [freeTap.lat, freeTap.lng]);

// 「閉じる」で畳む（選ばない）。ピンは動かない。
head.children[1].click({});
assert.equal(extra.hidden, true);
assert.deepEqual([mainPin.getLatLng().lat, mainPin.getLatLng().lng], [freeTap.lat, freeTap.lng]);

// もう一度開いて店Cの行を選ぶ → ピンが店Cへ移り、シートは畳む。
clusterPins[0].fire("click", { originalEvent: {} });
assert.equal(extra.hidden, false);
extra.children[0].children[1].children[2].click({});
assert.equal(extra.hidden, true);
assert.deepEqual([mainPin.getLatLng().lat, mainPin.getLatLng().lng], [shopC.lat, shopC.lon]);
const nearestC = nearestMapPickStop([east, west], shopC.lat, shopC.lon);
assertBar(`降りるバス停（候補）：${nearestC.stop.name}`);
// 確定すると、選んだ施設（名前＋店舗名）が行き先になる。
$("place-map-confirm").click();
assert.equal($("place-actions-name").textContent, "店C 駅前店");
console.log("test-mappick: OK（密集タップ：シート表示・行は名前と距離だけ・閉じる・行での選択・確定）");

// 実データを全件走査して、距離・並び順・件数まで照合する。
const readData = async file => JSON.parse(await readFile(new URL("../public/" + file, import.meta.url), "utf8"));
const allStops = (await readData("stops-geo.json")).geo.map(pair => ({ lat: pair?.[0], lon: pair?.[1] }));
const indexFor = new Function("normalize", poiSource.slice(poiSource.indexOf("function poiMatchKey"),
  poiSource.indexOf("\n}", poiSource.indexOf("function poiIndexFor")) + 2) + "\nreturn poiIndexFor;")(String);
const allFacilities = indexFor(await readData("poi.json"));
const meters = new Function(source.slice(0, source.indexOf("function nearestMapPickStop")) + "return distanceMeters;")();
for (const [lat, lon] of [[32.8, 130.705], [32.79, 130.69], [32.85, 130.81], [33, 131]]) {
  const byDistance = list => list.map(entry => ({ entry, distance: meters(lat, lon, entry) }))
    .filter(item => Number.isFinite(item.distance)).sort((a, b) => a.distance - b.distance);
  const closest = byDistance(allStops)[0];
  const actual = nearestMapPickStop(allStops, lat, lon);
  assert.equal(actual.stop, closest.entry);
  assert.equal(actual.distance, closest.distance);
  const expected = byDistance(allFacilities).filter(item => item.distance <= 300).slice(0, 6);
  const found = nearbyMapPickFacilities(allFacilities, lat, lon);
  assert.equal(found.length, expected.length);
  expected.forEach(({ entry, distance }, i) => {
    assert.equal(found[i].entry, entry);
    assert.equal(found[i].distance, distance);
  });
}
console.log("全件照合", allStops.length, allFacilities.length);

const dataSource = await readFile(new URL("../public/js/data.js", import.meta.url), "utf8");
const startGeo = dataSource.indexOf("function ensureGeo()");
let attempts = 0;
const ensureGeo = runInNewContext(dataSource.slice(startGeo, dataSource.indexOf("\n}", startGeo) + 2)
  + "\nensureGeo", {
  geoReady: false, geoPromise: null, setTimeout: callback => callback(),
  getJson: async () => {
    if (++attempts <= 2) throw new Error("offline");
    return "ready";
  },
  adoptGeo: value => value === "ready",
});
const firstLoad = ensureGeo();
assert.equal(ensureGeo(), firstLoad);
assert.equal(await firstLoad, null);
assert.equal(await ensureGeo(), "ready");
assert.equal(attempts, 3);
