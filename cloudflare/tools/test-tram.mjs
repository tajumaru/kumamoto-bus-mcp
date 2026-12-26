import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";

const root = new URL("../", import.meta.url);
const read = path => readFile(new URL(path, root), "utf8");
const [route, departures, places, html, sw, dataSource, startup, tramText, dataText, routesText, tramJs, style] =
  await Promise.all(["route", "departures", "places"].map(name => read(`public/js/${name}.js`)).concat([
    read("public/index.html"), read("public/sw.js"), read("public/js/data.js"),
    read("public/js/startup.js"), read("public/tram.json"), read("public/data.json"), read("public/stops-routes.json"), read("public/js/tram.js"),
    read("public/style.css"),
  ]));
const core = await read("public/js/core.js");
const tram = JSON.parse(tramText);
const data = JSON.parse(dataText);
const routeIndex = JSON.parse(routesText);

function fn(source, name) {
  const match = new RegExp(`^(?:async )?function ${name}\\(`, "m").exec(source);
  assert.ok(match, name);
  return source.slice(match.index, source.indexOf("\n}\n", match.index) + 3);
}

// 市電用の抽出データを、実際に配信する分割時刻表から再構成する。
{
  const { version, chunkCount } = JSON.parse(await read("public/stops-lite.json"));
  const extracted = JSON.parse(await read("public/tram-times.json"));
  const expected = {};
  const distance = new Function(fn(places, "distanceMeters") + "return distanceMeters;")();
  const stops = new Map(data.stops.map(stop => [stop.id, stop]));
  for (let i = 0; i < chunkCount; i++) {
    const chunk = JSON.parse(await read(`public/times-chunks/times-${i}.json`));
    assert.equal(chunk.version, version);
    for (const [id, rows] of Object.entries(chunk.times)) {
      const stop = stops.get(id);
      if (tram.stops.some(t => t.name === stop.name ||
          (Math.abs(t.lat - stop.lat) <= 0.0032 && Math.abs(t.lon - stop.lon) <= 0.0038))) {
        expected[id] = rows;
      }
    }
  }
  assert.deepEqual(extracted, { version, times: expected });
  for (const stop of data.stops) {
    if (tram.stops.some(t => t.name === stop.name || distance(t.lat, t.lon, stop) <= 350)) {
      assert.ok(Object.prototype.hasOwnProperty.call(expected, stop.id), stop.id);
    }
  }
  console.log(`市電乗換の時刻表 ${Object.keys(expected).length} 件が分割データと一致`);
}

function node(tag, value, className) {
  return {
    tag, value, className, children: [], style: {},
    setAttribute() {}, addEventListener(event, action) { this[event] = action; },
    classList: { add() {}, contains() { return false; } },
    replaceChildren() { this.children = []; },
    append(...parts) { this.children.push(...parts); },
    prepend(...parts) { this.children.unshift(...parts); },
    remove() {},
  };
}

