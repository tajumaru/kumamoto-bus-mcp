// public/index.html の行き先検索（乗り換えの徒歩判定・出発時刻の起点）の
// 単体テスト。ブラウザ向けのインライン script から対象関数だけを切り出し、
// 合成データで「のりば間の徒歩に間に合わない乗り換えを出さない」ことと
// 「出発する時間の解釈」を検証する（Codex レビュー指摘 #1・#4 への対応）。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

const reachStart = html.indexOf("let transferReachCache");
assert.ok(reachStart >= 0, "transferReachCache が無い");
const transferStart = html.indexOf("function transferOptions");
assert.ok(transferStart >= 0, "transferOptions が無い");
const routeSource = html.slice(reachStart, html.indexOf("\n}\n", transferStart) + 3);

const factory = new Function(
  "data", "stopsByName", "stopsById", "runsOn", "serviceDay", "jst", "daySeconds",
  `${sliceFunction("distanceMeters")}\n${routeSource}\n${sliceFunction("departStartAt")}\n` +
  "return { transferWalkMinutes, secondLeg, transferOptions, departStartAt };",
);

const jst = 9 * 3600;
const daySeconds = 86400;
const serviceDay = start => ({ start, key: "20260101", weekday: 3 });
const runsOn = () => true;

// 合成データ：出発地 → 乗換駅（同名2レコード：約22mの近いのりばと
// 約556m離れたのりば）→ 目的地。
const start = 1767193200; // 2026-01-01 00:00 JST の epoch 秒
const stops = [
  { id: "o", name: "出発地", lat: 32.8, lon: 130.7 },
  { id: "x-near", name: "乗換駅", lat: 32.8002, lon: 130.7 },
  { id: "x-far", name: "乗換駅", lat: 32.805, lon: 130.7 },
  { id: "d", name: "目的地", lat: 32.81, lon: 130.7 },
];
const trips = [
  [[0, 600], [1, 620]],   // 0: 1本目（出発地→乗換駅・近いのりば）
  [[1, 620], [3, 640]],   // 1: 近いのりば発・待ち0分
  [[2, 622], [3, 645]],   // 2: 遠いのりば発・待ち2分（徒歩7分に間に合わない）
  [[2, 630], [3, 650]],   // 3: 遠いのりば発・待ち10分（間に合う）
];

function makeEnv(times, tripList = trips) {
  const data = { stops, trips: tripList, times, groups: [{}], routes: [], heads: [] };
  const stopsByName = new Map();
  for (const stop of stops) {
    if (!stopsByName.has(stop.name)) stopsByName.set(stop.name, []);
    stopsByName.get(stop.name).push(stop.id);
  }
  const stopsById = new Map(stops.map(stop => [stop.id, stop]));
  return factory(data, stopsByName, stopsById, runsOn, serviceDay, jst, daySeconds);
}

const fullTimes = {
  "o": { 0: [[600, 0, 0, 0]] },
  "x-near": { 0: [[620, 0, 0, 1]] },
  "x-far": { 0: [[622, 0, 0, 2], [630, 0, 0, 3]] },
  "d": {},
};
const env = makeEnv(fullTimes);

// --- transferWalkMinutes（指摘 #1） ---
assert.equal(env.transferWalkMinutes(stops[1], stops[1]), 0, "同じレコードは徒歩0分");
assert.equal(env.transferWalkMinutes(stops[0], stops[1]), 0, "約22mは同じ場所として徒歩0分");
assert.equal(env.transferWalkMinutes(stops[1], stops[2]), 7, "約556mは徒歩7分");
assert.equal(env.transferWalkMinutes(stops[2], stops[1]), 7, "逆向きも徒歩7分");
assert.equal(env.transferWalkMinutes(stops[1], { id: "?", name: "乗換駅" }), 0,
  "座標が無いレコードは候補を落とさず徒歩0分");

// --- secondLeg（指摘 #1） ---
const day0 = serviceDay(start);
const arrival = start + 620 * 60;
const destIds = new Set(["d"]);
const originIds = new Set(["o"]);

// 近いのりばの待ち0分は従来どおり接続できる。
{
  const result = env.secondLeg(stops[1], arrival, day0, destIds, originIds, { budget: 1000 });
  assert.ok(result, "近いのりばの2本目が見つかる");
  assert.equal(result.leg2.index, 1);
  assert.equal(result.transferWalkMinutes, 0);
}

