// public/index.html の運行情報の鮮度（予測の有効期限）の単体テスト。
// ブラウザ向けのインライン script から対象関数だけを切り出し、
// 運行情報自体の時点（feedAt、無ければ generatedAt）から一定時間を
// 過ぎたら古い遅れ予測を捨てて時刻表の時刻で表示することと、
// 状態表示の文面がそれと矛盾しないことを検証する。
// 鮮度は受信時刻では測らない：配信元が止まってサーバーが同じ古い
// 情報を返し続けても、受信のたびに期限が延びないことの確認を含む
// （Codex レビュー第3弾・高2への対応）。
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

function sliceLine(marker) {
  const start = html.indexOf(marker);
  assert.ok(start >= 0, `${marker} が無い`);
  return html.slice(start, html.indexOf("\n", start) + 1);
}

const factory = new Function(
  "data", "tripMap", "realtime", "timeText",
  `${sliceLine("const RT_PREDICTION_TTL")}` +
  `${sliceFunction("predictionsLive")}\n${sliceFunction("currentTrip")}\n` +
  `${sliceFunction("eventPosition")}\n${sliceFunction("estimate")}\n` +
  `${sliceFunction("ageText")}\nlet rtState = "live";\n${sliceFunction("rtStatusText")}\n` +
  // currentRtKeys の依存はスタブにする（収集側では何も集まらない
  // 状況を作り、詳細を開いている便だけが対象に残るかを見る）。
  "let selection = null;\nlet activeBus = null;\nlet expressOnly = false;\n" +
  // 行き方案内の「今ここ」定期更新（監査第6弾・A3）の依存スタブ。
  "let itineraryLiveTripIndex = null;\nlet itineraryHidden = true;\n" +
  "const $ = () => ({ hidden: itineraryHidden });\n" +
  "const ensureStopDepartures = () => false;\n" +
  "const targetStopIds = () => [];\n" +
  "const matchingBuses = () => ({ matches: [] });\n" +
  "const usualNames = () => [];\n" +
  "const lineFavorites = () => [];\n" +
  "const myRouteRealtimeBuses = () => [];\n" +
  "const routeBadge = () => null;\n" +
  `${sliceLine("const UNCONFIRMED_DEPARTURE_WINDOW_SEC")}` +
  `${sliceFunction("unconfirmedDeparture")}\n` +
  `${sliceLine("const RT_PASSED_SETTLE_SEC")}` +
  `${sliceFunction("recentRtDeparture")}\n` +
  `${sliceFunction("currentRtKeys")}\n` +
  "return { currentTrip, estimate, eventPosition, predictionsLive, rtStatusText, currentRtKeys, " +
  "setActiveBus: value => { activeBus = value; }, " +
  "setItinerary: (index, hidden) => { itineraryLiveTripIndex = index; itineraryHidden = hidden; }, " +
  "setState: value => { rtState = value; } };",
);

const start = 1767193200; // 2026-01-01 00:00 JST の epoch 秒
const stops = [
  { id: "op:100_1", name: "始発", lat: 32.8, lon: 130.7 },
  { id: "op:200_1", name: "終点", lat: 32.81, lon: 130.7 },
];
const data = { stops, trips: [[[0, 600], [1, 630]]] };
const tripMap = { 0: [["rt-trip-1", [1, 2]]] };
const nowSec = Math.floor(Date.now() / 1000);
// 10分遅れの予測を持つスナップショット。鮮度は feedAt で決まる。
const realtime = {
  trips: { "rt-trip-1": { delay: 600, delayAt: nowSec } },
  generatedAt: nowSec, feedAt: nowSec, alerts: [],
};
const env = factory(data, tripMap, realtime, seconds => `T${seconds}`);
const bus = { index: 0, day: { start, key: "20260101" } };
const scheduled = start + 600 * 60;

// フィードが新しい間は、予測（10分遅れ）が使われる。
assert.equal(env.predictionsLive(), true);
{
  const est = env.estimate(bus, 0);
  assert.equal(est.live, true);
  assert.equal(est.predicted, scheduled + 600, "新しい予測は遅れを反映する");
}

// フィード自体が古くなったら、古い予測は捨てて時刻表の時刻に戻る。
// サーバーが同じ古い情報を返し続けても（受信自体は成功しても）、
// feedAt が進まない限り予測は生き返らない（高2の回帰確認）。
// 予測自体の時刻（delayAt）もフィードと一緒に古くなる。
realtime.feedAt = nowSec - 3600;
realtime.generatedAt = nowSec - 3600;
realtime.trips["rt-trip-1"].delayAt = nowSec - 3600;
assert.equal(env.predictionsLive(), false,
  "古いフィードを受け取り直しても予測は生き返らない");
assert.deepEqual(env.currentTrip(bus), {}, "古い予測は返さない");
{
  const est = env.estimate(bus, 0);
  assert.equal(est.live, false);
  assert.equal(est.predicted, scheduled, "時刻表の時刻で表示する");
}

