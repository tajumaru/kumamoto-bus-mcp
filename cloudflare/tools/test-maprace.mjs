import { strictElements } from "./strict-elements.mjs";
import { sliceBetween, sliceFunction } from "./source-slice.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [mapSource, detailSource] = await Promise.all(
  ["map", "detail"].map(name => readFile(new URL(`../public/js/${name}.js`, import.meta.url), "utf8")),
);

const toggleSource = sliceBetween(mapSource, '$("map-toggle").addEventListener');
const currentRequest = sliceFunction(mapSource, "isCurrentMapRequest");
const makeToggle = new Function("strictElements", "loadMap", "routeFollowsRoad = true", `
  ${sliceBetween(mapSource, "const roadRouteFailure =", ";")}
  let activeBus = { index: 0 };
  let mapBusIndex = null, routeRequest, click;
  const clearDetailRainRadar = () => {};
  const map = null;
  const mapEl = { hidden: true };
  const attributes = new Map();
  const toggle = {
    addEventListener: (_, handler) => { click = handler; },
    setAttribute: (name, value) => attributes.set(name, value),
  };
  const status = { hidden: true };
  const radar = { hidden: true };
  const $ = strictElements({
    map: mapEl, "detail-status": status, "map-toggle": toggle, "map-radar-ui": radar,
  });
  ${currentRequest}
  ${toggleSource}
  return {
    $, click, mapEl, attributes, status, radar,
    switchBus() {
      routeRequest.abort();
      activeBus = { index: 1 };
      mapBusIndex = null;
    },
  };
`).bind(null, strictElements);

{
  let request;
  const response = Promise.withResolvers();
  const env = makeToggle((_, pending) => {
    request = pending;
    env.mapEl.hidden = false;
    return response.promise;
  });
  assert.throws(() => env.$("unknown"), /未知のID: unknown/);
  const opening = env.click();
  await env.click();
  assert.equal(request.signal.aborted, true);
  response.resolve(true);
  await opening;
  assert.equal(env.mapEl.hidden, true);
  assert.equal(env.attributes.get("aria-expanded"), "false");
  assert.equal(env.attributes.get("aria-label"), "地図を見る");
}

{
  let loads = 0;
  const env = makeToggle(() => ++loads > 0, false);
  await env.click();
  env.status.textContent = "道路経路を取得できないため、バス停を直線で結んでいます。";
  env.status.hidden = false;
  await env.click();
  assert.equal(env.status.hidden, true);
  await env.click();
  assert.equal(loads, 2, "直線表示の地図を開き直すと道路経路を再取得する");
}

{
  let loads = 0;
  const oldResponse = Promise.withResolvers();
  const env = makeToggle(() => ++loads === 1 ? oldResponse.promise : true);
  const openingOld = env.click();
  env.switchBus();
  await env.click();
  await env.click();
  oldResponse.resolve(false);
  await openingOld;
  assert.equal(env.mapEl.hidden, true);
  assert.equal(env.attributes.get("aria-expanded"), "false");
  await env.click();
  assert.equal(env.mapEl.hidden, false);
  assert.equal(env.radar.hidden, false);
  assert.equal(env.attributes.get("aria-expanded"), "true");
  assert.equal(loads, 2, "読み込み済みの地図は再取得しない");
}

{
  let loads = 0;
  const env = makeToggle(async () => {
    if (++loads === 1) {
      env.mapEl.hidden = false;
      throw new Error("地図の初期化に失敗");
    }
    return true;
  });
  await env.click();
  assert.equal(env.mapEl.hidden, true);
  assert.equal(env.status.hidden, false);
  assert.equal(env.status.textContent, "地図を読み込めませんでした。");
  await env.click();
  assert.equal(loads, 2, "例外の後は同じ便でも再試行する");
  assert.equal(env.mapEl.hidden, false);
  assert.equal(env.radar.hidden, false);
  assert.equal(env.status.hidden, true);
}

const distanceSource = sliceBetween(mapSource, "function pointDistanceMeters", "// 現在位置（calls");
const summarySource = sliceBetween(detailSource, "summary.textContent = `バスは今", "summary.hidden = false;");
const renderSummary = new Function("data", "routeLatLngs", "routeFollowsRoad", `
  const activeBus = { index: 0, position: 1 };
  const mapBusIndex = 0;
  const calls = [[0], [1]];
  const at = 0;
  const summary = {};
  ${distanceSource}
  ${summarySource}
  return summary.textContent;
`);
const stops = [{ name: "出発", lat: 0, lon: 0 }, { lat: 0, lon: 0.011 }];
// 距離は出さない（2026-12-21）。どの経路形状でも文は同じ。
assert.equal(renderSummary({ stops }, undefined, false), "バスは今「出発」（あと1停留所）");
assert.equal(renderSummary({ stops }, [[0, 0], [0, 0.011]], false), "バスは今「出発」（あと1停留所）");
assert.equal(renderSummary({ stops }, [[0, 0], [0.003, 0.0055], [0, 0.011]], true), "バスは今「出発」（あと1停留所）");
assert.equal(renderSummary({ stops: [stops[0], {}] }, undefined, false),
  "バスは今「出発」（あと1停留所）");

console.log("test-maprace: ok");