// 近いのりばに便が無い場合、遠いのりばの「待ち2分」は徒歩7分に
// 間に合わないので飛ばし、「待ち10分」を選ぶ。
{
  const env2 = makeEnv({ ...fullTimes, "x-near": {} });
  const result = env2.secondLeg(stops[1], arrival, day0, destIds, originIds, { budget: 1000 });
  assert.ok(result, "遠いのりばの2本目が見つかる");
  assert.equal(result.leg2.index, 3, "間に合わない便（index 2）ではなく間に合う便を選ぶ");
  assert.equal(result.leg2.wait, 600);
  assert.equal(result.transferWalkMinutes, 7);
}

// 遠いのりばに間に合う便しか無ければ候補なし。
{
  const env3 = makeEnv({ ...fullTimes, "x-near": {}, "x-far": { 0: [[622, 0, 0, 2]] } });
  const result = env3.secondLeg(stops[1], arrival, day0, destIds, originIds, { budget: 1000 });
  assert.equal(result, null, "徒歩に間に合わない乗り換えは候補にしない");
}

// --- secondLeg（再レビュー指摘 #4）：後から出て先に着く便を選ぶ ---
// 乗換駅に 10:00 着。2本目に 10:10発→11:10着 と 10:15発→10:30着 が
// ある場合、発車が早いだけの前者ではなく、到着が早い後者を採用する。
{
  const tripList = [...trips, [[1, 610], [3, 670]], [[1, 615], [3, 630]]];
  const times = { ...fullTimes, "x-near": { 0: [[610, 0, 0, 4], [615, 0, 0, 5]] } };
  const env4 = makeEnv(times, tripList);
  const result = env4.secondLeg(stops[1], start + 600 * 60, day0, destIds, originIds, { budget: 1000 });
  assert.ok(result, "2本目が見つかる");
  assert.equal(result.leg2.index, 5, "後発でも先に着く便を選ぶ");
  assert.equal(result.destArrival, start + 630 * 60);
}
// 乗り換え全体でも、先に着く組み合わせが候補に上がる。
{
  const tripList = [...trips,
    [[0, 590], [1, 600]],   // 4: 1本目（出発地→乗換駅 10:00着）
    [[1, 610], [3, 670]],   // 5: 2本目A 10:10発→11:10着
    [[1, 615], [3, 630]],   // 6: 2本目B 10:15発→10:30着
  ];
  const times = {
    "o": { 0: [[590, 0, 0, 4]] },
    "x-near": { 0: [[610, 0, 0, 5], [615, 0, 0, 6]] },
    "x-far": {},
    "d": {},
  };
  const env5 = makeEnv(times, tripList);
  const found = env5.transferOptions("出発地", destIds, start + 580 * 60);
  assert.equal(found.length, 1);
  assert.equal(found[0].dep2, start + 615 * 60, "2本目は後発・先着の便になる");
  assert.equal(found[0].destArrival, start + 630 * 60);
}

// --- transferOptions（指摘 #1 の経路全体） ---
{
  const found = env.transferOptions("出発地", destIds, start + 590 * 60);
  assert.equal(found.length, 1);
  assert.equal(found[0].wait, 0, "待ち0分の乗り換えが従来どおり出る");
  assert.equal(found[0].transferWalkMinutes, 0);
  assert.equal(found[0].destArrival, start + 640 * 60);
}

// --- 到着指定では、徒歩も含めて間に合う便だけを候補にする ---
{
  const tripList = [...trips, [[1, 625], [3, 631]]];
  const times = { ...fullTimes, "x-near": { 0: [[620, 0, 0, 1], [625, 1, 0, 4]] } };
  const arrivalEnv = makeEnv(times, tripList);
  const found = arrivalEnv.transferOptions("出発地", destIds, start + 590 * 60,
    start + 643 * 60, () => start + 638 * 60);
  assert.equal(found.length, 1);
  assert.equal(found[0].destArrival, start + 631 * 60, "先発が徒歩込みで遅ければ後発の乗り継ぎを探す");
}
{
  const slowTrips = Array.from({ length: 61 }, (_, i) => [[0, 400 + i], [1, 465]]);
  const tripList = [...trips, ...slowTrips];
  const times = { ...fullTimes, o: { 0: [
    ...slowTrips.map((_, i) => [400 + i, 0, 0, trips.length + i]),
    [600, 0, 0, 0],
  ] } };
  const arrivalEnv = makeEnv(times, tripList);
  assert.deepEqual(arrivalEnv.transferOptions("出発地", destIds, start + 390 * 60), [],
    "出発指定では従来の範囲を維持する");
  const found = arrivalEnv.transferOptions("出発地", destIds, start + 390 * 60, start + 640 * 60);
  assert.equal(found.length, 1, "先の61便で接続できず、3時間より後に出る便でも締切に間に合えば拾う");
  assert.equal(found[0].dep1, start + 600 * 60);
}
{
  const found = env.transferOptions("出発地", destIds, start - 2 * 3600, start + 645 * 60);
  assert.equal(found.length, 1, "夜に翌朝を指定しても締切に間に合う便を拾う");
  assert.equal(found[0].destArrival, start + 640 * 60);
}

