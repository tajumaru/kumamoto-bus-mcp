// 行き方案内の「地図で見る」の単体テスト。旅程から地図に出す要素
// （ピン・バス区間の線・徒歩区間）を組み立てる itineraryMapModel と、
// 徒歩の線の決め方（OSRM の徒歩プロファイルで道なり／取れなければ
// 直線の破線）を、合成データと fetch の差し替えで検証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

// async 関数は async ごと切り出す（function だけだと await が構文エラーになる）。
function sliceAsyncFunction(name) {
  const start = html.indexOf(`async function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

function cautionParts() {
  const decl = /const TRANSFER_CAUTION_MARGIN_MINUTES = \d+;/.exec(html);
  assert.ok(decl, "TRANSFER_CAUTION_MARGIN_MINUTES が無い");
  return `${decl[0]}\n${sliceFunction("transferTimeText")}\n${sliceFunction("transferMarginMinutes")}\n${sliceFunction("transferCautionText")}\n`;
}

const factory = new Function(
  "data", "stopsByName", "stopsById", "estimate", "jst", "daySeconds", "routeDestination",
  `${sliceFunction("routeLineLabel")}\n${sliceFunction("serviceDay")}\n${sliceFunction("runsOn")}\n` +
  `${cautionParts()}${sliceFunction("itineraryGuideSteps")}\n${sliceFunction("itineraryLegBus")}\n` +
  `${sliceFunction("placeShortLabel")}\n${sliceFunction("itineraryStopPoint")}\n${sliceFunction("itineraryDestinationOf")}\n${sliceFunction("itineraryMapModel")}\n` +
  `${sliceFunction("timeoutSignal")}\n${sliceAsyncFunction("fetchWalkRouteLatLngs")}\n` +
  `${sliceAsyncFunction("resolveWalkLatLngs")}\n${sliceFunction("walkLineOptions")}\n` +
  "return { itineraryMapModel, fetchWalkRouteLatLngs, resolveWalkLatLngs, walkLineOptions };",
);

const start = 1767193200; // 2026-01-01 00:00 JST
const A = [32.8032, 130.7425]; // 上保田窪
const B = [32.8010, 130.7450]; // 中間
const C = [32.7997, 130.7485]; // 帯山小学校入口
const D = [32.7900, 130.7300]; // 味噌天神
const E = [32.7850, 130.7200]; // 終点X
const PLACE = [32.7980, 130.7500]; // 定永耳鼻咽喉科クリニック（場所）

const stops = [
  { id: "a", name: "上保田窪", lat: A[0], lon: A[1] },
  { id: "b", name: "中間", lat: B[0], lon: B[1] },
  { id: "c", name: "帯山小学校入口", lat: C[0], lon: C[1] },
  { id: "d", name: "味噌天神", lat: D[0], lon: D[1] },
  { id: "e", name: "終点X", lat: E[0], lon: E[1] },
];
const data = {
  stops,
  trips: [
    // 便0（直通）：上保田窪 → 中間 → 帯山小学校入口 → 終点X
    [[0, 480], [1, 483], [2, 486], [4, 490]],
    // 便1（乗り換え1本目）：上保田窪 → 味噌天神 → 終点X
    [[0, 480], [3, 490], [4, 495]],
    // 便2（乗り換え2本目）：味噌天神 → 中間 → 帯山小学校入口
    [[3, 500], [1, 505], [2, 510]],
  ],
  times: {
    a: { 0: [[480, 0, 0, 0], [480, 1, 0, 1]] },
    d: { 0: [[500, 2, 0, 2]] },
  },
  groups: [{ start: "20260101", end: "20261231", mask: "1111111", add: [], rem: [] }],
  routes: ["R0：甲", "R1：乙", "R2：丙"],
  heads: ["甲行き", "乙行き", "丙行き"],
};
const stopsByName = new Map(stops.map(stop => [stop.name, [stop.id]]));
const stopsById = new Map(stops.map(stop => [stop.id, stop]));
const place = { name: "定永耳鼻咽喉科クリニック", lat: PLACE[0], lon: PLACE[1] };
const makeEnv = routeDestination =>
  factory(data, stopsByName, stopsById, () => ({}), 9 * 3600, 86400, routeDestination);
const now = start + 400 * 60;

// --- 直通＋降りてから徒歩：ピンは乗車・降車・目的地、バスの線は
// 降車バス停で止まり、徒歩は降車バス停→目的地 ---
{
  const env = makeEnv({ place });
  const model = env.itineraryMapModel("direct", {
    originName: "上保田窪", dep: start + 480 * 60, arr: start + 486 * 60,
    route: 0, head: 0, index: 0, arrStopName: "帯山小学校入口", walkDestMinutes: 6,
  }, null, now);
  assert.deepEqual(model.pins.map(pin => [pin.name, pin.role]), [
    ["上保田窪", "board"], ["帯山小学校入口", "alight"], ["定永耳鼻咽喉科クリニック", "dest"],
  ]);
  assert.deepEqual(model.pins.map(pin => [pin.lat, pin.lon]), [A, C, PLACE]);
  assert.equal(model.busLines.length, 1);
  assert.deepEqual(model.busLines[0], [A, B, C],
    "バスの線は乗車→経由→降車で止まり、便の終点までは伸ばさない");
  assert.deepEqual(model.walks, [{ from: C, to: PLACE, origin: false }]);
}

// --- 乗り換え1回：区間は2本。乗り換えバス停のピンは1つに寄せ、
// 役割は乗車が優先する。徒歩が無ければ walks は空 ---
{
  const env = makeEnv(null);
  const model = env.itineraryMapModel("transfer", {
    originName: "上保田窪", dep1: start + 480 * 60, route1: 1, head1: 0, index1: 1,
    transferName: "味噌天神", transferIds: ["d"], arrTransfer: start + 490 * 60,
    transferPfFrom: "", transferPfTo: "",
    dep2: start + 500 * 60, route2: 2, head2: 0, index2: 2, wait: 600,
    destArrival: start + 510 * 60, arrStopName: "帯山小学校入口", transferWalkMinutes: 0,
  }, null, now);
  assert.deepEqual(model.pins.map(pin => [pin.name, pin.role]), [
    ["上保田窪", "board"], ["味噌天神", "board"], ["帯山小学校入口", "alight"],
  ], "乗り換えバス停は降車と乗車で二重に打たず、乗車の役割で1つにする");
  assert.deepEqual(model.busLines, [[A, D], [D, B, C]]);
  assert.deepEqual(model.walks, []);
}

// --- 降りて歩く：降車バス停→目的地が徒歩区間になり、目的地ピンが出る ---
{
  const env = makeEnv({ place });
  const item = {
    originName: "上保田窪", dep1: start + 480 * 60, route1: 1, head1: 0, index1: 1,
    transferName: "味噌天神", transferIds: ["d"], arrTransfer: start + 490 * 60,
    transferPfFrom: "", transferPfTo: "",
    dep2: start + 500 * 60, route2: 2, head2: 0, index2: 2, wait: 600,
    destArrival: start + 510 * 60, arrStopName: "帯山小学校入口", transferWalkMinutes: 0,
  };
  const walk = { arr1: start + 490 * 60, total: start + 502 * 60, walkMinutes: 12, distance: 900 };
  const model = env.itineraryMapModel("walk", item, walk, now);
  assert.deepEqual(model.pins.map(pin => [pin.name, pin.role]), [
    ["上保田窪", "board"], ["味噌天神", "alight"], ["定永耳鼻咽喉科クリニック", "dest"],
  ]);
  assert.deepEqual(model.busLines, [[A, D]], "バス区間は降りるバス停までだけ");
  assert.deepEqual(model.walks, [{ from: D, to: PLACE, origin: false }]);
}

// --- 出発側の徒歩：始点は現在地（開く時に埋まる）なので from は
// null のまま、終点は乗るバス停。降車後の徒歩と並んでも混ざらない ---
{
  const env = makeEnv({ place });
  const model = env.itineraryMapModel("direct", {
    originName: "上保田窪", dep: start + 480 * 60, arr: start + 486 * 60,
    route: 0, head: 0, index: 0, arrStopName: "帯山小学校入口",
    walkOriginMinutes: 5, walkDestMinutes: 6,
  }, null, now);
  assert.equal(model.walks.length, 2);
  assert.deepEqual(model.walks[0], { from: null, to: A, origin: true });
  assert.deepEqual(model.walks[1], { from: C, to: PLACE, origin: false });
}

// --- 区間の便が復元できない時：ピンはバス停名から引き、線は
// 乗車→降車の直線にする（区間ごと落とさない） ---
{
  const env = makeEnv({ place });
  const model = env.itineraryMapModel("direct", {
    // 発車時刻を時刻表の行とずらし、itineraryLegBus が復元できない形にする。
    originName: "上保田窪", dep: start + 481 * 60, arr: start + 486 * 60,
    route: 0, head: 0, index: 0, arrStopName: "帯山小学校入口", walkDestMinutes: 6,
  }, null, now);
  assert.deepEqual(model.pins.map(pin => [pin.name, pin.role]), [
    ["上保田窪", "board"], ["帯山小学校入口", "alight"], ["定永耳鼻咽喉科クリニック", "dest"],
  ]);
  assert.deepEqual(model.busLines, [[A, C]]);
  assert.deepEqual(model.walks, [{ from: C, to: PLACE, origin: false }]);
}

// --- 徒歩の線の決め方：道なりが取れたらその座標列、取れなければ
// 直線。始点が無い時は引かない（取得も試みない） ---
{
  const env = makeEnv(null);
  const road = [[32.8000, 130.7460], [32.7990, 130.7480], PLACE];
  const ok = await env.resolveWalkLatLngs({ from: C, to: PLACE, origin: false }, async () => road);
  assert.deepEqual(ok, { latlngs: road, road: true });
  const fallback = await env.resolveWalkLatLngs({ from: C, to: PLACE, origin: false }, async () => null);
  assert.deepEqual(fallback, { latlngs: [C, PLACE], road: false },
    "道なりが取れなければ始点→終点の直線にする");
  const single = await env.resolveWalkLatLngs({ from: C, to: PLACE, origin: false }, async () => [C]);
  assert.equal(single.road, false, "座標が1点だけの応答は道なりとして扱わない");
  let called = 0;
  const none = await env.resolveWalkLatLngs({ from: null, to: A, origin: true }, async () => {
    called++;
    return road;
  });
  assert.equal(none, null);
  assert.equal(called, 0, "始点が無い徒歩は取得を試みない");
  // 見た目：徒歩はバス・市電の実線と形で区別できるよう破線にし、
  // 道なりは長い破線、直線は短い破線で見分ける。色は濃いオレンジ
  // （#cf3a00、地図ピッカーの歩く線と統一。2026-12-06 色比べで決定）。
  assert.equal(env.walkLineOptions(true).dashArray, "12 8");
  assert.equal(env.walkLineOptions(false).dashArray, "6 8");
  assert.equal(env.walkLineOptions(true).color, "#cf3a00");
  assert.equal(env.walkLineOptions(false).color, "#cf3a00");
}

// --- OSRM への問い合わせ：徒歩プロファイルで、座標は経度,緯度の
// 順。応答の geometry は [緯度, 経度] に直して返す。失敗は null ---
{
  const env = makeEnv(null);
  const originalFetch = globalThis.fetch;
  try {
    let url = null;
    globalThis.fetch = async requested => {
      url = requested;
      return {
        ok: true,
        json: async () => ({
          routes: [{ geometry: { coordinates: [[130.7460, 32.8000], [130.7500, 32.7980]] } }],
        }),
      };
    };
    const latlngs = await env.fetchWalkRouteLatLngs(C, PLACE);
    assert.ok(url.includes("routing.openstreetmap.de/routed-foot/route/v1/driving/"),
      "徒歩プロファイルで問い合わせていない");
    assert.ok(url.includes(`${C[1]},${C[0]};${PLACE[1]},${PLACE[0]}`),
      "座標の並びが 経度,緯度 になっていない");
    assert.deepEqual(latlngs, [[32.8000, 130.7460], [32.7980, 130.7500]]);
    globalThis.fetch = async () => ({ ok: false, json: async () => ({}) });
    assert.equal(await env.fetchWalkRouteLatLngs(C, PLACE), null, "HTTP エラーは null");
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ routes: [] }) });
    assert.equal(await env.fetchWalkRouteLatLngs(C, PLACE), null, "経路が無い応答は null");
    globalThis.fetch = async () => { throw new Error("network"); };
    assert.equal(await env.fetchWalkRouteLatLngs(C, PLACE), null, "通信失敗は null");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- 配線：案内と全体の時刻表の見出し横に地図ボタンがあり、
// 場所の地図モーダルを開く。かんたんモードには持ち込まない ---
assert.match(pageHtml, /id="itinerary-map-open" class="icon-btn map-icon" aria-label="地図を見る"/,
  "案内の地図ボタンがアイコンボタンになっていない");
assert.match(pageHtml, /id="itin-detail-map-open" class="icon-btn map-icon" aria-label="地図を見る"/,
  "全体の時刻表の地図ボタンがアイコンボタンになっていない");
assert.ok(html.includes("function openItineraryMap"), "openItineraryMap が無い");
assert.ok(html.includes("function itineraryMapModel"), "itineraryMapModel が無い");
assert.ok(html.includes('$("itinerary-map-open")?.addEventListener("click", openItineraryMap)'),
  "案内の地図ボタンの配線が無い");
assert.ok(html.includes('$("itin-detail-map-open")?.addEventListener("click", openItineraryMap)'),
  "全体の時刻表の地図ボタンの配線が無い");
assert.ok(html.includes('$("place-map-title").textContent = "行き方の地図"'),
  "地図モーダルの見出しが行き方用になっていない");
assert.ok(html.includes("徒歩の道なりを取得できないため、直線で表示しています。"),
  "直線に倒した時の断りが無い");
const simpleSource = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
assert.ok(!simpleSource.includes("openItineraryMap"),
  "かんたんモードに案内の地図は持ち込まない");

console.log("test-itinmap: ok");
