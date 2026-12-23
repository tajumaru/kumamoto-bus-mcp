// public/index.html の行き先検索（乗り換えの徒歩判定・出発時刻の起点）の
// 単体テスト。ブラウザ向けのインライン script から対象関数だけを切り出し、
// 合成データで「のりば間の徒歩に間に合わない乗り換えを出さない」ことと
// 「出発する時間の解釈」を検証する（Codex レビュー指摘 #1・#4 への対応）。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 段階3: 本体スクリプトは public/js/ へ分割した。検査対象は index.html と、
// <script src> の読み込み順に連結した JS 全文とする（検査の総量は分割前と同じ）。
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

// 到着指定の最終表示順。乗り場までの徒歩が異なると順序が逆転する。
{
  const render = sliceFunction("renderRouteResults");
  const sort = render.match(/if \(deadline !== null && cards.length\) \{[^}]+\}/)?.[0];
  assert.ok(sort);
  const order = new Function("cards", "deadline",
    sliceFunction("routeCardDeparture") + sort + "\nreturn cards.map(card => card.dep);");
  const slow = { dep: 540 * 60, arr: 599 * 60, candidate: {} };
  const fast = { dep: 570 * 60, arr: 595 * 60, candidate: {} };
  assert.deepEqual(order([slow, fast], 600 * 60), [fast.dep, slow.dep]);
  fast.candidate.walkOriginMinutes = 35;
  assert.deepEqual(order([fast, slow], 600 * 60), [slow.dep, fast.dep]);
  assert.deepEqual(order([fast, slow], null), [fast.dep, slow.dep]);
}

const reachStart = html.indexOf("function transferWalkMinutes");
assert.ok(reachStart >= 0, "transferWalkMinutes が無い");
const transferStart = html.indexOf("function transferOptions");
assert.ok(transferStart >= 0, "transferOptions が無い");
const routeSource = html.slice(reachStart, html.indexOf("\n}\n", transferStart) + 3);

const factory = new Function(
  "data", "stopsByName", "stopsById", "runsOn", "serviceDay", "jst", "daySeconds",
  `const ensureTimesForStops = () => null, ensureTripsFor = () => null, routesAtStops = () => null, fullLoadFailed = false;
${sliceFunction("distanceMeters")}\n${sliceFunction("callAllowsDrop")}\n${routeSource}\n${sliceFunction("departStartAt")}\n` +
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
  { id: "mid", name: "途中" },
];
const trips = [
  [[0, 600], [4, 601], [1, 620]],   // 0: 1本目（出発地→乗換駅・近いのりば）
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
  const result = await env.secondLeg(stops[1], arrival, day0, destIds, originIds, { budget: 1000 });
  assert.ok(result, "近いのりばの2本目が見つかる");
  assert.equal(result.leg2.index, 1);
  assert.equal(result.transferWalkMinutes, 0);
}

// 近いのりばに便が無い場合、遠いのりばの「待ち2分」は徒歩7分に
// 間に合わないので飛ばし、「待ち10分」を選ぶ。
{
  const env2 = makeEnv({ ...fullTimes, "x-near": {} });
  const result = await env2.secondLeg(stops[1], arrival, day0, destIds, originIds, { budget: 1000 });
  assert.ok(result, "遠いのりばの2本目が見つかる");
  assert.equal(result.leg2.index, 3, "間に合わない便（index 2）ではなく間に合う便を選ぶ");
  assert.equal(result.leg2.wait, 600);
  assert.equal(result.transferWalkMinutes, 7);
}

// 遠いのりばに間に合う便しか無ければ候補なし。
{
  const env3 = makeEnv({ ...fullTimes, "x-near": {}, "x-far": { 0: [[622, 0, 0, 2]] } });
  const result = await env3.secondLeg(stops[1], arrival, day0, destIds, originIds, { budget: 1000 });
  assert.equal(result, null, "徒歩に間に合わない乗り換えは候補にしない");
}