// feedAt が無い応答では generatedAt で測る。
realtime.feedAt = null;
realtime.generatedAt = nowSec;
assert.equal(env.predictionsLive(), true, "feedAt が無ければ generatedAt で測る");
realtime.generatedAt = nowSec - 3600;
assert.equal(env.predictionsLive(), false, "generatedAt が古ければ予測は切れる");

// 一度も運行情報が来ていなければ時刻表のまま。
realtime.feedAt = undefined;
realtime.generatedAt = undefined;
realtime.trips["rt-trip-1"].delayAt = undefined;
assert.equal(env.predictionsLive(), false);
assert.equal(env.estimate(bus, 0).predicted, scheduled);

// 状態文：予測が切れている間は「時点の情報を表示」と言わず、
// 時刻表で表示している旨を出す（文面と表示の矛盾を作らない）。
env.setState("offline");
realtime.feedAt = nowSec - 3600;
realtime.generatedAt = nowSec - 3600;
assert.ok(env.rtStatusText().includes("時刻表で表示しています"),
  "接続不可かつ予測切れでは時刻表表示と言う");
realtime.feedAt = nowSec;
assert.ok(env.rtStatusText().includes("時点の情報を表示しています"),
  "予測が生きている間は従来の文面");
env.setState("stale");
realtime.feedAt = nowSec - 3600;
assert.ok(env.rtStatusText().includes("時刻表で表示しています"),
  "更新不可かつ予測切れでも時刻表表示と言う");
realtime.feedAt = nowSec;
realtime.generatedAt = nowSec;

// --- 取得対象：詳細を開いている便は発車後も対象に残る ---
// 通常の収集では何も集まらない状況（matchingBuses スタブは空）でも、
// 詳細を開いている便の運行情報キーは必ず含まれる。乗車バス停を
// 発車した便は「これから出る便」から外れるため、これが無いと
// 詳細の「今ここ」と降車アラームの判定が止まってしまう。
assert.deepEqual(env.currentRtKeys(), [], "詳細を開いていなければ何も集まらない");
env.setActiveBus(bus);
assert.deepEqual(env.currentRtKeys(), ["rt-trip-1"],
  "詳細を開いている便は取得対象に残る");
env.setActiveBus(null);
assert.deepEqual(env.currentRtKeys(), [], "詳細を閉じれば対象から外れる");

// --- 取得対象：行き方案内を開いている間は案内の便も対象に残る（A3） ---
env.setItinerary(0, false);
assert.deepEqual(env.currentRtKeys(), ["rt-trip-1"],
  "案内を開いている間は案内の最初のバスが取得対象に残る");
env.setItinerary(0, true);
assert.deepEqual(env.currentRtKeys(), [], "案内を閉じれば対象から外れる");
env.setItinerary(null, false);

// --- 現在位置：予測のない停留所を定刻だけで「通過した」としない ---
// 手前の停留所に「5分後に発車」の実予測があり、降車先には予測が
// なく便全体の遅れも無いケース。降車先の定刻は過ぎているが、バスは
// まだ手前にも着いていないので、現在位置は不明（-1）になるべき
// （旧実装は定刻で数えて降車先を現在位置にし、到着通知が誤って
// 出ていた。高3の回帰確認）。
const stops3 = [
  { id: "op:100_1", name: "始発", lat: 32.8, lon: 130.7 },
  { id: "op:200_1", name: "手前", lat: 32.81, lon: 130.7 },
  { id: "op:300_1", name: "降車先", lat: 32.82, lon: 130.7 },
];
const data3 = { stops: stops3, trips: [[[0, 0], [1, 20], [2, 40]]] };
const tripMap3 = { 0: [["rt-trip-9", [1, 2, 3]]] };
// 定刻は 始発=50分前、手前=30分前、降車先=10分前。
const bus3 = { index: 0, day: { start: nowSec - 50 * 60, key: "20261204" } };
const realtime3 = {
  trips: { "rt-trip-9": { sequence: { 2: { dep: nowSec + 300 } }, delayAt: nowSec } },
  generatedAt: nowSec, feedAt: nowSec, alerts: [],
};
const env3 = factory(data3, tripMap3, realtime3, seconds => `T${seconds}`);
assert.equal(env3.eventPosition(bus3, env3.currentTrip(bus3)), -1,
  "手前に未来の予測がある間は、予測のない降車先を現在位置にしない");

// 実予測がそろっていれば、通過した最後の停留所が現在位置になる。
realtime3.trips["rt-trip-9"] = {
  sequence: { 1: { dep: nowSec - 600 }, 2: { dep: nowSec - 300 }, 3: { dep: nowSec + 600 } },
  delayAt: nowSec,
};
assert.equal(env3.eventPosition(bus3, env3.currentTrip(bus3)), 1,
  "実予測がそろえば通過した最後の停留所を返す");

