// 雨雲レーダー（RainViewer）の単体テスト。最新フレームの取得・タイル
// URL・時刻ラベルの組み立てと、共通部品（createRainRadar）の付け外し
// （成功時は半透明レイヤー＋チップ＋凡例、失敗時は何も重ねず状態欄で
// 知らせる、取得中に閉じたら重ねない）を、行き先まわりの地図と詳細の
// 地図の両方のホスト形で検証する。配線（各地図でボタンを出し、閉じる・
// 切り替える時に片付ける）はソースの形で固定する。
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
const mapSource = await readFile(new URL("../public/js/map.js", import.meta.url), "utf8");
const detailSource = await readFile(new URL("../public/js/detail.js", import.meta.url), "utf8");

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

// --- 付け外し：偽 DOM と偽 Leaflet で createRainRadar を動かす ---
// host は本番の2形（行き先まわり＝世代カウンタ＋モーダル、詳細＝
// routeRequest の差し替え＋地図の表示）を模す。
function makeEnv(kind) {
  const prefix = kind === "place" ? "place-map-radar" : "map-radar";
  const statusId = kind === "place" ? "place-map-status" : "detail-status";
  const els = {
    [`${prefix}-btn`]: {
      disabled: false,
      attrs: new Map([["aria-pressed", "false"]]),
      setAttribute(name, value) { this.attrs.set(name, value); },
    },
    [`${prefix}-time`]: { hidden: true, textContent: "" },
    [`${prefix}-legend`]: { hidden: true },
    [statusId]: { hidden: true, textContent: "" },
  };
  const layers = [];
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
  const factory = new Function(
    "$", "L",
    `${failDecl[0]}\n${sliceFunction("rainRadarTileUrl")}\n${sliceFunction("rainRadarTimeLabel")}\n` +
    `${sliceAsyncFunction("fetchLatestRainFrame")}\n${sliceFunction("rainRadarStatusHost")}\n` +
    `${sliceFunction("createRainRadar")}\n` +
    "return { createRainRadar, rainRadarStatusHost };",
  );
  const { createRainRadar, rainRadarStatusHost } = factory(id => els[id], L);
  const fakeMap = { name: `fakeMap-${kind}` };
  const state = { token: kind === "place" ? 0 : {}, closed: false, map: fakeMap };
  const radar = createRainRadar({
    getMap: () => state.map,
    stamp: () => state.token,
    isCurrent: token => token === state.token && !state.closed,
    buttonId: `${prefix}-btn`,
    timeId: `${prefix}-time`,
    legendId: `${prefix}-legend`,
    ...rainRadarStatusHost(statusId),
  });
  return {
    radar, els, layers, fakeMap, statusId, prefix,
    bump() { state.token = kind === "place" ? state.token + 1 : {}; },
    close() { state.closed = true; },
  };
}

const apiOk = frame => async () => ({
  ok: true,
  json: async () => ({ radar: { past: [{ time: 1, path: "/v2/radar/old" }, frame] } }),
});
const latestFrame = { time: start + 21 * 3600 + 10 * 60, path: "/v2/radar/latest" };
const originalFetch = globalThis.fetch;
try {
  for (const kind of ["place", "detail"]) {
    // 成功：レイヤーが重なり、ボタン・チップ・凡例が付く
    {
      const env = makeEnv(kind);
      globalThis.fetch = apiOk(latestFrame);
      await env.radar.toggle();
      const layer = env.layers[0];
      assert.ok(layer, `${kind}: レイヤーが付いていない`);
      assert.equal(layer.map, env.fakeMap, `${kind}: 自分の地図に重ねる`);
      assert.equal(layer.url,
        "https://tilecache.rainviewer.com/v2/radar/latest/256/{z}/{x}/{y}/2/1_1.png");
      assert.equal(layer.options.opacity, 0.65, `${kind}: レーダーは半透明で重ねる`);
      assert.equal(layer.options.maxNativeZoom, 7,
        `${kind}: RainViewer の無料タイルはズーム7まで。拡大時は引き伸ばしに倒す`);
      assert.match(layer.options.attribution, /RainViewer/, `${kind}: 出典を地図のクレジットに足す`);
      assert.equal(env.els[`${env.prefix}-btn`].attrs.get("aria-pressed"), "true");
      assert.equal(env.els[`${env.prefix}-time`].hidden, false);
      assert.equal(env.els[`${env.prefix}-time`].textContent, "21:10ごろの雨雲");
      assert.equal(env.els[`${env.prefix}-legend`].hidden, false);
      // もう一度押すと消える
      await env.radar.toggle();
      assert.equal(layer.removed, true, `${kind}: レイヤーを地図から外す`);
      assert.equal(env.els[`${env.prefix}-btn`].attrs.get("aria-pressed"), "false");
      assert.equal(env.els[`${env.prefix}-time`].hidden, true);
      assert.equal(env.els[`${env.prefix}-legend`].hidden, true);
    }
    // 失敗：何も重ねず、状態欄で知らせる。地図は無事
    {
      const env = makeEnv(kind);
      globalThis.fetch = async () => { throw new Error("network"); };
      await env.radar.toggle();
      assert.equal(env.layers.length, 0, `${kind}: 失敗時にレイヤーを足さない`);
      assert.equal(env.els[env.statusId].hidden, false);
      assert.equal(env.els[env.statusId].textContent, "雨雲レーダーを読み込めませんでした。");
      assert.equal(env.els[`${env.prefix}-btn`].attrs.get("aria-pressed"), "false");
      // 失敗のあと成功したら、失敗の知らせは消える
      globalThis.fetch = apiOk(latestFrame);
      await env.radar.toggle();
      assert.equal(env.layers.length, 1);
      assert.equal(env.els[env.statusId].hidden, true);
      assert.equal(env.els[env.statusId].textContent, "");
    }
    // 取得中に閉じた・切り替わった（世代が進んだ）ら重ねない
    {
      const env = makeEnv(kind);
      const response = Promise.withResolvers();
      globalThis.fetch = () => response.promise;
      const pending = env.radar.toggle();
      env.bump();
      env.close();
      response.resolve({ ok: true, json: async () => ({ radar: { past: [latestFrame] } }) });
      await pending;
      assert.equal(env.layers.length, 0, `${kind}: 閉じた後の応答では重ねない`);
    }
    // 片付け：重ねた状態で clear すると全部戻る
    {
      const env = makeEnv(kind);
      globalThis.fetch = apiOk(latestFrame);
      await env.radar.toggle();
      const layer = env.layers[0];
      env.radar.clear();
      assert.equal(layer.removed, true);
      assert.equal(env.els[`${env.prefix}-btn`].attrs.get("aria-pressed"), "false");
      assert.equal(env.els[`${env.prefix}-time`].hidden, true);
      assert.equal(env.els[`${env.prefix}-legend`].hidden, true);
    }
  }
} finally {
  globalThis.fetch = originalFetch;
}