// --- secondLeg（再レビュー指摘 #4）：後から出て先に着く便を選ぶ ---
// 乗換駅に 10:00 着。2本目に 10:10発→11:10着 と 10:15発→10:30着 が
// ある場合、発車が早いだけの前者ではなく、到着が早い後者を採用する。
{
  const tripList = [...trips, [[1, 610], [3, 670]], [[1, 615], [3, 630]]];
  const times = { ...fullTimes, "x-near": { 0: [[610, 0, 0, 4], [615, 0, 0, 5]] } };
  const env4 = makeEnv(times, tripList);
  const result = await env4.secondLeg(stops[1], start + 600 * 60, day0, destIds, originIds, { budget: 1000 });
  assert.ok(result, "2本目が見つかる");
  assert.equal(result.leg2.index, 5, "後発でも先に着く便を選ぶ");
  assert.equal(result.destArrival, start + 630 * 60);
}
// 乗り換え全体でも、先に着く組み合わせが候補に上がる。
{
  const tripList = [...trips,
    [[0, 590], [4, 591], [1, 600]],   // 4: 1本目（出発地→乗換駅 10:00着）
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
  const found = await env5.transferOptions("出発地", destIds, start + 580 * 60);
  assert.equal(found.length, 1);
  assert.equal(found[0].dep2, start + 615 * 60, "2本目は後発・先着の便になる");
  assert.equal(found[0].destArrival, start + 630 * 60);
}

// 乗り換え前の短い乗車だけを除く。2分と1区間はそれぞれ単独でも除外する。
for (const [calls, expected] of [
  [[[0, 619], [1, 620]], 0],
  [[[0, 617], [1, 620]], 0],
  [[[0, 618], [4, 619], [1, 620]], 0],
  [[[0, 617], [4, 619], [1, 620]], 1],
]) {
  const times = { ...fullTimes, o: { 0: [[calls[0][1], 0, 0, 0]] } };
  const search = makeEnv(times, [calls, ...trips.slice(1)]);
  const found = await search.transferOptions("出発地", destIds, start + 600 * 60);
  assert.equal(found.length, expected, JSON.stringify(calls));
}

// --- transferOptions（指摘 #1 の経路全体） ---
{
  const found = await env.transferOptions("出発地", destIds, start + 590 * 60);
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
  const found = await arrivalEnv.transferOptions("出発地", destIds, start + 590 * 60,
    start + 643 * 60, () => start + 638 * 60);
  assert.equal(found.length, 1);
  assert.equal(found[0].destArrival, start + 631 * 60, "先発が徒歩込みで遅ければ後発の乗り継ぎを探す");
}
{
  const slowTrips = Array.from({ length: 61 }, (_, i) => [[0, 400 + i], [4, 462], [1, 465]]);
  const tripList = [...trips, ...slowTrips];
  const times = { ...fullTimes, o: { 0: [
    ...slowTrips.map((_, i) => [400 + i, 0, 0, trips.length + i]),
    [600, 0, 0, 0],
  ] } };
  const arrivalEnv = makeEnv(times, tripList);
  assert.deepEqual(await arrivalEnv.transferOptions("出発地", destIds, start + 390 * 60), [],
    "出発指定では従来の範囲を維持する");
  const found = await arrivalEnv.transferOptions("出発地", destIds, start + 390 * 60, start + 640 * 60);
  assert.equal(found.length, 1, "先の61便で接続できず、3時間より後に出る便でも締切に間に合えば拾う");
  assert.equal(found[0].dep1, start + 600 * 60);
}
{
  const found = await env.transferOptions("出発地", destIds, start - 2 * 3600, start + 645 * 60);
  assert.equal(found.length, 1, "夜に翌朝を指定しても締切に間に合う便を拾う");
  assert.equal(found[0].destArrival, start + 640 * 60);
}

// --- transferOptions（中7）：前日サービス分の深夜便も1本目になる ---
// 0時01分に検索。前日サービス分に「実発車は今日0:10」の便があり、
// 0:30の2本目に乗り換えて0:50に着けるなら、出発指定でも候補に出る。
{
  const tripList = [...trips, [[0, 1450], [4, 1455], [1, 1465]], [[1, 1470], [3, 1490]]];
  const times = {
    "o": { 0: [[1450, 0, 0, 4]] },
    "x-near": { 0: [[1470, 0, 0, 5]] },
    "x-far": {},
    "d": {},
  };
  const nightEnv = makeEnv(times, tripList);
  const found = await nightEnv.transferOptions("出発地", destIds, start + 60);
  assert.equal(found.length, 1, "前日サービス分の深夜便が乗り換えの1本目になる");
  assert.equal(found[0].dep1, start + 600, "1本目は今日0:10発");
  assert.equal(found[0].destArrival, start + 3000, "到着は今日0:50");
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

// --- 終バスは行き先単位では付けない（バス停全体の最終便だけ） ---
// 行き先Aの最終便（20:00）より後に行き先Bの便（22:00）が残るなら、
// Aの最終便は終バスではない。判定単位は日・バス停名のみ。
{
  const stopIds = new Map(stops.map(stop => [stop.id, stop]));
  const stopNames = new Map([["乗換駅", ["x-near"]]]);
  const lastBusFactory = new Function("data", "stopsById", "stopsByName", "runsOn",
    ["lastDepartureKey", "lastDepartures", "isLastDeparture"].map(sliceFunction).join("\n") +
    "return { lastDepartures, isLastDeparture };");
  const { lastDepartures, isLastDeparture } = lastBusFactory({
    heads: ["行き先A", "行き先B"], groups: [{}],
    times: { "x-near": { 0: [[1200, 0, 0, 1], [1320, 0, 1, 2]] } },
  }, stopIds, stopNames, runsOn);
  const lastA = { day: day0, stopId: "x-near", head: 0, index: 1, scheduled: start + 1200 * 60 };
  const lastB = { day: day0, stopId: "x-near", head: 1, index: 2, scheduled: start + 1320 * 60 };
  const last = lastDepartures([lastA, lastB]);
  assert.equal(isLastDeparture(lastA, last), false,
    "行き先Aの最終便でも、バス停全体の最終でなければ終バスにしない");
  assert.equal(isLastDeparture(lastB, last), true,
    "バス停全体の最終便だけが終バス");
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
  const position = { coords: { latitude: stops[0].lat, longitude: stops[0].lon, accuracy: 99 } };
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
  assert.equal(geo.origin().accuracy, 99, "検索に使った測位結果の精度を保持する");
}

// --- 自宅にいるときの一言は、距離と測位精度の両方で判定する ---
{
  const shouldShowAlreadyHome = new Function(
    sliceFunction("shouldShowAlreadyHome") + "return shouldShowAlreadyHome;",
  )();
  assert.equal(shouldShowAlreadyHome(100, 99), true);
  assert.equal(shouldShowAlreadyHome(100.01, 99), false);
  assert.equal(shouldShowAlreadyHome(100, 100), false);
  assert.equal(shouldShowAlreadyHome(0, null), false);
  assert.equal(shouldShowAlreadyHome(0, undefined), false);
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

// --- collectRouteCards：直通に支配される乗り換えを出さない ---
const routeFactory = new Function(
  "data", "stopsByName", "stopsById", "runsOn", "serviceDay", "jst", "daySeconds",
  "routeDestination", "directCard", "transferCard", "walkTransferCard",
  `const ensureTimesForStops = () => null, ensureTripsFor = () => null, routesAtStops = () => null, fullLoadFailed = false;
${sliceFunction("distanceMeters")}\n${sliceFunction("callAllowsDrop")}\n${routeSource}\n` +
  `${sliceFunction("directAlightPosition")}\n${sliceFunction("arriveByOptions")}\n${sliceFunction("directOptions")}\n` +
  `${sliceFunction("transferWalkOption")}\n${sliceFunction("destWalkMinutes")}\nasync ${sliceFunction("collectRouteCards")}\n` +
  "const ensureStopDepartures = () => null;" +
  "return { directOptions, arriveByOptions, collectRouteCards: (...args) => collectRouteCards(...args, routeDestination, () => true) };",
);

function makeRouteEnv(stopList, tripList, times, walkByName = new Map(), place = null) {
  const data = { stops: stopList, trips: tripList, times, groups: [{}], routes: [], heads: [] };
  const stopsByName = new Map();
  for (const stop of stopList) {
    if (!stopsByName.has(stop.name)) stopsByName.set(stop.name, []);
    stopsByName.get(stop.name).push(stop.id);
  }
  const stopsById = new Map(stopList.map(stop => [stop.id, stop]));
  return routeFactory(data, stopsByName, stopsById, runsOn, serviceDay, jst, daySeconds,
    { walkByName, place }, candidate => candidate, candidate => candidate,
    (t, walk) => ({ walkFrom: t.transferName, walkMinutes: walk.walkMinutes, total: walk.total }));
}

const at = minutes => start + minutes * 60;
// 保田窪一丁目 7:25 発。降車後の徒歩も含めて到着を比較する。
{
  const place = { lat: 32.80126, lon: 130.71281 };
  const ids = new Set(["a", "b"]);
  for (const [first, later, destination, expected] of [
    [380, 120, place, "水道町"],
    [120, 380, place, "九品寺交差点"],
    [380, 120, null, "九品寺交差点"],
    [300, 120, place, "九品寺交差点"], // 徒歩込みで同着
  ]) {
    const stops = [
      { id: "o", name: "保田窪一丁目" },
      { id: "a", name: "九品寺交差点", lat: place.lat + first / 111000, lon: place.lon },
      { id: "b", name: "水道町", lat: place.lat + later / 111000, lon: place.lon },
      { id: "x", name: "乗換駅", lat: 32.8, lon: 130.75 },
      { id: "mid", name: "途中" },
    ];
    for (const transfer of [false, true]) {
      const trips = transfer ? [[[0, 445], [4, 446], [3, 450]], [[3, 455], [1, 465], [2, 467]]]
        : [[[0, 445], [1, 465], [2, 467]]];
      const times = { o: { 0: [[445, 0, 0, 0]] }, a: {}, b: {}, x: transfer ? { 0: [[455, 1, 1, 1]] } : {} };
      const env = makeRouteEnv(stops, trips, times, new Map(), destination);
      for (const deadline of [null, at(469)]) {
        const cards = await env.collectRouteCards("保田窪一丁目", ids, at(440), deadline, {});
        assert.equal(cards[0]?.node.arrStopName, expected, JSON.stringify({ first, later, destination, transfer, deadline }));
      }
    }
  }
}


// 水前寺駅前を別ののりばで再訪する同一便。先に通る上保田窪には戻れない。
{
  const stops = [
    { id: "a", name: "水前寺駅前" }, { id: "b", name: "水前寺駅前" },
    { id: "d", name: "上保田窪" },
  ];
  const trips = [
    [[2, 925], [0, 931], [1, 1010], [2, 1018]],
    [[0, 950], [2, null]],
    [[0, 960], [2, 968, 1]],
  ];
  const times = { a: { 0: [[931, 0, 0, 0], [950, 0, 0, 1], [960, 0, 0, 2], [970, 0, 0, 3]] },
    b: { 0: [[1010, 0, 0, 0]] } };
  const search = makeRouteEnv(stops, trips, times);
  const args = ["水前寺駅前", new Set(["d"])];
  const today = rows => rows.filter(row => row.dep < at(1440)).map(row => [row.dep, row.arr]);
  assert.deepEqual(today(search.directOptions(...args, at(779))), [[at(1010), at(1018)]],
    "時刻不明・降車不可・便情報なしを除き、同じ便の後の乗車だけを案内");
  assert.deepEqual(today(search.arriveByOptions(...args, at(1020), at(779))), [[at(1010), at(1018)]]);
  times.b[0] = [];
  assert.deepEqual(today(search.directOptions(...args, at(779))), [[at(931), at(1018)]],
    "戻った停留所で乗れない場合は最初の乗車を残す");
}

// 出発モード：同じ初便の直通（10:07着）より遅い乗り換え（10:24着）は
// 出さない。直通より早く着く乗り換え（10:05着）は残す。
{
  const stopList = [
    { id: "o", name: "出発地", lat: 32.8, lon: 130.7 },
    { id: "a", name: "乗換駅A", lat: 32.8, lon: 130.7 },
    { id: "b", name: "乗換駅B", lat: 32.8, lon: 130.7 },
    { id: "d", name: "目的地", lat: 32.8, lon: 130.7 },
    { id: "mid", name: "途中" },
  ];
  const env = makeRouteEnv(stopList, [
    [[0, 600], [3, 607]],   // 0: 直通
    [[0, 600], [4, 601], [1, 603]],   // 1: 1本目（A経由）
    [[1, 618], [3, 624]],   // 2: A経由の2本目（直通より遅い）
    [[0, 595], [4, 596], [2, 600]],   // 3: 1本目（B経由）
    [[2, 601], [3, 605]],   // 4: B経由の2本目（直通より早い）
  ], {
    "o": { 0: [[600, 0, 0, 0], [600, 0, 0, 1], [595, 0, 0, 3]] },
    "a": { 0: [[618, 0, 0, 2]] },
    "b": { 0: [[601, 0, 0, 4]] },
    "d": {},
  });
  const cards = (await env.collectRouteCards("出発地", new Set(["d"]), at(590), null, {}))
    .filter(card => card.arr < at(1440)); // 翌日分の直通は対象外
  assert.equal(cards.length, 2, "直通と、直通より早い乗り換えだけが残る");
  assert.equal(cards[0].node.destArrival, at(605), "直通より早い乗り換えは残る");
  assert.equal(cards[1].node.arr, at(607), "直通は残る");
  assert.ok(!cards.some(card => card.node.destArrival === at(624)),
    "直通より遅い乗り換えは出さない");
}

// 出発モード：直通が無ければ乗り換えは従来どおり全部出す。
{
  const stopList = [
    { id: "o", name: "出発地", lat: 32.8, lon: 130.7 },
    { id: "a", name: "乗換駅A", lat: 32.8, lon: 130.7 },
    { id: "b", name: "乗換駅B", lat: 32.8, lon: 130.7 },
    { id: "d", name: "目的地", lat: 32.8, lon: 130.7 },
    { id: "mid", name: "途中" },
  ];
  const env = makeRouteEnv(stopList, [
    [[0, 600], [4, 601], [1, 603]],
    [[1, 618], [3, 624]],
    [[0, 595], [4, 596], [2, 600]],
    [[2, 601], [3, 605]],
  ], {
    "o": { 0: [[600, 0, 0, 0], [595, 0, 0, 2]] },
    "a": { 0: [[618, 0, 0, 1]] },
    "b": { 0: [[601, 0, 0, 3]] },
    "d": {},
  });
  const cards = await env.collectRouteCards("出発地", new Set(["d"]), at(590), null, {});
  assert.equal(cards.length, 2, "直通が無い時は乗り換えを従来どおり出す");
}

// 出発モード：比較はバス停到着ではなく目的地までの徒歩込みで行う。
// 直通はバス停に10:20着＋徒歩10分＝10:30。バス停には10:25着でも
// 徒歩0分の乗り換え（10:25）は残し、10:35着の乗り換えは出さない。
{
  const stopList = [
    { id: "o", name: "出発地", lat: 32.8, lon: 130.7 },
    { id: "x", name: "乗換駅", lat: 32.8, lon: 130.7 },
    { id: "z", name: "乗換駅2", lat: 32.8, lon: 130.7 },
    { id: "d1", name: "目的地A", lat: 32.8, lon: 130.7 },
    { id: "d2", name: "目的地B", lat: 32.8, lon: 130.7 },
    { id: "mid", name: "途中" },
  ];
  const env = makeRouteEnv(stopList, [
    [[0, 600], [3, 620]],   // 0: 直通（目的地Aに到着、徒歩10分）
    [[0, 600], [5, 601], [1, 605]],   // 1: 1本目（乗換駅経由）
    [[1, 606], [4, 625]],   // 2: 目的地Bに到着（徒歩0分）
    [[0, 600], [5, 601], [2, 604]],   // 3: 1本目（乗換駅2経由）
    [[2, 605], [4, 635]],   // 4: 目的地Bに到着（徒歩込みでも直通より遅い）
  ], {
    "o": { 0: [[600, 0, 0, 0], [600, 0, 0, 1], [600, 0, 0, 3]] },
    "x": { 0: [[606, 0, 0, 2]] },
    "z": { 0: [[605, 0, 0, 4]] },
    "d1": {}, "d2": {},
  }, new Map([["目的地A", 800]]));
  const cards = (await env.collectRouteCards("出発地", new Set(["d1", "d2"]), at(590), null, {}))
    .filter(card => card.arr < at(1440)); // 翌日分の直通は対象外
  assert.equal(cards.length, 2, "徒歩込みで直通より早い乗り換えだけが残る");
  assert.ok(cards.some(card => card.node.destArrival === at(625)),
    "バス停到着は遅くても徒歩込みで早い乗り換えは残る");
  assert.ok(!cards.some(card => card.node.destArrival === at(635)),
    "徒歩込みでも直通より遅い乗り換えは出さない");
}

// 到着モード：直通と比べて「出発が早くもなく、到着も早くない」
// 乗り換えは出さない。早く着く乗り換え・遅く出られる乗り換えは残す。
{
  const stopList = [
    { id: "o", name: "出発地", lat: 32.8, lon: 130.7 },
    { id: "x", name: "乗換駅", lat: 32.8, lon: 130.7 },
    { id: "y", name: "乗換駅2", lat: 32.8, lon: 130.7 },
    { id: "z", name: "乗換駅3", lat: 32.8, lon: 130.7 },
    { id: "d", name: "目的地", lat: 32.8, lon: 130.7 },
    { id: "mid", name: "途中" },
  ];
  const env = makeRouteEnv(stopList, [
    [[0, 700], [4, 730]],   // 0: 直通（11:40発・12:10着）
    [[0, 690], [5, 691], [1, 695]],   // 1: 早く着く乗り換えの1本目
    [[1, 696], [4, 720]],   // 2: 12:00着（出発は早いが到着も早い）
    [[0, 695], [5, 696], [2, 700]],   // 3: 支配される乗り換えの1本目
    [[2, 701], [4, 735]],   // 4: 12:15着（直通より早く出て遅く着く）
    [[0, 710], [5, 711], [3, 715]],   // 5: 遅く出られる乗り換えの1本目
    [[3, 716], [4, 740]],   // 6: 12:20着（直通より遅く出られる）
  ], {
    "o": { 0: [[700, 0, 0, 0], [690, 0, 0, 1], [695, 0, 0, 3], [710, 0, 0, 5]] },
    "x": { 0: [[696, 0, 0, 2]] },
    "y": { 0: [[701, 0, 0, 4]] },
    "z": { 0: [[716, 0, 0, 6]] },
    "d": {},
  });
  const cards = await env.collectRouteCards("出発地", new Set(["d"]), at(600), at(800), {});
  assert.equal(cards.length, 3, "直通と、支配されない乗り換え2件が残る");
  assert.ok(cards.some(card => card.node.arr === at(730)), "直通は残る");
  assert.ok(cards.some(card => card.node.destArrival === at(720)),
    "直通より早く着く乗り換えは残る");
  assert.ok(cards.some(card => card.node.destArrival === at(740)),
    "直通より遅く出られる乗り換えは残る");
  assert.ok(!cards.some(card => card.node.destArrival === at(735)),
    "出発が早くもなく到着も早くない乗り換えは出さない");
}

// 到着モード：徒歩込みで間に合う直通を取りこぼさない（第5弾・中3）。
// 締切12:00、降りてから徒歩5分。バス停着 11:54/57/58/59 の4本のうち
// 徒歩込みで間に合うのは 11:54 着（11:59 着）だけ。到着が締切に近い
// 順に先に3件へ絞ってから徒歩で落とすと、この1本まで落ちて直通が
// 0件になっていた。徒歩を先に考慮すれば 11:54 着が残る。
{
  const stopList = [
    { id: "o", name: "出発地", lat: 32.8, lon: 130.7 },
    { id: "d", name: "目的地", lat: 32.8, lon: 130.7 },
  ];
  const env = makeRouteEnv(stopList, [
    [[0, 704], [1, 714]],
    [[0, 707], [1, 717]],
    [[0, 708], [1, 718]],
    [[0, 709], [1, 719]],
  ], {
    "o": { 0: [[704, 0, 0, 0], [707, 0, 0, 1], [708, 0, 0, 2], [709, 0, 0, 3]] },
    "d": {},
  }, new Map([["目的地", 400]])); // 400m = 徒歩5分
  const cards = await env.collectRouteCards("出発地", new Set(["d"]), at(600), at(720), {});
  assert.equal(cards.length, 1, "徒歩込みで間に合う直通が1件残る");
  assert.equal(cards[0].node.arr, at(714), "残るのは 11:54 着の便");
}

// --- collectRouteCards：乗り換え地点で降りて歩く方が早い時は歩く案を出す ---
// 乗換駅から目的地（place）までは直線で約422m＝徒歩約6分。
const walkStops = [
  { id: "o", name: "出発地", lat: 32.8, lon: 130.7 },
  { id: "x", name: "乗換駅", lat: 32.802, lon: 130.7 },
  { id: "d", name: "目的地", lat: 32.8058, lon: 130.7 },
  { id: "mid", name: "途中" },
];
const walkPlace = { lat: 32.8058, lon: 130.7 };

// 出発モード：16分待って1分乗る乗り換え（10:27着）より、乗換駅で
// 降りて歩く方（10:10着＋徒歩約6分）が早いので、歩く案に置き換える。
{
  const env = makeRouteEnv(walkStops, [
    [[0, 600], [3, 601], [1, 610]],   // 0: 1本目（乗換駅 10:10 着）
    [[1, 626], [2, 627]],   // 1: 2本目（待ち16分・目的地 10:27 着）
  ], {
    "o": { 0: [[600, 0, 0, 0]] },
    "x": { 0: [[626, 0, 0, 1]] },
    "d": {},
  }, new Map(), walkPlace);
  const cards = await env.collectRouteCards("出発地", new Set(["d"]), at(590), null, {});
  assert.equal(cards.length, 1, "乗り換えカードは歩く案に置き換わる");
  assert.equal(cards[0].node.walkFrom, "乗換駅", "降りるバス停が乗換駅");
  assert.equal(cards[0].node.walkMinutes, 6, "徒歩は約6分");
  assert.equal(cards[0].node.destArrival, undefined, "乗り換えカードは出ない");
}

// 出発モード：乗り換え地点から目的地まで遠い（徒歩39分）時は、
// 歩く案は出さず乗り換えカードのままにする。
{
  const env = makeRouteEnv(walkStops, [
    [[0, 600], [3, 601], [1, 610]],
    [[1, 626], [2, 627]],
  ], {
    "o": { 0: [[600, 0, 0, 0]] },
    "x": { 0: [[626, 0, 0, 1]] },
    "d": {},
  }, new Map(), { lat: 32.83, lon: 130.7 });
  const cards = await env.collectRouteCards("出発地", new Set(["d"]), at(590), null, {});
  assert.equal(cards.length, 1);
  assert.equal(cards[0].node.destArrival, at(627), "徒歩が遠い時は乗り換えカードのまま");
  assert.equal(cards[0].node.walkFrom, undefined, "歩く案は出ない");
}

// 出発モード：歩く案が乗り換えには勝っても直通（10:12着）に負ける
// 場合は、歩く案も乗り換えも出さない。
{
  const env = makeRouteEnv(walkStops, [
    [[0, 600], [2, 612]],   // 0: 直通（目的地 10:12 着）
    [[0, 600], [3, 601], [1, 610]],   // 1: 1本目
    [[1, 626], [2, 627]],   // 2: 2本目
  ], {
    "o": { 0: [[600, 0, 0, 0], [600, 0, 0, 1]] },
    "x": { 0: [[626, 0, 0, 2]] },
    "d": {},
  }, new Map(), walkPlace);
  const cards = (await env.collectRouteCards("出発地", new Set(["d"]), at(590), null, {}))
    .filter(card => card.arr < at(1440)); // 翌日分の直通は対象外
  assert.equal(cards.length, 1, "直通だけが残る");
  assert.equal(cards[0].node.arr, at(612), "残るのは直通");
}

// 到着モード：歩く案が直通に支配されない（直通より早く着ける）時は
// 乗り換えカードの代わりに歩く案を出す。
{
  const env = makeRouteEnv(walkStops, [
    [[0, 700], [2, 730]],   // 0: 直通（11:40発・12:10着）
    [[0, 690], [3, 691], [1, 695]],   // 1: 1本目（乗換駅 11:35 着）
    [[1, 711], [2, 712]],   // 2: 2本目（待ち16分・目的地 11:52 着）
  ], {
    "o": { 0: [[700, 0, 0, 0], [690, 0, 0, 1]] },
    "x": { 0: [[711, 0, 0, 2]] },
    "d": {},
  }, new Map(), walkPlace);
  const cards = await env.collectRouteCards("出発地", new Set(["d"]), at(600), at(800), {});
  assert.equal(cards.length, 2, "直通と歩く案が残る");
  assert.ok(cards.some(card => card.node.arr === at(730)), "直通は残る");
  assert.ok(cards.some(card => card.node.walkFrom === "乗換駅"),
    "乗り換えカードの代わりに歩く案が出る");
  assert.ok(!cards.some(card => card.node.destArrival === at(712)),
    "乗り換えカードは出ない");
}

// --- collectRouteCards：行き先が場所なら、徒歩圏の名簿に無いバス停
// でも座標から徒歩分を常時埋める（A0）。名簿（500m以内）頼みだった
// 頃は、本命の組み合わせ（marks なし）で降りるバス停に徒歩が付かず、
// 案内がバス停で終わっていた ---
{
  const env = makeRouteEnv(walkStops, [
    [[0, 600], [2, 610]],   // 0: 直通（目的地 10:10 着）
  ], {
    "o": { 0: [[600, 0, 0, 0]] },
    "x": {},
    "d": {},
  }, new Map(), { lat: 32.8038, lon: 130.7 });
  const cards = (await env.collectRouteCards("出発地", new Set(["d"]), at(590), null, {}))
    .filter(card => card.arr < at(1440)); // 翌日分の直通は対象外
  assert.equal(cards.length, 1);
  // 目的地のバス停（32.8058）から場所（32.8038）までは直線約222m。
  assert.equal(cards[0].node.walkDestMinutes, 3,
    "名簿に無いバス停でも座標から徒歩3分が埋まる");
}


// 徒歩10分で乗れる9便目を、先発8便の件数制限で落とさない。
{
  let transferStart;
  const collect = new Function("directOptions", "transferOptions", `
    const stopsByName = new Map(), ensureStopDepartures = () => null;
    const directCard = () => null, destWalkMinutes = () => 0;
    async ${sliceFunction("collectRouteCards")}
    return collectRouteCards;
  `)(
    (_, ids, start) => [1, 2, 3, 4, 5, 6, 7, 8, 12].map(m => ({ dep: m * 60, arr: m * 60 + 900 }))
      .filter(bus => bus.dep >= start).slice(0, 8),
    (_, ids, start) => { transferStart = start; return []; },
  );
  const cards = await collect("出発", new Set(), 0, null, { walkOriginMinutes: 10 }, {}, () => true);
  assert.deepEqual(cards.map(card => card.dep), [720]);
  assert.equal(transferStart, 600);
}
console.log("test-route: OK");
