import assert from "node:assert/strict";
import { observationsFromSnapshot } from "../src/delay-record.mjs";
import { aggregateDelayCells, aggregateUsualCells } from "../src/delay-map.mjs";
import worker from "../src/worker.js";

const now = Date.parse("2026-12-16T12:00:00+09:00") / 1000;
const stops = [
  { id: "bus:a", lat: 32.801, lon: 130.701 },
  { id: "bus:b", lat: 32.8049, lon: 130.7049 },
  { id: "other:a", lat: 32.805, lon: 130.705 },
];
const trips = {
  "bus:x:1": { stops: {
    a: { arr: now - 2700, delay: 0 },
    b: { arr: now, delay: 119 },
    missing: { arr: now, delay: 6000 },
  } },
  "bus:y": { stops: { a: { arr: now - 1, delay: 419 } } },
  "other:x": { stops: { a: { arr: now, delay: -60 } } },
  "other:y": { stops: { a: { arr: now, delay: -120 } } },
  "bus:empty": {},
};
const cell = { s: 32.8, w: 130.7, n: 32.805, e: 130.705, avgMin: 4, maxMin: 6, count: 3 };
assert.deepEqual(aggregateDelayCells(trips, stops, now), [cell]);
assert.deepEqual(aggregateDelayCells(trips, stops, now + 0.001), []);
assert.deepEqual(aggregateDelayCells({}, stops, now), []);
// 30分前・15分前・現在の重みは 1:2:4。件数と最大値はそのまま。
assert.deepEqual(aggregateDelayCells({
  "bus:old": { stops: { a: { arr: now - 1800, delay: 840 } } },
  "bus:mid": { stops: { a: { arr: now - 900, delay: 210 } } },
  "bus:new": { stops: { a: { arr: now, delay: 0 } } },
}, stops, now), [{ ...cell, avgMin: 3, maxMin: 14 }]);

// 別事業者の同名停留所は別のマス。負の遅れも最大値・平均ともに切り下げる。
assert.deepEqual(aggregateDelayCells({
  ...trips,
  "other:z": { stops: { a: { arr: now, delay: -1 } } },
}, stops, now), [
  cell,
  { s: 32.805, w: 130.705, n: 32.81, e: 130.71, avgMin: -2, maxMin: -1, count: 3 },
]);

for (const stop of [
  { arr: now - 2701, delay: 900 }, { arr: now + 1, delay: 900 },
  { arr: null, delay: 900 }, { delay: 900 }, { arr: now },
  ...[null, NaN, Infinity, -Infinity, "900"].map(delay => ({ arr: now, delay })),
]) {
  const extra = { delay: 900, stops: { a: stop } };
  assert.deepEqual(aggregateDelayCells({ ...trips, "bus:extra": extra }, stops, now), [cell]);
}

const url = "https://norukuma.com/api/delay-map";
function stopAssets(geo) {
  return { fetch(request) {
    if (request.url === "https://norukuma.com/stops-lite.json") {
      return Response.json({ stops: stops.map(({ id }) => ({ id })) });
    }
    assert.equal(request.url, "https://norukuma.com/stops-geo.json");
    return Response.json({ geo });
  } };
}
const env = {
  RT_STORE: {
    idFromName: name => name,
    get: id => ({ fetch(request) {
      assert.equal(id, "global");
      assert.equal(new URL(request.url).pathname, "/api/rt");
      return Response.json({ trips, generatedAt: now - 10 });
    } }),
  },
  ASSETS: stopAssets(stops.map(({ lat, lon }) => [lat, lon])),
};
const get = overrides => worker.fetch(new Request(url), { ...env, ...overrides });
const realNow = Date.now;
Date.now = () => now * 1000;
try {
  const point = [32.801, 130.701];
  for (const geo of [[point, point], [point, null, point], [point, [null, 130.7], point]]) {
    assert.equal((await get({ ASSETS: stopAssets(geo) })).status, 502);
  }
  const stale = await get({ RT_STORE: { ...env.RT_STORE, get: () => ({
    fetch: () => Response.json({ trips, generatedAt: now - 10 }, { headers: { "X-RT-Stale": "1" } }),
  }) } });
  assert.equal(stale.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await stale.json(), {
    generatedAt: (now - 10) * 1000, stale: true, feedStatus: "ok", cells: [cell],
  });
  const response = await get();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "public, max-age=60");
  assert.deepEqual(await response.json(), { generatedAt: now * 1000, feedStatus: "ok", cells: [cell] });
  const outage = { feedStatus: "outage", feedOutageSince: (now - 600) * 1000 };
  Date.now = () => (now + 61) * 1000;
  const flagged = await get({ DELAY_RECORD_STORE: {
    idFromName: name => name,
    get: () => ({ fetch: async request => {
      assert.equal(new URL(request.url).pathname, "/feed");
      return Response.json(outage);
    } }),
  } });
  assert.deepEqual(await flagged.json(), { ...outage, generatedAt: Date.now(), cells: [] });
} finally {
  Date.now = realNow;
}
const post = await worker.fetch(new Request(url, { method: "POST" }), env);
assert.equal(post.status, 405);
assert.equal(post.headers.get("Allow"), "GET");
let freshCount = 0;
for (const fetch of [
  () => new Response(null, { status: 503 }),
  () => { throw new Error("offline"); },
  () => new Response("{"),
  () => Response.json({}),
]) {
  for (const overrides of [{ ASSETS: { fetch } }, { RT_STORE: { ...env.RT_STORE, get: () => ({ fetch }) } }]) {
    // バス停の座標がキャッシュに残っている間は、ASSETS が失敗しても
    // 前回の座標で出し続ける（本番ではそれが正しい）。ASSETS の失敗で
    // 502 になるのは座標がまだ無い時だけなので、その場合はモジュール
    // を読み直して、キャッシュが空の状態で確かめる。
    const target = overrides.ASSETS
      ? (await import(`../src/worker.js?fresh=${++freshCount}`)).default
      : worker;
    const response = await target.fetch(new Request(url), { ...env, ...overrides });
    assert.equal(response.status, 502);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.ok((await response.json()).error);
  }
}

