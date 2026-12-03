// public/index.html の運行情報の鮮度（予測の有効期限）の単体テスト。
// ブラウザ向けのインライン script から対象関数だけを切り出し、
// 取得に失敗し続けて最後の成功から一定時間を過ぎたら古い遅れ予測を
// 捨てて時刻表の時刻で表示することと、状態表示の文面がそれと矛盾
// しないことを検証する（Codex 再レビュー指摘 #7 への対応）。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

function sliceLine(marker) {
  const start = html.indexOf(marker);
  assert.ok(start >= 0, `${marker} が無い`);
  return html.slice(start, html.indexOf("\n", start) + 1);
}

const factory = new Function(
  "data", "tripMap", "realtime", "timeText",
  `${sliceLine("let rtLastSuccessAt")}${sliceLine("const RT_PREDICTION_TTL")}` +
  `const stopsById = new Map(data.stops.map(stop => [stop.id, stop]));\n${sliceFunction("isTramStop")}\n${sliceFunction("predictionsLive")}\n${sliceFunction("currentTrip")}\n` +
  `${sliceFunction("eventPosition")}\n${sliceFunction("estimate")}\n` +
  `${sliceFunction("ageText")}\nlet rtState = "live";\n${sliceFunction("rtStatusText")}\n` +
  "return { currentTrip, estimate, predictionsLive, rtStatusText, " +
  "setLastSuccess: value => { rtLastSuccessAt = value; }, " +
  "setState: value => { rtState = value; } };",
);

const start = 1767193200; // 2026-01-01 00:00 JST の epoch 秒
const stops = [
  { id: "op:100_1", name: "始発", lat: 32.8, lon: 130.7 },
  { id: "op:200_1", name: "終点", lat: 32.81, lon: 130.7 },
];
stops.push({ id: "shiden:1_1", agency: "shiden" });
const data = { stops, trips: [[[0, 600], [1, 630]]] };
const tripMap = { 0: [["rt-trip-1", [1, 2]]] };
const nowSec = Math.floor(Date.now() / 1000);
// 1時間前のスナップショット：10分遅れの予測が残っている。
const realtime = {
  trips: { "rt-trip-1": { delay: 600 } },
  generatedAt: nowSec - 3600, feedAt: nowSec - 3600, alerts: [],
};
const env = factory(data, tripMap, realtime, seconds => `T${seconds}`);
const bus = { index: 0, day: { start, key: "20260101" } };
const scheduled = start + 600 * 60;

// 最後の成功が直近なら、予測（10分遅れ）が使われる。
env.setLastSuccess(nowSec);
assert.equal(env.predictionsLive(), true);
const tramTiming = env.estimate({ ...bus, stopId: "shiden:1_1" }, 0, true);
assert.deepEqual(tramTiming, { scheduled, predicted: scheduled, delay: null, live: false },
  "市電の発車は予測情報があっても定刻を使う");

{
  const est = env.estimate(bus, 0);
  assert.equal(est.live, true);
  assert.equal(est.predicted, scheduled + 600, "新しい予測は遅れを反映する");
}

// 最後の成功から期限を過ぎたら、古い予測は捨てて時刻表の時刻に戻る。
env.setLastSuccess(nowSec - 3600);
assert.equal(env.predictionsLive(), false);
assert.deepEqual(env.currentTrip(bus), {}, "古い予測は返さない");
{
  const est = env.estimate(bus, 0);
  assert.equal(est.live, false);
  assert.equal(est.predicted, scheduled, "時刻表の時刻で表示する");
}

// 一度も成功していなければ時刻表のまま。
env.setLastSuccess(0);
assert.equal(env.predictionsLive(), false);
assert.equal(env.estimate(bus, 0).predicted, scheduled);

// 状態文：予測が切れている間は「時点の情報を表示」と言わず、
// 時刻表で表示している旨を出す（文面と表示の矛盾を作らない）。
env.setState("offline");
env.setLastSuccess(nowSec - 3600);
assert.ok(env.rtStatusText().includes("時刻表で表示しています"),
  "接続不可かつ予測切れでは時刻表表示と言う");
env.setLastSuccess(nowSec);
assert.ok(env.rtStatusText().includes("時点の情報を表示しています"),
  "予測が生きている間は従来の文面");
env.setState("stale");
env.setLastSuccess(nowSec - 3600);
assert.ok(env.rtStatusText().includes("時刻表で表示しています"),
  "更新不可かつ予測切れでも時刻表表示と言う");

console.log("test-realtime OK");