// 停留所ごとの予測が無くても、便全体の遅れがあればそれで数える。
const realtime4 = {
  trips: { "rt-trip-9": { delay: 120, delayAt: nowSec } },
  generatedAt: nowSec, feedAt: nowSec, alerts: [],
};
const env4 = factory(data3, tripMap3, realtime4, seconds => `T${seconds}`);
const bus4 = { index: 0, day: { start: nowSec - 1500, key: "20261204" } };
assert.equal(env4.eventPosition(bus4, env4.currentTrip(bus4)), 1,
  "便全体の遅れだけでも現在位置を数えられる");

// --- 鮮度は便ごとに、その予測自体の更新時刻（trip.delayAt）で判断する ---
// 全体の feedAt が新しくても（他社の新着情報で進んでも）、その便の
// 予測が10分前のままなら使わない。逆に全体が古くても、その便の
// 予測が新しければ使う（レビュー第4弾・高2の回帰確認）。
const realtime5 = {
  trips: { "rt-trip-1": { delay: 600, delayAt: nowSec - 600 } },
  generatedAt: nowSec, feedAt: nowSec, alerts: [],
};
const env5 = factory(data, tripMap, realtime5, seconds => `T${seconds}`);
assert.equal(env5.predictionsLive(), true, "引数なしの全体判定は従来どおり全体の時点で測る");
assert.deepEqual(env5.currentTrip(bus), {},
  "その便の予測が古ければ、全体が新しくても使わない");
{
  const est = env5.estimate(bus, 0);
  assert.equal(est.live, false);
  assert.equal(est.predicted, scheduled, "古い予測の便は時刻表で表示する");
}
realtime5.trips["rt-trip-1"].delayAt = nowSec;
assert.ok(env5.currentTrip(bus).trip, "その便の予測が新しければ使う");
realtime5.feedAt = nowSec - 3600;
realtime5.generatedAt = nowSec - 3600;
assert.equal(env5.predictionsLive(), false, "全体は古い");
assert.ok(env5.currentTrip(bus).trip, "全体が古くても、その便の予測が新しければ使う");

// --- 時刻不明の遅れは、車両位置の新しさでは新鮮に見せない（第5弾・高1） ---
// 遅れ予測に更新時刻（delayAt）が無く、feedAt だけが新しい（車両位置
// フィードの時刻で埋まった）便は、予測を使わず時刻表で表示する。
const realtime6 = {
  trips: { "rt-trip-1": { delay: 600, feedAt: nowSec } },
  generatedAt: nowSec, feedAt: nowSec, alerts: [],
};
const env6 = factory(data, tripMap, realtime6, seconds => `T${seconds}`);
assert.deepEqual(env6.currentTrip(bus), {},
  "delayAt の無い遅れは feedAt が新しくても使わない");
{
  const est = env6.estimate(bus, 0);
  assert.equal(est.live, false);
  assert.equal(est.predicted, scheduled, "時刻不明の遅れは時刻表で表示する");
}
// 予測を持たない便（車両位置だけ）は従来どおり feedAt で判断する。
realtime6.trips["rt-trip-1"] = { vehicle: { lat: 32.8, lon: 130.7 }, feedAt: nowSec };
assert.ok(env6.currentTrip(bus).trip, "車両位置だけの便は feedAt で判断する");

// 301件目以降の便にも、遅れ傾向と集計途中の日数を表示できること。
const refresh = new Function("fetch", `
  const fullLoaded = true, fullLoadFailed = false, document = { hidden: false };
  const currentRtKeys = ids => ids, timeoutSignal = () => null;
  const renderRealtime = () => {}, smoothRealtime = () => {};
  let rtFetchMark = {}, rtGeneration = 0, rtRetryTimer = null, rtRetryArmed = false;
  let rtEtag = null, rtState, realtime;
  async ${sliceFunction("refreshRealtime")}
  return async ids => { await refreshRealtime(ids); return realtime; };
`);
for (const emptyFirst of [false, true]) {
  const sizes = [];
  const run = refresh(async url => {
    const ids = url.split("=")[1].split(",");
    sizes.push(ids.length);
    const body = { trips: { [ids[0]]: {} } };
    if (!emptyFirst || sizes.length > 1) {
      body.trends = { [ids[0]]: { days: 7 } };
      body.trendProgress = { [ids[1]]: { days: 2 } };
    }
    return { ok: true, headers: new Headers(), json: async () => body };
  });
  const merged = await run(Array.from({ length: 302 }, (_, i) => "t" + i));
  assert.deepEqual(sizes, [300, 2]);
  assert.deepEqual(Object.keys(merged.trips), ["t0", "t300"]);
  assert.deepEqual(Object.keys(merged.trends), emptyFirst ? ["t300"] : ["t0", "t300"]);
  assert.deepEqual(Object.keys(merged.trendProgress), emptyFirst ? ["t301"] : ["t1", "t301"]);
}
console.log("test-realtime OK");
