import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [route, places] = await Promise.all(
  ["route", "places"].map(name => readFile(new URL(`../public/js/${name}.js`, import.meta.url), "utf8")),
);

function readFunction(source, name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}

const { distanceMeters, walkDiagramSteps, walkDiagramLandmark } = new Function([
  readFunction(places, "distanceMeters"),
  ...["walkDiagramEntries", "walkDiagramSteps", "walkDiagramLandmark"].map(name => readFunction(route, name)),
  "return { distanceMeters, walkDiagramSteps, walkDiagramLandmark };",
].join("\n"))();

const point = (north, east) => [32.8 + north * .00001, 130.7 + east * .00001];
const distance = (from, [lat, lon]) => distanceMeters(...from, { lat, lon });
const start = { type: "start" };
const a = point(0, 0);
const b = point(80, 0);
const c = point(80, 80);
const d = point(160, 80);
const n = point(160, 0);

assert.deepEqual(walkDiagramSteps([a, b, n]), [
  start, { type: "goal", metersFromPrev: distance(a, b) + distance(b, n) },
]);
const right = walkDiagramSteps([a, b, c]);
assert.deepEqual(right.slice(0, 2), [start, { type: "turn", direction: "right", metersFromPrev: distance(a, b) }]);
assert.equal(right[2].type, "goal");
assert.ok(Math.abs(right[2].metersFromPrev - distance(b, c)) < 1e-8);
assert.equal(walkDiagramSteps([a, b, point(80, -80)])[1].direction, "left");

const multiple = walkDiagramSteps([a, b, c, d]);
assert.deepEqual(multiple.map(step => step.type), ["start", "turn", "turn", "goal"]);
assert.deepEqual(multiple.slice(1, 3).map(step => step.direction), ["right", "left"]);
for (const [i, [from, to]] of [[a, b], [b, c], [c, d]].entries()) {
  assert.ok(Math.abs(multiple[i + 1].metersFromPrev - distance(from, to)) < 1e-8);
}

assert.deepEqual(walkDiagramSteps([a, b, point(160, 25), point(240, 0)]).map(step => step.type),
  ["start", "goal"]);
for (const points of [[], [a]]) {
  assert.deepEqual(walkDiagramSteps(points), [start, { type: "goal", metersFromPrev: 0 }]);
}

const noise = point(80, -2);
assert.ok(distance(b, noise) < 5);
const noisy = walkDiagramSteps([a, b, noise, c]);
assert.equal(noisy[1].direction, "right");
assert.equal(noisy[1].metersFromPrev, distance(a, b));
assert.deepEqual(noisy.map(step => step.type), ["start", "turn", "goal"]);

const close = point(80, 20);
const merged = walkDiagramSteps([a, b, close, point(20, 0)]);
assert.ok(distance(b, close) < 40);
assert.deepEqual(merged.map(step => step.type), ["start", "turn", "goal"]);
assert.equal(merged[1].metersFromPrev, distance(a, b) + distance(b, close));

const pois = {
  park: [["公園", ...point(60, 0)]],
  shop: [["お店", ...point(20, 0), "熊本店"]],
};
assert.equal(walkDiagramLandmark(pois, ...a), "お店 熊本店");
assert.equal(walkDiagramLandmark(pois, ...point(60, 0)), "公園");
assert.equal(walkDiagramLandmark(pois, ...point(160, 0)), null);
assert.equal(walkDiagramLandmark(null, ...a), null);

function element(tag, text, className) {
  return {
    tag, text, className, children: [],
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(type, handler) { this[type] = handler; },
    focus() { this.focused = true; },
    after(button) { this.button = button; },
    setAttribute() {},
    scrollIntoView() {},
    remove() {},
    classList: { add() {} },
  };
}

const home = { name: "登録した自宅名", lat: 32.812345, lon: 130.712345 };
const facility = { name: "公開施設", lat: d[0], lon: d[1] };
const publicDestination = { place: facility, publicFacility: true };
const alightName = "降車バス停";
const publicStop = { name: alightName, lat: a[0], lon: a[1] };
const otherStop = { name: alightName, lat: b[0], lon: b[1] };