function harness(routeSource, depSource, dataset, feed, indexedRoutes = null, liveTrips = {}) {
  const stopsById = new Map(dataset.stops.map(stop => [stop.id, stop]));
  const stopsByName = new Map();
  const toggle = { on: false, getAttribute: () => String(toggle.on) };
  const actions = [];
  const controls = {
    "bottom-home": { click: () => actions.push("home") },
    "place-query": { focus: () => actions.push("focus") },
    "route-tram-toggle": toggle, "route-results": node("div"), itinerary: node("section"),
    "route-results-step": node("p"), "place-status": node("p"),
    "route-origin-step": node("div"), "route-tram": node("div"),
    "route-time": node("div"), "nearby-heading": node("p"), nearby: node("ul"),
    "place-actions": { hidden: false },
    "arrive-by-time": { value: "" }, "time-mode-arrive": { getAttribute: () => "false" },
  };
  const document = { body: node("body") };
  for (const stop of dataset.stops) {
    if (!stopsByName.has(stop.name)) stopsByName.set(stop.name, []);
    stopsByName.get(stop.name).push(stop.id);
  }
  const stopIndex = new Map(dataset.stops.map((stop, idx) => [stop.id, idx]));
  const routesAtStops = ids => indexedRoutes
    ? new Set([...ids].flatMap(id => indexedRoutes[stopIndex.get(id)] ?? [])) : null;
  const requestLog = [], previews = [], boards = [];
  const fetch = async url => {
    previews.push(contents(controls["route-results"]));
    requestLog.push(url);
    return { ok: true, json: () => feed };
  };
  const featureStart = routeSource.indexOf("const tramScheduleNote");
  const feature = featureStart < 0 ? "" : routeSource
    .slice(featureStart, routeSource.indexOf("// 出発地の座標。", featureStart))
    .replace('import("/js/tram.js")', 'Promise.resolve({ collectTramCards })');
  const methods = [
    "routeLineLabel", "durationText", "directCard", "transferTimeText", "transferCard", "transferWalkOption",
    "walkTransferCard", "itineraryLegBus", "itineraryDestinationOf", "itineraryGuideSteps",
    "itineraryLegFare", "itineraryFareText", "buildItineraryShareText", "itineraryStopPoint",
    "itineraryMapModel", "itineraryDetailPlan", "destWalkMinutes", "collectRouteCards", "routeOriginPoint",
    "walkCard", "cardsStartTomorrow", "appendRouteCards", "renderRouteResults", "nearestMissCards",
  ];
  if (routeSource.includes("function isAlreadyHome(")) methods.push("isAlreadyHome", "shouldShowAlreadyHome");
  const departuresMethods = [
    "serviceDay", "runsOn", "callAllowsDrop", "transferWalkMinutes", "isShortTransferLeg", "transferMarginMinutes",
    "transferCautionText", "secondLeg", "transferOptions", "directAlightPosition", "arriveByOptions", "directOptions",
    "dayPrefixOf", "dayPrefixSequence", "arriveBySelected", "arriveByDeadline", "departStartAt",
    "tomorrowSelected", "dayNameOf", "weekdayCharOf", "updateDayChips", "afterDeadlineOptions",
  ];
  const factory = new Function("data", "stopsById", "stopsByName", "element", "routesAtStops", "$", "document", "fetch",
    "liveTrips", "stopRoutes", "stopIndexById", "boards", `
    const jst = 32400, daySeconds = 86400, fullLoaded = true, fullLoadFailed = false;
    const ensureTimesForStops = ids => { boards.push(ids); }, ensureTripsFor = () => null, ensureStopDepartures = () => { searches++; };
    let searches = 0;
    const fares = { flat: { 0: 200 } };
    const fareTo = () => undefined;
    const currentTrip = ({index}) => liveTrips[index] ? {trip: liveTrips[index]} : {};
    const estimate = (bus, position, dep, live = currentTrip(bus)) =>
      ({ predicted: bus.day.start + data.trips[bus.index][position][1] * 60 + (live.trip?.delay ?? 0) });
    const timeText = time => new Date((time + jst) * 1000).toISOString().slice(11, 16);
    const placeShortLabel = place => ({ main: place.name });
    const ITINERARY_SHARE_URL = "https://example.test/";
    const skeletonCard = () => element("div");
    const button = (label, action) => { const n = element("button", label); n.type = "button"; n.addEventListener("click", action); return n; };
    const lastBusPanel = async () => null;
    const TRANSFER_CAUTION_MARGIN_MINUTES = 3;
    let routeDestination, routeOrigin, routeRenderGeneration = 0;
    ${fn(places, "distanceMeters")}
    let distanceNoteHiddenForHome = false;
    ${fn(places, "updateRouteOptionsVisibility")}
    ${departuresMethods.map(name => fn(depSource, name)).join("\n")}
    ${fn(core, "clickableCard")}
    ${methods.map(name => fn(routeSource, name)).join("\n")}
    ${feature}
    ${feature ? tramJs.replace("export async function", "async function") : ""}
    return {
      searches: () => searches,
      render: async (origin, destination, time, position) => {
        routeOrigin = origin === null ? null : {name: origin, ...position};
        routeDestination = destination;
        const now = Date.now;
        try { Date.now = () => time * 1000; await renderRouteResults(); }
        finally { Date.now = now; }
      },
      collectTramCards: typeof collectTramCards === "function" ? collectTramCards : null,
      itineraryFareText, itineraryGuideSteps, itineraryDetailPlan, itineraryMapModel, buildItineraryShareText
    };
  `);
  const env = factory(dataset, stopsById, stopsByName, node, routesAtStops, id => controls[id], document, fetch, liveTrips, indexedRoutes, stopIndex, boards);
  return { ...env, previews, boards, actions, stopsByName, requestLog, toggle, document, controls, results: controls["route-results"] };
}