// --- 配線：両方の地図に UI の土台があり、初期状態は隠れている ---
assert.match(pageHtml, /id="place-map-radar-ui" class="map-radar-ui" hidden/, "行き先まわりのレーダー UI の土台が無い／初期で隠れていない");
assert.match(pageHtml, /id="map-radar-ui" class="map-radar-ui" hidden/, "詳細のレーダー UI の土台が無い／初期で隠れていない");
assert.match(pageHtml, /id="place-map-radar-btn" class="map-radar-btn" aria-pressed="false">☂ 雨雲<\/button>/,
  "行き先まわりの雨雲ボタンがピル型ボタンになっていない");
assert.match(pageHtml, /id="map-radar-btn" class="map-radar-btn" aria-pressed="false">☂ 雨雲<\/button>/,
  "詳細の雨雲ボタンがピル型ボタンになっていない");
assert.match(pageHtml, /id="place-map-radar-time" class="map-radar-time" hidden/, "行き先まわりの時刻チップが無い");
assert.match(pageHtml, /id="map-radar-time" class="map-radar-time" hidden/, "詳細の時刻チップが無い");
assert.match(pageHtml, /id="place-map-radar-legend" class="map-radar-legend" hidden/, "行き先まわりの凡例が無い");
assert.match(pageHtml, /id="map-radar-legend" class="map-radar-legend" hidden/, "詳細の凡例が無い");
assert.ok(routeSource.includes('$("place-map-radar-btn")?.addEventListener("click", () => { void toggleRainRadar(); });'),
  "行き先まわりの雨雲ボタンの配線が無い");
assert.ok(routeSource.includes('$("map-radar-btn")?.addEventListener("click", () => { void toggleDetailRainRadar(); });'),
  "詳細の雨雲ボタンの配線が無い");
assert.ok(routeSource.includes("getMap: () => placeMap") && routeSource.includes("getMap: () => map"),
  "共通部品を両方の地図に渡していない");

// 行き先まわり：各地図を開く側で UI を出し、開く・閉じる共通処理で片付ける
assert.ok(sliceAsyncFunction("openItineraryMap", routeSource).includes('$("place-map-radar-ui").hidden = false;'),
  "行き方の地図でレーダー UI を出していない");
assert.ok(sliceAsyncFunction("openMapPick", placesSource).includes('$("place-map-radar-ui").hidden = false;'),
  "ピッカーでレーダー UI を出していない");
assert.ok(sliceAsyncFunction("openPlaceMap", placesSource).includes('$("place-map-radar-ui").hidden = false;'),
  "場所の地図でレーダー UI を出していない");
assert.ok(sliceAsyncFunction("openDutyMap", placesSource).includes('$("place-map-radar-ui").hidden = false;'),
  "当番医の地図でレーダー UI を出していない");
const openModal = sliceFunction("openPlaceMapModal", placesSource);
assert.ok(openModal.includes("hideRainRadarUi();"), "地図を開く時にレーダーを片付けていない");
const closeMap = sliceFunction("closePlaceMap", placesSource);
assert.ok(closeMap.includes("hideRainRadarUi();"), "地図を閉じる時にレーダーを片付けていない");

// 詳細：地図を開く側で UI を出し、閉じる時と便の切り替えで片付ける
assert.ok(mapSource.includes("clearDetailRainRadar();"), "詳細の地図を閉じる時にレーダーを片付けていない");
assert.ok(mapSource.includes('$("map-radar-ui").hidden = false;'), "詳細の地図でレーダー UI を出していない");
assert.ok(sliceAsyncFunction("showBus", detailSource).includes("clearDetailRainRadar();"),
  "便の切り替えでレーダーを片付けていない");

const styleSource = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
assert.ok(styleSource.includes(".map-radar-btn"), "雨雲ボタンの見た目が無い");
assert.ok(styleSource.includes(".radar-legend-bar"), "凡例の帯の見た目が無い");
const simpleSource = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
assert.ok(!simpleSource.includes("RainRadar") && !simpleSource.includes("rainviewer"),
  "かんたんモードに雨雲レーダーは持ち込まない");

console.log("test-rainradar: ok");