async function renderDiagram({
  nearest = { name: "最寄りバス停", distance: 81 },
  geometry = [a, b, c], destinationPoint = c, road = true, stale = false, hidden = false, simple = false,
  destination = { place: home, privateHome: true }, kind = "direct",
  walkDestMinutes = 2, stops = [otherStop, publicStop], hasRide = true,
  simpleResult = null, openTwice = false, retry = false, transfer = null, switchPending = false,
} = {}) {
  const urls = [];
  const directionCalls = [];
  const item = { arrStopName: alightName, walkDestMinutes, destination, ...transfer?.item };
  const itinerary = { kind, item };
  const walkRow = element("span");
  const nodes = {
    itinerary: { hidden, scrollIntoView() {} },
    "itinerary-steps": element("ol"),
    "itinerary-title": element("h2"),
    "itinerary-sub": element("div"),
    "walk-diagram-modal": { hidden: true },
    "walk-diagram-content": element("div"),
    "walk-diagram-close": element("button"),
  };
  let switchItinerary;
  const deps = {
    mapPickName: "地図で選んだ場所",
    $: id => nodes[id],
    document: { body: { classList: { contains: name => name === "simple-mode" && simple } } },
    currentItinerary: itinerary,
    simpleMode: simple, simpleVoiceResult: simpleResult, simpleVoicePhase: "result", simpleView: "voice",
    routeDestination: publicDestination,
    data: transfer?.data ?? { trips: [[[0], [1]]], stops },
    stopsByName: new Map([[alightName, stops.map((_, id) => id)]]),
    stopsById: new Map(stops.entries()),
    resetItineraryReturn() {},
    itineraryGuideSteps: () => transfer?.steps ?? [
      { stop: true, time: null, leg: { alightPosition: 1 } },
      { stop: true, time: null, alightName },
      { stop: false, time: null, divider: "walk" },
      { stop: true, time: null, head: "行き先 着" },
    ],
    itineraryLegBus: leg => hasRide && !leg.tram ? { index: leg.index ?? 0, position: 0 } : null,
    durationText: String,
    placeShortLabel: place => ({ main: place.name }),
    placeLabelParts: place => ({ main: place.name }),
    dayPrefixSequence: () => () => "",
    timelineDot: () => element("span"),
    simplePositionText: () => null,
    updateItineraryFare() {},
    ensureFareIndex: async () => {},
    closeWalkDirection() {},
    openWalkDirection(latlngs, names) { directionCalls.push({ latlngs, names }); },
    nearestHomeStop(position) {
      assert.deepEqual(position, { lat: home.lat, lon: home.lon });
      return nearest;
    },
    itineraryStopPoint: name => ({
      "降車バス停": a,
      "最寄りバス停": destinationPoint,
    })[name] ?? null,
    element,
    timeoutSignal: () => undefined,
    async fetch(url) {
      urls.push(url);
      await Promise.resolve();
      if (stale) switchItinerary();
      return {
        ok: road || (retry && urls.length > 1),
        json: async () => ({ routes: [{ geometry: { coordinates: geometry.map(([lat, lon]) => [lon, lat]) } }] }),
      };
    },
    lockBodyScroll() {},
    unlockBodyScroll() {},
    loadPoiData: async () => null,
  };
  const env = new Function(...Object.keys(deps), [
    "let itineraryFareLegs, itineraryLive, itineraryLiveTripIndex, walkDiagramOpener;",
    readFunction(places, "distanceMeters"),
    ...["fetchWalkRouteLatLngs", "resolveWalkLatLngs", "walkDiagramEntries",
      "walkDiagramLandmark", "walkDiagramPoint", "walkDiagramAlightPoint",
      "itineraryDestinationOf", "openWalkDiagram", "closeWalkDiagram",
      "transferWalkStop", "addTransferWalkDiagramButton", "walkDiagramVisible",
      "addLazyWalkDiagramButton", "addWalkDiagramButton", "showItinerary"].map(name => readFunction(route, name)),
    "return { addLazyWalkDiagramButton, addWalkDiagramButton, showItinerary, closeWalkDiagram, switchItinerary: () => { currentItinerary = {}; } };",
  ].join("\n"))(...Object.values(deps));
  switchItinerary = env.switchItinerary;
  let row = walkRow;
  if (simpleResult) {
    env.addLazyWalkDiagramButton({ simpleResult }, row, element("button", "降りたあとの歩き方を見る", "walk-diagram-open"),
      { fromName: alightName, toName: "中央病院", from: a, to: c });
  } else if (destination?.privateHome && !transfer) {
    await env.addWalkDiagramButton(itinerary, walkRow);
  } else {
    env.showItinerary(kind, item);
    row = (transfer ? nodes["itinerary-steps"].children[2] : nodes["itinerary-steps"].children.at(-2)).children.at(-1);
    assert.deepEqual(urls, [], "公開施設ではボタンを押すまで通信しない");
  }
  const button = row.children.find(node => node.className === "walk-diagram-open") ?? nodes["itinerary-steps"].button;
  const transferButton = () => nodes["itinerary-steps"].children[2].children.at(-1).children
    .find(node => node.text === "乗り換えの徒歩の図を見る");
  const pending = button?.click();
  if (openTwice) await button.click();
  if (switchPending) env.showItinerary(kind, item);
  await pending;
  const status = button && row.children[row.children.indexOf(button) + 1];
  const firstStatus = status?.textContent;
  if (retry) await button.click();
  const content = nodes["walk-diagram-content"];
  return { urls, button, row, rows: content.children[0]?.children, firstStatus, status,
    direction: content.children[1], directionCalls, modal: nodes["walk-diagram-modal"], close: env.closeWalkDiagram,
    finalButton: transfer && nodes["itinerary-steps"].children[5]?.children.at(-1).children
      .find(node => node.text === "降りたあとの歩き方を見る"),
    async switchAndOpen() { env.showItinerary(kind, item); await transferButton().click(); },
  };
}