const day = Date.parse("2026-12-07T00:00:00+09:00") / 1000;
const now = day + 9 * 3600;
const group = { start: "20250601", end: "20270331", mask: "1111111", add: [], rem: [] };
const stop = (id, name, lat) => ({ id, name, lat, lon: 130.7 });
const fixtureStops = [
  stop("o", "バス出発", 32.78), stop("x", "桜町バスターミナル", 32.8),
  stop("d", "バス目的地", 32.84), stop("t", "市電目的地", 32.82),
  stop("mid", "途中", 32.785),
];
const fixtureData = {
  stops: fixtureStops, groups: [group], routes: ["バス"], heads: ["目的地"],
  trips: [[[0, 541], [4, 545], [1, 550]], [[1, 561], [2, 575]], [[0, 542], [3, 590]]],
  times: { o: { 0: [[541, 0, 0, 0], [542, 0, 0, 2]] }, x: { 0: [[561, 0, 0, 1]] } },
};
const fixtureTram = {
  start: group.start, end: group.end, fare: 200, groups: [group], routes: [["A系統", "#E50014"], ["B系統", "#005BAC"]],
  stops: [stop("shiden:o", "市電出発", 32.79), stop("shiden:x", "辛島町", 32.8025),
    stop("shiden:m", "途中電停", 32.81), stop("shiden:t", "市電目的地", 32.82), stop("shiden:mid", "中間電停", 32.795)],
  trips: [[0, 0, "市電目的地", [[0, 543 * 60], [4, 548 * 60], [1, 554 * 60], [2, 559 * 60], [3, 565 * 60]]],
    [0, 1, "次の行き先", [[0, 560 * 60], [1, 571 * 60]]]],
};
const target = (ids, place = null) => ({ place, ids: new Set(ids), wideIds: new Set(ids), walkByName: new Map() });
const fixture = harness(route, departures, fixtureData, fixtureTram);
const contents = n => typeof n === "string" ? n : [n.value, ...n.children.map(contents)].filter(Boolean).join(" ");
assert.doesNotMatch(sw, /tram\.(?:json|js)/);
assert.doesNotMatch(html + dataSource + startup, /tram\.(?:json|js)/);
assert.equal((route.match(/fetch\("\/tram\.json"/g) ?? []).length, 1);
assert.equal((html.match(/id="route-tram-toggle"/g) ?? []).length, 1);
// 切替ボタンの文字のそばには、行程表示の市電ピクトグラム（TRAM_ICON_SVG）と
// 同じ絵のマークが添えられている。
const toggleMark = html.match(/id="route-tram-toggle"[^>]*><svg[^>]*>([\s\S]*?)<\/svg>市電も含める/)?.[1];
const timelineMark = route.match(/const TRAM_ICON_SVG = '<svg[^>]*>([\s\S]*?)<\/svg>'/)?.[1];
assert.ok(toggleMark, "切替ボタンに市電マークが無い");
assert.equal(toggleMark, timelineMark);
// 切替が入っている時は、市電の色＝緑で塗られる（本人の希望 2026-12-07）。
assert.match(style, /\.route-tram button\[aria-pressed="true"\] \{ background: #1b7a43; border-color: #1b7a43; \}/,
  "市電の切替 ON は緑で塗る");
assert.equal(tram.fare, 200);
assert.deepEqual(tram.routes, [["A系統", "#E50014"], ["B系統", "#005BAC"]]);
assert.ok(tram.trips.length > 1000 && tram.groups.length && tram.start < tram.end);
assert.ok(data.stops.every(entry => !entry.id.startsWith("shiden:")));

// 年末年始の市電ダイヤ区分が熊本市交通局の公式案内どおりか。
// 12/31 と 1/1 は GTFS にサービスが無い特別ダイヤで、専用グループだけが走る。
{
  const runsOnFn = new Function(fn(departures, "runsOn") + "return runsOn;")();
  const dayOf = key => {
    const d = new Date(Date.UTC(+key.slice(0, 4), +key.slice(4, 6) - 1, +key.slice(6, 8)));
    return { key, weekday: (d.getUTCDay() + 6) % 7 };
  };
  const running = key => tram.groups.flatMap((g, i) => runsOnFn(g, dayOf(key)) ? [i] : []);
  const saturday = tram.groups.findIndex(g => g.mask === "0000010");
  const holiday = tram.groups.findIndex(g => g.mask === "0000001");
  const special = tram.groups.findIndex(g => g.mask === "0000000" && g.add.includes("20261231"));
  assert.ok(special >= 0, "特別ダイヤのグループが無い");
  assert.deepEqual(running("20261229"), [saturday], "12/29 は土曜ダイヤ");
  assert.deepEqual(running("20261230"), [saturday], "12/30 は土曜ダイヤ");
  assert.deepEqual(running("20261231"), [special], "12/31 は特別ダイヤ");
  assert.deepEqual(running("20270101"), [special], "1/1 は特別ダイヤ");
  assert.deepEqual(running("20270102"), [saturday], "1/2 は土曜ダイヤ");
  assert.deepEqual(running("20270103"), [holiday], "1/3 は日祝ダイヤ");
  // 特別ダイヤのサンプル時刻（公式の特別ダイヤ時刻表、健軍町発 8 時台）。
  const specialTrips = tram.trips.filter(t => t[0] === special);
  assert.equal(specialTrips.length, 300);
  const firstTimes = (routeIdx, headsign) => specialTrips
    .filter(t => t[1] === routeIdx && t[2] === headsign && t[3][0][0] === 0)
    .map(t => t[3][0][1]).filter(s => s >= 8 * 3600 && s < 9 * 3600);
  assert.deepEqual(firstTimes(0, "熊本駅前・田崎橋"), [0, 7, 20, 27, 40, 47].map(m => (8 * 60 + m) * 60));
  assert.deepEqual(firstTimes(1, "上熊本"), [13, 33, 53].map(m => (8 * 60 + m) * 60));
}

// 自宅付近では、便の検索そのものを省き、知らせるだけにする。
{
  assert.match(html, /<div id="route-origin-step">\s*<p class="route-step">.*出発地を確認する[\s\S]*?id="route-origin-status"[^>]*><\/p>\s*<\/div>\s*<p class="route-step" id="route-results-step">.*行き方を見る/);
  assert.match(html, /<div class="route-tram" id="route-tram">[^]*?id="route-tram-toggle"[^]*?id="route-direct-toggle"[^]*?id="route-tram-note"[^>]*>.*<\/small>\s*<\/div>/);
  assert.match(html, /<div class="route-time" id="route-time">/);
  const env = harness(route, departures, fixtureData, fixtureTram);
  const home = { ...target(["t"], { name: "自宅", lat: 32.82, lon: 130.7 }), privateHome: true };
  const near = { geo: true, lat: 32.8201, lon: 130.7, accuracy: 20, distance: 0 };
  const note = "距離と徒歩時間は直線距離からの目安です。";
  const status = env.controls["place-status"];
  status.textContent = note;
  status.hidden = false;
  const checkVisibility = (hidden, headingHidden = hidden) => {
    assert.equal(env.controls["route-results-step"].hidden, hidden, "行き方を見る");
    assert.equal(status.textContent, note);
    assert.equal(status.hidden, hidden, "距離と徒歩時間の注記");
    assert.equal(env.controls["route-origin-step"].hidden, hidden, "出発地の確認");
    assert.equal(env.controls["route-tram"].hidden, hidden, "市電・乗り換え切替");
    assert.equal(env.controls["route-time"].hidden, hidden, "時間指定");
    assert.equal(env.controls["nearby-heading"].hidden, headingHidden, "周辺バス停の見出し");
    assert.equal(env.controls.nearby.hidden, hidden, "周辺バス停の一覧");
  };
  env.controls.nearby.append(node("li", "市電目的地"));
  await env.render("バス出発", home, now, near);
  assert.equal(env.searches(), 0);
  assert.equal(contents(env.results), "もう自宅に着いています");
  assert.equal(env.controls["place-actions"].hidden, false, "行き先カードは残す");
  checkVisibility(true);

  // 同じ現在地のまま別の行き先に切り替え、自宅に戻す。
  const other = target(["d"], fixtureStops[2]);
  await env.render("バス出発", other, now, near);
  checkVisibility(false);
  await env.render("バス出発", home, now, near);
  checkVisibility(true);

  // 遠い、精度不足、位置が取れずバス停を手で選んだ場合。
  for (const position of [{ ...near, lat: 32.78 }, { ...near, accuracy: 100 }, undefined]) {
    const before = env.searches();
    await env.render("バス出発", home, now, position);
    checkVisibility(false);
    assert.equal(contents(env.controls.nearby), "市電目的地");
    assert.ok(env.searches() > before);
    assert.match(contents(env.results), /09:02/);
    assert.doesNotMatch(contents(env.results), /行き先を探す/);
  }

  // 出発地の確定前にも戻す。地図で選んだ時とリセット時は元々見出しがない。
  await env.render("バス出発", home, now, near);
  await env.render(null, other, now);
  checkVisibility(false);
  env.controls.nearby.replaceChildren();
  await env.render(null, { ...other, fromMapPick: true }, now);
  checkVisibility(false, true);
  await env.render("バス出発", home, now, near);
  await env.render(null, null, now);
  checkVisibility(false, true);
}

await fixture.render("バス出発", target(["t"]), now);
assert.deepEqual(fixture.requestLog, []);
assert.doesNotMatch(contents(fixture.results), /時刻表のみ|最速|市電 A系統/);
fixture.toggle.on = true;
await fixture.render("バス出発", target(["t"]), now);
assert.deepEqual(fixture.requestLog, ["/tram.json"]);
assert.match(fixture.previews[0], /市電を含む経路を検索中.*09:02/);
assert.doesNotMatch(contents(fixture.results), /市電を含む経路を検索中/);
assert.match(contents(fixture.results), /最速 市電 時刻表のみ/);
assert.match(contents(fixture.results), /市電の時刻は時刻表どおりです。/);
assert.match(contents(fixture.results), /市電データ：熊本市交通局（CC BY 2.1 JP）/);
fixture.toggle.on = false;
await fixture.render("バス出発", target(["t"]), now);
assert.deepEqual(fixture.requestLog, ["/tram.json"]);
assert.doesNotMatch(contents(fixture.results), /時刻表のみ|最速|市電 A系統/);
const simple = harness(route, departures, fixtureData, fixtureTram);
simple.toggle.on = true;
simple.document.body.classList.contains = className => className === "simple-mode";
await simple.render("バス出発", target(["t"]), now);
assert.deepEqual(simple.requestLog, []);
assert.doesNotMatch(contents(simple.results), /時刻表のみ|最速|市電 A系統/);

const expired = harness(route, departures, fixtureData, { ...fixtureTram, end: "20261206" });
expired.toggle.on = true;
await expired.render("バス出発", target(["t"]), now);
assert.doesNotMatch(contents(expired.results), /市電データ|市電の時刻|時刻表のみ/);

const collect = (env, feed, origin, ids, point = null, deadline = null) =>
  env.collectTramCards(feed, origin, new Set(ids), now, deadline, {}, target(ids), () => true, point);
const oneStopBus = harness(route, departures, {
  ...fixtureData,
  trips: [[[0, 541], [1, 550]], ...fixtureData.trips.slice(1)],
}, fixtureTram);
assert.deepEqual(await collect(oneStopBus, fixtureTram, "バス出発", ["t"]), [],
  "バスで1区間だけ乗って市電に乗り換える案は出さない");
const busToTram = (await collect(fixture, fixtureTram, "バス出発", ["t"]))[0];
assert.equal(busToTram.kind, "transfer");
assert.equal(busToTram.candidate.transferName, "桜町バスターミナル");
assert.equal(busToTram.candidate.transferBoardName, "辛島町");
assert.equal(busToTram.candidate.transferWalkMinutes, 4);
const { kind, candidate } = busToTram;
const detail = fixture.itineraryDetailPlan(kind, candidate, null);
assert.ok(detail.rows.some(row => row.title === "途中電停"));
assert.match(fixture.itineraryFareText(detail.legs), /400円（/);
assert.match(fixture.itineraryFareText([{ tram }, { tram }]), /200円（/);
assert.match(fixture.itineraryFareText([{ tram }, { bus: { route: 9 } }]), /200円から/);
assert.match(fixture.buildItineraryShareText(kind, candidate, null, now), /市電 A系統.*\n[\s\S]*遅れは反映されません。/);
const map = fixture.itineraryMapModel(kind, candidate, null, now);
assert.deepEqual(map.tramLines[0], {
  points: fixtureTram.stops.slice(1, 4).map(({ lat, lon }) => [lat, lon]), color: "#E50014",
});
assert.equal(map.busLines.length, 1);
assert.equal(map.walks.length, 1);

// 両方向の乗換を同時に調べるとき、乗換先の時刻表を先に要求する。
const priority = harness(route, departures, fixtureData, fixtureTram);
// 直通の市電が両方の乗換案を上回らないよう、辛島町で運行を分ける。
const splitFeed = { ...fixtureTram, trips: [
  [0, 0, "辛島町", fixtureTram.trips[0][3].slice(0, 3)],
  [0, 0, "市電目的地", fixtureTram.trips[0][3].slice(2)],
] };
const mixed = await collect(priority, splitFeed, "バス出発", ["d", "t"], fixtureTram.stops[0]);
assert.ok(priority.boards[0].includes("x"));
assert.deepEqual(priority.boards[1], ["o"]);
assert.ok(mixed.some(card => card.candidate.ride1.tram && card.candidate.ride2?.bus));
assert.ok(mixed.some(card => card.candidate.ride1.bus && card.candidate.ride2?.tram));
const tramToBus = await collect(fixture, fixtureTram, "市電出発", ["d"], fixtureTram.stops[0]);
assert.ok(tramToBus.some(card => card.candidate.ride1.tram && card.candidate.ride2?.bus));
assert.ok((await collect(fixture, fixtureTram, "市電出発", ["t"], fixtureTram.stops[0]))
  .some(card => card.kind === "direct"));
assert.deepEqual(await collect(fixture, { ...fixtureTram, end: "20261206" }, "バス出発", ["t"]), []);
assert.deepEqual(await collect(fixture, fixtureTram, "バス出発", ["t"], null, day + 564 * 60), []);
const delayed = harness(route, departures, fixtureData, fixtureTram, null, { 0: { delay: 120 } });
assert.deepEqual(await collect(delayed, fixtureTram, "バス出発", ["t"]), [],
  "運行情報の遅れにより徒歩乗り換えに間に合わない");

const rankingData = {
  ...fixtureData,
  stops: [...fixtureStops, stop("far", "遠い降車停", 32.823)],
  trips: [...fixtureData.trips.slice(0, 2), [[0, 542], [5, 562]]],
};
const ranking = harness(route, departures, rankingData, fixtureTram);
ranking.toggle.on = true;
await ranking.render("バス出発", target(["far"], { name: "行き先", lat: 32.82, lon: 130.7 }), now);
const top = ranking.results.children.find(entry => entry.tag === "article" && entry.className === "bus");
assert.match(contents(top), /最速 市電 時刻表のみ/, "乗り物を降りる時刻と目的地に着く時刻で順位が逆転する");

console.log("test-tram: OK");

if (process.argv.includes("--benchmark")) {
  const baselineSource = file => execFileSync("git", ["show", `origin/main:cloudflare/public/js/${file}.js`],
    { cwd: root, encoding: "utf8" });
  const stopRoutes = routeIndex.routes ?? routeIndex.stopRoutes;
  assert.ok(Array.isArray(stopRoutes), "実データの路線索引を使う");
  const baseline = harness(baselineSource("route"), baselineSource("departures"), data, tram, stopRoutes);
  const off = harness(route, departures, data, tram, stopRoutes);
  const on = harness(route, departures, data, tram, stopRoutes);
  on.toggle.on = true;
  const queries = [
    ["熊本駅前", "熊本城", { lat: 32.8062, lon: 130.7058 }],
    ["上熊本駅前", "熊本市役所", { lat: 32.8032, lon: 130.7079 }],
    ["桜町バスターミナル", "健軍町", { lat: 32.7784, lon: 130.7611 }],
  ];
  const envs = [baseline, off, on];
  for (const [origin, name, point] of queries) {
    assert.ok(baseline.stopsByName.has(origin), origin);
    const nearest = [...data.stops].filter(stop => Number.isFinite(stop.lat) && Number.isFinite(stop.lon))
      .sort((a, b) => Math.hypot(a.lat - point.lat, a.lon - point.lon) - Math.hypot(b.lat - point.lat, b.lon - point.lon));
    const names = [...new Set(nearest.map(stop => stop.name))].slice(0, 5);
    const destination = target(names.flatMap(name => baseline.stopsByName.get(name)), { name, ...point });
    const time = async env => {
      const start = performance.now();
      await env.render(origin, destination, now);
      return performance.now() - start;
    };
    for (const env of envs) for (let i = 0; i < 5; i++) await time(env);
    const samples = envs.map(() => []);
    for (let i = 0; i < 40; i++) {
      for (const [index, env] of envs.entries()) samples[index].push(await time(env));
    }
    assert.equal(contents(off.results), contents(baseline.results));
    const stats = samples.map(values => {
      values.sort((a, b) => a - b);
      return `${values[19].toFixed(2)} / ${values[37].toFixed(2)}`;
    });
    console.log(`${origin} → ${name} | ${stats.join(" | ")} ms (中央値 / 95パーセンタイル)`);
  }
}