// 予測到着は9:01、定刻は8:59。便全体の遅れだけでは停留所の定刻は不明。
const estimated = Date.parse("2026-12-16T09:01:00+09:00") / 1000;
const observations = observationsFromSnapshot({ trips: { "bus:x": {
  vehicleAt: now, vehicle: { seq: 5 }, delay: 90, stops: {
    a: { seq: 1, arr: estimated, delay: 120 },
    b: { seq: 2, dep: estimated, delay: 60 },
    c: { seq: 3, arr: estimated },
    d: { seq: 4, delay: 100 },
  },
} } }, now);
assert.deepEqual(observations.map(row => row.band), [8, 9, null, null]);

const rows = [
  { stopId: "bus:a", days: 3, avgMaxSec: 601, peakMaxSec: 719 },
  { stopId: "bus:b", days: 7, avgMaxSec: 120, peakMaxSec: 300 },
  { stopId: "bus:a", days: 2, avgMaxSec: 900, peakMaxSec: 900 },
  { stopId: "unknown", days: 10, avgMaxSec: 900, peakMaxSec: 900 },
];
const usualCells = [{ ...cell, count: 10, avgMin: 4, maxMin: 11 }];
assert.deepEqual(aggregateUsualCells(rows, stops), usualCells);
assert.deepEqual(aggregateUsualCells([{ ...rows[1], days: 6 }, rows[0]], stops), []);
const usual = (query, fetch) => worker.fetch(new Request(url + "/usual" + query), {
  ...env, DELAY_RECORD_STORE: { idFromName: name => name, get: () => ({ fetch }) },
});
for (const query of ["", "?band=", "?band=other", "?band=constructor"]) {
  assert.equal((await usual(query)).status, 400);
}
for (const fetch of [() => new Response(null, { status: 503 }), () => Response.json({}), () => Response.json({ stops: [{}] })]) {
  const failed = await usual("?band=night", fetch);
  assert.equal(failed.status, 502);
  assert.ok((await failed.json()).error);
}
for (const band of ["morning", "daytime", "evening", "night"]) {
  const response = await usual("?band=" + band, request => {
    assert.equal(new URL(request.url).search, "?band=" + band + "&days=28");
    return Response.json({ stops: rows, daysRecorded: 12 });
  });
  assert.equal(response.headers.get("Cache-Control"), "public, max-age=300");
  const body = await response.json();
  assert.ok(Number.isFinite(body.generatedAt));
  assert.deepEqual(body, { mode: "usual", band, days: 28, daysRecorded: 12, generatedAt: body.generatedAt, cells: usualCells });
}

for (const daysRecorded of [0, 2]) {
  const body = await (await usual("?band=morning", () => Response.json({ stops: [], daysRecorded }))).json();
  assert.equal(body.daysRecorded, daysRecorded);
  assert.deepEqual(body.cells, []);
}

{
  const page = (await import("node:fs")).readFileSync(new URL("../public/delay-map.html", import.meta.url), "utf8");
  const recovery = { hidden: true }, legend = { hidden: false }, card = {};
  const status = {};
  const { refresh, refreshForecast } = new Function("status", "recovery", "legend", "card", `
    const generation = 1, usual = true, band = "morning", stamp = {}, map = { invalidateSize() {} };
    const main = {}, outlook = {}, fetch = async () => ({ ok: false, status: 503 });
    let loading = false, lastAttempt = 0, refreshFailed = false;
    ${page.match(/  async function refresh\(\) \{[\s\S]*?\n  \}/)[0]}
    ${page.match(/  async function refreshForecast\(current, slot\) \{[\s\S]*?\n  \}/)[0]}
    return { refresh, refreshForecast };
  `)(status, recovery, legend, card);
  await refresh();
  assert.equal(legend.hidden, true);
  assert.equal(recovery.hidden, false);
  assert.match(status.textContent, /取れませんでした/);
  recovery.hidden = true;
  await refreshForecast(0, "morning");
  assert.equal(recovery.hidden, true);
  await refreshForecast(1, "morning");
  assert.equal(recovery.hidden, false);
  assert.match(card.textContent, /取得できませんでした/);
  assert.match(page, /id="retry">再読み込み[\s\S]*id="show-live">今の遅れを見る/);
  const render = new Function("status", "feedOutage", `
    const refreshFailed = false, cells = [], forecast = false, radar = false, usual = false;
    const map = { getContainer: () => ({ classList: { add() {}, toggle() {} } }), invalidateSize() {} };
    ${page.match(/  function updateStatus\(\) \{[\s\S]*?\n  \}/)[0]}
    updateStatus();
  `);
  render(status, true);
  assert.equal(status.textContent, "遅れ情報が取得できていません");
  render(status, false);
  assert.equal(status.textContent, "現在の遅れ情報がありません");
}
console.log("delay map tests passed");