const simpleDiagram = await renderDiagram({ simple: true, simpleResult: {}, hidden: true });
assert.equal(simpleDiagram.direction.text, "方向あってる？");
simpleDiagram.direction.click();
assert.deepEqual(simpleDiagram.directionCalls, [{
  latlngs: [a, b, c], names: { fromName: alightName, toName: "中央病院" },
}]);

const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
assert.match(html, /id="walk-diagram-title"[^>]*>降りたあとの歩き方<\/p>/);
function endpointText(row, heading = "バス停を探す") {
  const [icon, label] = row.children;
  const svg = html.split("</svg>" + heading)[0].split("<svg ").at(-1);
  assert.equal(icon.innerHTML, "<svg " + svg.replaceAll("1em", "24") + "</svg>");
  return label.children.map(node => node.text);
}

const expectedStart = ["降車バス停", "ここで降ります"];
const diagram = await renderDiagram();
assert.deepEqual(diagram.urls, [
  `https://routing.openstreetmap.de/routed-foot/route/v1/driving/${a[1]},${a[0]};${c[1]},${c[0]}?overview=full&geometries=geojson`,
]);
for (const coordinate of [home.lat, home.lon, home.name, encodeURIComponent(home.name)]) {
  assert.ok(!diagram.urls[0].includes(String(coordinate)));
}
assert.deepEqual(endpointText(diagram.rows[0]), expectedStart);
assert.deepEqual(diagram.rows.slice(1, -2).map(row => row.children.at(-1)?.text ?? row.text),
  ["約2分 歩く", "右に曲がる", "約1分 歩く"]);
assert.deepEqual(endpointText(diagram.rows.at(-2)), ["最寄りバス停", "自宅の最寄りのバス停"]);
assert.equal(diagram.rows.at(-1).text, "ここから自宅まで 約2分");
assert.ok(!JSON.stringify(diagram.rows).includes(home.name));
assert.equal(diagram.direction.text, "方向あってる？");
diagram.direction.click();
assert.equal(diagram.urls.length, 1);
assert.deepEqual(diagram.directionCalls, [{
  latlngs: [a, b, c],
  names: { fromName: alightName, toName: "最寄りバス停" },
}]);

for (const [distance, minutes] of [[0, 1], [80, 1], [81, 2], [160, 2], [161, 3]]) {
  const same = await renderDiagram({ nearest: { name: "降車バス停", distance } });
  assert.deepEqual(same.urls, []);
  assert.equal(same.rows.length, 2);
  assert.deepEqual(endpointText(same.rows[0]), expectedStart);
  assert.equal(same.rows[1].text, `ここから自宅まで 約${minutes}分`);
  assert.equal(same.rows[1].className, "walk-diagram-segment");
  assert.match(same.direction.text, /方向ははっきりしません/);
  assert.deepEqual(same.directionCalls, []);
  assert.deepEqual(same.urls, []);
}

const failed = await renderDiagram({ road: false });
assert.equal(failed.urls.length, 1);
assert.equal(failed.button, undefined);
for (const options of [{ nearest: null }, { destinationPoint: null }]) {
  const missing = await renderDiagram(options);
  assert.deepEqual(missing.urls, []);
  assert.equal(missing.button, undefined);
}
const staleHome = await renderDiagram({ stale: true });
assert.equal(staleHome.urls.length, 1);
assert.equal(staleHome.button, undefined);
for (const guard of ["hidden", "simple"]) {
  const same = await renderDiagram({ nearest: { name: alightName, distance: 0 }, [guard]: true });
  assert.deepEqual(same.urls, []);
  assert.equal(same.button, undefined);
}

