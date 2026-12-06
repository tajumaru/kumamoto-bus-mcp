// 行き方の地図の雨雲レーダー（RainViewer）の単体テスト。最新フレームの
// 取得・タイル URL・時刻ラベルの組み立てと、ボタンの付け外し（成功時は
// 半透明レイヤー＋チップ＋凡例、失敗時は何も重ねず状態欄で知らせる、
// 取得中に閉じたら重ねない）を、fetch と DOM の差し替えで検証する。
process.env.TZ = "Asia/Tokyo";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const routeSource = await readFile(new URL("../public/js/route.js", import.meta.url), "utf8");
const placesSource = await readFile(new URL("../public/js/places.js", import.meta.url), "utf8");

function sliceFunction(name, source = html) {
  const start = source.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}

function sliceAsyncFunction(name, source = html) {
  const start = source.indexOf(`async function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}

const failDecl = /const RAIN_RADAR_FAIL_MESSAGE = "[^"]*";/.exec(html);
assert.ok(failDecl, "RAIN_RADAR_FAIL_MESSAGE が無い");

// --- 純粋な組み立て：タイル URL と時刻ラベル ---
const pureFactory = new Function(
  `${sliceFunction("rainRadarTileUrl")}\n${sliceFunction("rainRadarTimeLabel")}\n` +
  `${sliceAsyncFunction("fetchLatestRainFrame")}\n` +
  "return { rainRadarTileUrl, rainRadarTimeLabel, fetchLatestRainFrame };",
);
const pure = pureFactory();
assert.equal(
  pure.rainRadarTileUrl({ path: "/v2/radar/abc123" }),
  "https://tilecache.rainviewer.com/v2/radar/abc123/256/{z}/{x}/{y}/2/1_1.png",
  "タイル URL はモックで承認された配色（2/1_1）で組み立てる",
);
const start = 1767193200; // 2026-01-01 00:00 JST
assert.equal(pure.rainRadarTimeLabel(start + 21 * 3600 + 10 * 60), "21:10ごろの雨雲");
assert.equal(pure.rainRadarTimeLabel(start + 5 * 3600 + 5 * 60), "5:05ごろの雨雲",
  "分は0埋め、時は0埋めしない");

// --- 最新フレームの取得：past の最後が最新。失敗・空は null ---
{
  const frame = { time: 123, path: "/v2/radar/new" };
  let url = null;
  const got = await pure.fetchLatestRainFrame(async requested => {
    url = requested;
    return { ok: true, json: async () => ({ radar: { past: [{ time: 100, path: "/v2/radar/old" }, frame] } }) };
  });
  assert.equal(url, "https://api.rainviewer.com/public/weather-maps.json");
  assert.deepEqual(got, frame, "past の最後のフレームを返す");
  assert.equal(await pure.fetchLatestRainFrame(async () => ({ ok: false, json: async () => ({}) })), null,
    "HTTP エラーは null");
  assert.equal(await pure.fetchLatestRainFrame(async () => ({ ok: true, json: async () => ({ radar: { past: [] } }) })), null,
    "フレームが空なら null");
  assert.equal(await pure.fetchLatestRainFrame(async () => ({ ok: true, json: async () => ({}) })), null,
    "形が違う応答は null");
  assert.equal(await pure.fetchLatestRainFrame(async () => { throw new Error("network"); }), null,
    "通信失敗は null");
}

// --- 付け外し：偽 DOM と偽 Leaflet で toggleRainRadar を動かす ---
function makeEnv() {
  const els = {
    "place-map-radar-btn": {
      disabled: false,
      attrs: new Map([["aria-pressed", "false"]]),
      setAttribute(name, value) { this.attrs.set(name, value); },
    },
    "place-map-radar-time": { hidden: true, textContent: "" },
    "place-map-radar-legend": { hidden: true },
    "place-map-radar-ui": { hidden: false },
    "place-map-modal": { hidden: false },
    "place-map-status": { hidden: true, textContent: "" },
  };
  const layers = [];
  const factory = new Function(
    "$", "L", "placeMap",
    `let rainRadarLayer = null;\nlet placeMapRequest = 0;\n${failDecl[0]}\n` +
    `${sliceFunction("rainRadarTileUrl")}\n${sliceFunction("rainRadarTimeLabel")}\n` +
    `${sliceAsyncFunction("fetchLatestRainFrame")}\n${sliceFunction("clearRainRadar")}\n` +
    `${sliceFunction("hideRainRadarUi")}\n${sliceAsyncFunction("toggleRainRadar")}\n` +
    "return { toggleRainRadar, hideRainRadarUi, els: null, " +
    "bumpRequest() { placeMapRequest++; }, layer: () => rainRadarLayer };",
  );
  const fakeMap = { name: "fakeMap" };
  const L = {
    tileLayer(url, options) {
      const layer = {
        url, options, removed: false,
        addTo(map) { this.map = map; layers.push(this); return this; },
        remove() { this.removed = true; },
      };
      return layer;
    },
  };
  const env = factory(id => els[id], L, fakeMap);
  env.els = els;
  env.layers = layers;
  return env;
}

const apiOk = frame => async () => ({
  ok: true,
  json: async () => ({ radar: { past: [{ time: 1, path: "/v2/radar/old" }, frame] } }),
});
const latestFrame = { time: start + 21 * 3600 + 10 * 60, path: "/v2/radar/latest" };
const originalFetch = globalThis.fetch;
try {
  // 成功：レイヤーが重なり、ボタン・チップ・凡例が付く
  {
    const env = makeEnv();
    globalThis.fetch = apiOk(latestFrame);
    await env.toggleRainRadar();
    const layer = env.layer();
    assert.ok(layer, "レイヤーが付いていない");
    assert.equal(layer.url,
      "https://tilecache.rainviewer.com/v2/radar/latest/256/{z}/{x}/{y}/2/1_1.png");
    assert.equal(layer.options.opacity, 0.65, "レーダーは半透明で重ねる");
    assert.equal(layer.options.maxNativeZoom, 7,
      "RainViewer の無料タイルはズーム7まで。拡大時は引き伸ばしに倒す");
    assert.match(layer.options.attribution, /RainViewer/, "出典を地図のクレジットに足す");
    assert.equal(env.els["place-map-radar-btn"].attrs.get("aria-pressed"), "true");
    assert.equal(env.els["place-map-radar-time"].hidden, false);
    assert.equal(env.els["place-map-radar-time"].textContent, "21:10ごろの雨雲");
    assert.equal(env.els["place-map-radar-legend"].hidden, false);
    // もう一度押すと消える（操作部品自体は残る）
    await env.toggleRainRadar();
    assert.equal(env.layer(), null);
    assert.equal(layer.removed, true, "レイヤーを地図から外す");
    assert.equal(env.els["place-map-radar-btn"].attrs.get("aria-pressed"), "false");
    assert.equal(env.els["place-map-radar-time"].hidden, true);
    assert.equal(env.els["place-map-radar-legend"].hidden, true);
    assert.equal(env.els["place-map-radar-ui"].hidden, false,
      "消しても雨雲ボタン自体は行き方の地図に出たまま");
  }
  // 失敗：何も重ねず、状態欄で知らせる。地図（モーダル）は無事
  {
    const env = makeEnv();
    globalThis.fetch = async () => { throw new Error("network"); };
    await env.toggleRainRadar();
    assert.equal(env.layer(), null, "失敗時にレイヤーを足さない");
    assert.equal(env.layers.length, 0);
    assert.equal(env.els["place-map-status"].hidden, false);
    assert.equal(env.els["place-map-status"].textContent, "雨雲レーダーを読み込めませんでした。");
    assert.equal(env.els["place-map-radar-btn"].attrs.get("aria-pressed"), "false");
    assert.equal(env.els["place-map-modal"].hidden, false, "地図は開いたまま使える");
    // 失敗のあと成功したら、失敗の知らせは消える
    globalThis.fetch = apiOk(latestFrame);
    await env.toggleRainRadar();
    assert.ok(env.layer());
    assert.equal(env.els["place-map-status"].hidden, true);
    assert.equal(env.els["place-map-status"].textContent, "");
  }
  // 取得中に閉じた（世代が進んだ）ら重ねない
  {
    const env = makeEnv();
    const response = Promise.withResolvers();
    globalThis.fetch = () => response.promise;
    const pending = env.toggleRainRadar();
    env.bumpRequest(); // closePlaceMap / 次の地図で世代が進む
    response.resolve({ ok: true, json: async () => ({ radar: { past: [latestFrame] } }) });
    await pending;
    assert.equal(env.layer(), null, "閉じた後の応答では重ねない");
    assert.equal(env.layers.length, 0);
  }
  // 片付け：重ねた状態で hideRainRadarUi すると全部戻る
  {
    const env = makeEnv();
    globalThis.fetch = apiOk(latestFrame);
    await env.toggleRainRadar();
    const layer = env.layer();
    env.hideRainRadarUi();
    assert.equal(env.layer(), null);
    assert.equal(layer.removed, true);
    assert.equal(env.els["place-map-radar-ui"].hidden, true);
    assert.equal(env.els["place-map-radar-btn"].attrs.get("aria-pressed"), "false");
  }
} finally {
  globalThis.fetch = originalFetch;
}

// --- 配線：ボタンは行き方の地図のモーダル内にあり、初期状態は隠れて
// いる。開く側（行き方）で出し、開く・閉じる共通処理で片付ける ---
assert.match(pageHtml, /id="place-map-radar-ui" hidden/, "レーダー UI の土台が無い／初期で隠れていない");
assert.match(pageHtml, /id="place-map-radar-btn" aria-pressed="false">☂ 雨雲<\/button>/,
  "雨雲ボタンがピル型ボタンになっていない");
assert.match(pageHtml, /id="place-map-radar-time" hidden/, "時刻チップが無い");
assert.match(pageHtml, /id="place-map-radar-legend" hidden/, "凡例が無い");
assert.ok(routeSource.includes('$("place-map-radar-btn")?.addEventListener("click", () => { void toggleRainRadar(); });'),
  "雨雲ボタンの配線が無い");
assert.ok(routeSource.includes('$("place-map-radar-ui").hidden = false;'),
  "行き方の地図でレーダー UI を出していない");
const openModal = sliceFunction("openPlaceMapModal", placesSource);
assert.ok(openModal.includes("hideRainRadarUi();"), "地図を開く時にレーダーを片付けていない");
const closeMap = sliceFunction("closePlaceMap", placesSource);
assert.ok(closeMap.includes("hideRainRadarUi();"), "地図を閉じる時にレーダーを片付けていない");
const styleSource = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
assert.ok(styleSource.includes("#place-map-radar-btn"), "雨雲ボタンの見た目が無い");
assert.ok(styleSource.includes(".radar-legend-bar"), "凡例の帯の見た目が無い");
const simpleSource = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
assert.ok(!simpleSource.includes("RainRadar") && !simpleSource.includes("rainviewer"),
  "かんたんモードに雨雲レーダーは持ち込まない");

console.log("test-rainradar: ok");
