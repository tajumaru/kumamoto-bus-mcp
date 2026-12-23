import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { radarVehicles } from "../src/delay-map.mjs";
import worker from "../src/worker.js";

const vehicle = { lat: 32.8, lon: 130.7 };
const trips = {
  "kumabus:a:b": { vehicle, delay: -90 },
  "dentetsu:2": { vehicle },
  "toshibus:3": { vehicle, delay: Infinity },
  "sankobus:4": { vehicle, delay: 0 },
  missing: {}, partial: { vehicle: { lat: 32 } },
  invalid: { vehicle: { ...vehicle, lon: NaN } },
  string: { vehicle: { ...vehicle, lat: "32" } },
};
const vehicles = radarVehicles(trips);
assert.deepEqual(vehicles, [
  { id: "kumabus:a:b", op: "kumabus", ...vehicle, delaySec: -90 },
  { id: "dentetsu:2", op: "dentetsu", ...vehicle, delaySec: null },
  { id: "toshibus:3", op: "toshibus", ...vehicle, delaySec: null },
  { id: "sankobus:4", op: "sankobus", ...vehicle, delaySec: 0 },
]);

const url = "https://example.org/api/radar";
const request = fetch => worker.fetch(new Request(url + "?test"), {
  ASSETS: { fetch(req) {
    assert.equal(new URL(req.url).pathname, "/trips-lite.json");
    return Response.json({ labels: [["桜町", "C1-2"], ["熊本駅", ""]], trips: { "kumabus:a:b": 0, "dentetsu:2": 1 } });
  } },
  RT_STORE: { idFromName: name => name, get: () => ({ fetch }) },
});
assert.equal((await worker.fetch(new Request(url, { method: "POST" }), {})).status, 405);
for (const result of [new Response(null, { status: 503 }), Response.json({ trips: [] })]) {
  const error = await request(() => result);
  assert.equal(error.status, 502);
  assert.equal(error.headers.get("Cache-Control"), "no-store");
  assert.ok((await error.json()).error);
}
let cached;
globalThis.caches = { default: {
  match: key => { assert.equal(key.url, url); return cached; },
  put: (key, response) => { assert.equal(key.url, url); cached = response; },
} };
const response = await request(req => {
  assert.equal(req.url, "https://rt.internal/api/rt");
  return Response.json({ trips });
});
assert.equal(response.headers.get("Cache-Control"), "public, max-age=30");
const body = await response.json();
assert.ok(Number.isFinite(body.generatedAt));
assert.deepEqual(body.vehicles, [
  { ...vehicles[0], headsign: "桜町", route: "C1-2" },
  { ...vehicles[1], headsign: "熊本駅" },
  ...vehicles.slice(2),
]);
assert.equal(await request(), cached);
delete globalThis.caches;
assert.deepEqual(await (await request()).json(), body);

const page = readFileSync(new URL("../public/delay-map.html", import.meta.url), "utf8");
for (const match of page.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(match[1]);
assert.match(page, /value="live".*今の遅れ[\s\S]*value="usual".*いつもの遅れ[\s\S]*value="radar".*レーダー/);
assert.ok(!page.includes("<h1"), "見出しは置かない");
assert.ok(page.includes("← アプリに戻る"), "戻るは小さい文字リンク");
assert.ok(page.includes('new URLSearchParams(location.search).get("mode") === "radar"'));
assert.ok(page.includes('fetch("/api/radar")'));
assert.ok(page.includes('map.on("zoomend moveend", drawRadar)'));
assert.ok(page.includes("prefers-reduced-motion: reduce"));
const track = new Function("let tracks = new Map();\n" +
  page.slice(page.indexOf("  const fadeMs"), page.indexOf("  const operators")) +
  page.slice(page.indexOf("  function trackPositions"), page.indexOf("  function drawRadar")) +
  "return trackPositions;")();
const bus = vehicles[0];
assert.equal(track([bus], 0)[0].faded, false);
assert.equal(track([bus], 179999)[0].faded, false);
assert.equal(track([bus], 180000)[0].faded, true);
assert.equal(track([bus], 299999)[0].faded, true);
assert.deepEqual(track([bus], 300000), []);
assert.deepEqual(track([bus], 330000), []);
assert.equal(track([{ ...bus, lon: 131 }], 360000)[0].faded, false);
assert.ok(page.includes("オレンジの輪は1〜4分、赤い輪は5分以上の遅れを示します"));
let popupText;
const draw = new Function("L", "map", "document", "markers", "radar",
  page.slice(page.indexOf("  const clusterPx"), page.indexOf("  const markers =")) +
  page.slice(page.indexOf("  function drawRadar"), page.indexOf('  map.on("zoomend moveend", drawRadar)')) +
  "let buses; return vehicles => { buses = vehicles; drawRadar(); return markers.icon.className; };")({
  divIcon: options => options,
  marker: (_, { icon }) => ({
    bindPopup() { return this; },
    on() { return this; },
    addTo(markers) { markers.icon = icon; },
  }),
}, { project: () => ({ x: 0, y: 0 }) }, { createElement: () => ({ append(text) { popupText = text; } }) },
{ clearLayers() { this.icon = null; } }, true);
const ring = (...delays) => draw(delays.map((delaySec, i) => ({ ...vehicles[i], delaySec })));
assert.equal(ring(null), "radar-bus");
assert.match(popupText, /遅れ不明$/);
assert.equal(ring(-300), "radar-bus");
assert.equal(ring(59), "radar-bus");
assert.equal(ring(60), "radar-bus delay-warn");
assert.equal(ring(299), "radar-bus delay-warn");
assert.equal(ring(300), "radar-bus delay-late");
assert.equal(ring(0), "radar-bus");
assert.match(popupText, /定刻通り$/);
assert.equal(ring(null, 59), "radar-group");
assert.equal(ring(null, 60, 0), "radar-group delay-warn");
assert.equal(ring(299, 300, null), "radar-group delay-late");
assert.equal(ring(600, 60), "radar-group delay-late");

// 更新失敗時、古い座標が表示対象外でも運行ゼロとは言えない。
{
  const radarCount = {}, stamp = { textContent: "12:00 時点の情報" };
  const refresh = new Function("radarCount", "stamp", `
    let generation = 1, loading = true, vehicles = [{}], buses;
    const fetch = async () => ({ ok: false }), trackPositions = () => [], drawRadar = () => {};
    const map = { getContainer: () => ({ classList: { toggle() {} } }) };
    ${page.slice(page.indexOf("  let radarFailed"), page.indexOf("  const card ="))}
    showRadar(); return refreshRadar;
  `)(radarCount, stamp);
  assert.equal(radarCount.textContent, "現在地を確認できるバスがありません");
  await refresh(1);
  assert.equal(radarCount.textContent, "バスの位置を取得できませんでした");
  assert.equal(stamp.textContent, "12:00 時点の情報");
}
assert.ok(page.includes("const clusterPx = 44"));
assert.match(page, /\.radar-bus::after, \.radar-group::after\s*\{[^}]*width: 44px; height: 44px/);
assert.match(page, /\.back-app\s*\{[^}]*min-height: 44px/);
assert.match(page, /#bands button\s*\{[^}]*min-height: 44px; font-size: 1rem/);
console.log("radar tests passed");