const dropped = await renderDiagram({ destination: { place: { ...facility, mapPick: true } } });
assert.equal(dropped.button, undefined);
assert.ok(dropped.row.children.some(node => node.text?.includes("地図で直接選んだ場所")));
assert.deepEqual(dropped.urls, []);

const rounded = await renderDiagram({
  destination: publicDestination, geometry: [a, point(90, 0), point(90, 107)],
});
assert.equal(rounded.rows[0].className, "walk-diagram-segment");
assert.deepEqual(rounded.rows.filter(row => row.className === "walk-diagram-segment").map(row => row.text),
  ["降りてから 約3分 歩きます", "約2分 歩く", "約2分 歩く"]);

const expectedPublicUrl =
  `https://routing.openstreetmap.de/routed-foot/route/v1/driving/${a[1]},${a[0]};${d[1]},${d[0]}?overview=full&geometries=geojson`;
for (const kind of ["direct", "transfer"]) {
  const result = await renderDiagram({ destination: publicDestination, kind, openTwice: true });
  assert.equal(result.button.text, "降りたあとの歩き方を見る");
  assert.deepEqual(result.urls, [expectedPublicUrl]);
  assert.deepEqual(endpointText(result.rows[1]), expectedStart);
  assert.deepEqual(endpointText(result.rows.at(-1), "行き先から探す"), [facility.name]);
  assert.equal(result.direction.text, "コンパスで方向を確認");
}

// 保存した JSON からチップを再描画し、選び直した行き先で図の表示条件を検証する。
for (const flag of [true, undefined, false, "true"]) {
  const destination = new Function("place", `
    ${["placeFavoriteEntry", "savePlaceFavorites", "renderPlaceFavorites"]
      .map(name => readFunction(places, name)).join("\n")}
    const placeLabelOf = p => p.name;
    const placeFavKey = "favorites", data = {}, showHomeView = () => false;
    let saved, click, selected;
    const localStorage = { setItem(key, value) { saved = value; } };
    const $ = () => ({ replaceChildren() {}, append() {} });
    const element = () => ({});
    const button = (name, handler) => {
      click = handler;
      return { classList: { add() {} } };
    };
    const showNearby = (place, options) => { selected = { place, ...options }; };
    let placeFavorites = [placeFavoriteEntry(place)];
    savePlaceFavorites();
    placeFavorites = JSON.parse(saved);
    renderPlaceFavorites();
    click();
    return selected;
  `)({ ...facility, publicFacility: flag });
  assert.equal(destination.place.publicFacility, flag === true ? true : undefined);
  const result = await renderDiagram({ destination });
  assert.deepEqual(result.urls, flag === true ? [expectedPublicUrl] : []);
}

const samePoint = await renderDiagram({
  destination: { ...publicDestination, place: { ...facility, lat: a[0], lon: a[1] } },
});
assert.deepEqual(samePoint.urls, []);
assert.equal(samePoint.rows.length, 2);
const recovered = await renderDiagram({ destination: publicDestination, road: false, retry: true });
assert.match(recovered.firstStatus, /道順を取得できませんでした/);
assert.deepEqual(recovered.urls, [expectedPublicUrl, expectedPublicUrl]);
assert.equal(recovered.status.textContent, "");
assert.ok(recovered.rows);
const oldPublic = await renderDiagram({ destination: publicDestination, stale: true });
assert.deepEqual(oldPublic.urls, [expectedPublicUrl]);
assert.equal(oldPublic.rows, undefined);

for (const options of [
  { destination: { place: { ...facility, name: "地図で選んだ場所" } } },
  { destination: { place: { ...facility, name: "保存済みの場所", publicFacility: true } } },
  { destination: { publicFacility: true } },
  { simple: true },
  { stops: [otherStop, { ...publicStop, lat: "" }] },
  { hasRide: false },
  ...[0, -1, Infinity, NaN, "2"].map(walkDestMinutes => ({ walkDestMinutes })),
  ...[null, undefined, "", " ", Infinity, 91].map(lat => ({
    destination: { ...publicDestination, place: { ...facility, lat } },
  })),
]) {
  const result = await renderDiagram({ destination: publicDestination, ...options });
  assert.equal(result.button, undefined);
  assert.deepEqual(result.urls, []);
}