// --- 同名の停留所・行き先で終バスを1件にそろえる ---
{
  const stopIds = new Map(stops.map(stop => [stop.id, stop]));
  const stopNames = new Map([["乗換駅", ["x-near", "x-far"]]]);
  const lastBusFactory = new Function("data", "stopsById", "stopsByName", "runsOn",
    ["lastDepartureKey", "lastDepartures", "isLastDeparture"].map(sliceFunction).join("\n") +
    "return { lastDepartures, isLastDeparture };");
  const { lastDepartures, isLastDeparture } = lastBusFactory({
    heads: ["目的地", "目的地"], groups: [{}],
    times: {
      "x-near": { 0: [[1332, 0, 0, 1], [1368, 0, 0, 2]] },
      "x-far": { 0: [[1368, 1, 1, 3]] },
    },
  }, stopIds, stopNames, runsOn);
  const earlier = { day: day0, stopId: "x-near", head: 0, index: 1, scheduled: start + 1332 * 60 };
  const tied = { ...earlier, index: 2, scheduled: start + 1368 * 60 };
  const later = { ...tied, stopId: "x-far", head: 1, index: 3 };
  const last = lastDepartures([earlier, tied, later]);
  assert.deepEqual([earlier, tied, later].filter(bus => isLastDeparture(bus, last)), [later]);
  assert.equal(isLastDeparture(earlier, lastDepartures([earlier])), false,
    "絞り込みで遅い便を隠しても、早い便を終バスにしない");
}

// --- 測位を待つ間に出発地や行き先が変わったら、古い応答を使わない ---
{
  const makeGeoEnv = new Function("data", "navigator", "nodes", `
    let routeDestination = {}, routeOrigin = null, routeGeoRequest = 0;
    const $ = id => nodes[id];
    const routeOriginFallback = message => { nodes.failure = message; };
    const setRouteOrigin = origin => { routeOrigin = origin; };
    ${sliceFunction("distanceMeters")}
    ${sliceFunction("setRouteOriginFromGeo")}
    return {
      start: setRouteOriginFromGeo, setRouteOrigin,
      changeDestination: () => { routeDestination = {}; routeOrigin = null; },
      origin: () => routeOrigin,
    };
  `);
  const nodes = { "route-origin-label": {}, "route-origin-status": {} };
  let success, failure;
  const geo = makeGeoEnv({ stops }, { geolocation: {
    getCurrentPosition: (onSuccess, onFailure) => { success = onSuccess; failure = onFailure; },
  } }, nodes);
  const position = { coords: { latitude: stops[0].lat, longitude: stops[0].lon } };
  geo.start();
  const manual = { name: "手動で選んだバス停" };
  geo.setRouteOrigin(manual);
  success(position);
  assert.equal(geo.origin(), manual, "遅い測位で手動選択を上書きしない");

  geo.start();
  geo.changeDestination();
  failure();
  assert.equal(nodes.failure, undefined, "前の行き先の測位エラーを表示しない");

  geo.start();
  success(position);
  assert.equal(geo.origin().name, stops[0].name, "現在の測位結果は反映する");
}

// --- departStartAt（指摘 #4：出発する時間の解釈） ---
{
  const now = start + 10 * 3600; // 10:00
  assert.equal(env.departStartAt(now, "15:30"), start + 15 * 3600 + 30 * 60,
    "未来の指定時刻はその日の絶対時刻になる");
  assert.equal(env.departStartAt(now, "09:00"), null, "過ぎた時刻は null（いまから探す）");
  assert.equal(env.departStartAt(now, ""), null, "未入力は null");
  assert.equal(env.departStartAt(now, "abc"), null, "不正な書式は null");
}

console.log("test-route: OK");