for (const stops of [[publicStop], [publicStop, publicStop]]) {
  const result = await renderDiagram({ destination: publicDestination, stops, hasRide: false });
  assert.deepEqual(result.urls, [expectedPublicUrl]);
}
function transferFixture({ tram = false, minutes = 3, sameName = false, fromPlatform = "1",
  toPoint = c, missingRide = false, ambiguous = false, terminal = false, finalWalk = false } = {}) {
  const fromName = terminal ? "桜町バスターミナル" : alightName;
  const boardName = sameName || terminal ? fromName : "乗車バス停";
  const stop = (name, coords) => ({ name, lat: coords[0], lon: coords[1] });
  const stops = [stop("出発", b), stop(fromName, a), stop(boardName, toPoint)];
  const calls = [[2], [1]];
  const second = tram ? { tram: { stops }, calls, from: 0, to: 1 } : { index: missingRide ? 2 : 1, alightPosition: 1 };
  return {
    item: { transferName: fromName, transferBoardName: boardName, transferWalkMinutes: minutes,
      transferPfFrom: fromPlatform, transferPfTo: "2", hasTram: tram },
    data: { stops, trips: [ambiguous ? [[0], [1], [1]] : [[0], [1]], calls] },
    steps: [
      { leg: { index: 0 }, stop: true, time: null },
      { alightName: fromName, stop: true, time: null, link: "break" },
      { divider: "break", stop: false, time: null },
      { leg: second, stop: true, time: null },
      { alightName, stop: true, time: null },
      ...(finalWalk ? [{ divider: "walk", stop: false, time: null }] : []),
    ],
  };
}

const transferUrl =
  `https://routing.openstreetmap.de/routed-foot/route/v1/driving/${a[1]},${a[0]};${c[1]},${c[0]}?overview=full&geometries=geojson`;
const transferOptions = { kind: "transfer", walkDestMinutes: 0 };
for (const fixture of [{ tram: true }, { sameName: true }, {}]) {
  const result = await renderDiagram({ ...transferOptions, transfer: transferFixture(fixture), openTwice: true });
  assert.deepEqual(result.urls, [transferUrl]);
  assert.equal(result.button.text, "乗り換えの徒歩の図を見る");
  assert.deepEqual(endpointText(result.rows[1]), expectedStart);
  assert.deepEqual(endpointText(result.rows.at(-1)),
    [`${fixture.sameName ? alightName : "乗車バス停"}（2のりば）`, "ここで乗り換えます"]);
  assert.equal(result.direction.text, "コンパスで方向を確認");
  result.close();
  assert.equal(result.button.focused, true);
  await result.button.click();
  assert.equal(result.modal.hidden, false);
  assert.deepEqual(result.urls, [transferUrl]);
  await result.switchAndOpen();
  assert.deepEqual(result.urls, [transferUrl, transferUrl]);
}

for (const fixture of [{ minutes: 0 }, { toPoint: a }, { toPoint: [null, c[1]] },
  { sameName: true, fromPlatform: "" }, { sameName: true, missingRide: true }, { ambiguous: true }, { terminal: true }]) {
  const result = await renderDiagram({ ...transferOptions, transfer: transferFixture(fixture) });
  assert.equal(result.button, undefined);
  assert.deepEqual(result.urls, []);
}
for (const options of [{ road: false }, { switchPending: true }]) {
  const result = await renderDiagram({ ...transferOptions, transfer: transferFixture(), ...options });
  assert.deepEqual(result.urls, [transferUrl]);
  assert.equal(result.modal.hidden, true);
  assert.equal(result.rows, undefined);
}
const transferRetry = await renderDiagram({ ...transferOptions, transfer: transferFixture(), road: false, retry: true });
assert.deepEqual(transferRetry.urls, [transferUrl, transferUrl]);
assert.ok(transferRetry.rows);

const both = await renderDiagram({
  ...transferOptions, destination: publicDestination, walkDestMinutes: 2,
  transfer: transferFixture({ finalWalk: true }),
});
assert.ok(both.finalButton);
both.close();
assert.equal(both.button.focused, true);
assert.equal(both.finalButton.focused, undefined);
await both.finalButton.click();
both.close();
assert.equal(both.finalButton.focused, true);
assert.deepEqual(both.urls, [transferUrl, expectedPublicUrl]);

console.log("walk diagram steps, landmarks, OSRM coordinates, minutes and button guards passed");
