// 終バス後の運行情報の取得停止（rtQuietHours）の単体テスト。
// 監視対象（選択中のバス停・いつものバス停・お気に入り）に今日まだ
// 出ていない便が1本も無く、次に出る便（翌日の始発）まで30分以上
// ある間だけ取得を止めること、始発30分前には再開すること、判定
// 材料がそろわない時は止めない側に倒すことを固定する。あわせて
// syncRtPolling が取得タイマーとローカル再描画タイマーを切り替え、
// カウントダウンが取得なしでも進む（rtLocalTick が描き直す）ことを
// 見る。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 検査対象は index.html と、<script src> の読み込み順に連結した JS 全文。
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

// 配線の確認: 取得周期の判定が静かな時間帯を見ていること。
assert.ok(html.includes("if (rtQuietHours()) return 0;"),
  "desiredRtPollMs が終バス後の停止を見ていない");
assert.ok(html.includes('if (!rtQuietHours())'),
  "現在地を更新ボタンが終バス後の非表示と連動していない");

const factory = new Function(
  "Date", "document", "$", "setInterval", "clearInterval",
  // 状態（テストから差し替える）
  "let data = {};\nconst tripMap = {};\n" +
  "let fullLoaded = true;\n" +
  "let fullLoadFailed = false;\n" +
  "let selection = null;\n" +
  "let activeBus = null;\n" +
  "let simpleMode = false;\n" +
  "let simpleView = \"home\";\n" +
  "let itineraryLiveTripIndex = null;\n" +
  "let itineraryLive = null;\n" +
  "const daySeconds = 86400;\n" +
  // 依存スタブ
  "let pendingFirst = null;\n" +
  "const ensureStopDeparturesFirst = () => pendingFirst;\n" +
  "const targetStopIds = target => target.__ids ?? [];\n" +
  "const busesAtStop = () => [];\n" +
  "let matchesByKey = new Map();\n" +
  "let matchingCalls = 0;\n" +
  "function matchingBuses(target) { matchingCalls++; return matchesByKey.get(target.stopId ?? target.stopName); }\n" +
  "let usual = [];\n" +
  "const usualNames = () => usual;\n" +
  "let favorites = [];\n" +
  "const lineFavorites = () => favorites;\n" +
  "const enRouteBuses = new Set();\n" +
  "function tripEnRouteBySchedule(bus) { return enRouteBuses.has(bus); }\n" +
  "let legBus = null;\n" +
  "const itineraryLegBus = () => legBus;\n" +
  "let fetchCount = 0;\n" +
  "function refreshRealtime() { fetchCount++; }\n" +
  "let renderCount = 0;\n" +
  "function renderRealtime() { renderCount++; }\n" +
  // 実物
  "let realtime = { trips: {} };\n" +
  `${sliceLine("const UNCONFIRMED_DEPARTURE_WINDOW_SEC")}` +
  `${sliceLine("const VEHICLE_EVIDENCE_TTL_SEC")}` +
  `${sliceLine("const vehiclePassedMemory")}` +
  `${sliceLine("let vehiclePassedMidnight")}` +
  `${sliceLine("let vehiclePassedDayKey")}` +
  `${sliceFunction("vehicleCallPosition")}\n` +
  `${sliceFunction("vehiclePassedStop")}\n` +
  `${sliceFunction("unconfirmedDeparture")}\n` +
  `${sliceFunction("departurePassedEvidence")}\n` +
  `${sliceFunction("nextDeparturePassed")}\n` +
  `${sliceLine("const RT_QUIET_RESUME_LEAD_SEC")}` +
  `${sliceLine("let rtQuietCache")}` +
  `${sliceFunction("rtQuietHours")}\n` +
  `${sliceFunction("computeRtQuietHours")}\n` +
  `${sliceLine("const RT_POLL_DETAIL_MS")}` +
  `${sliceLine("const RT_POLL_IDLE_MS")}` +
  `${sliceLine("let rtPollTimer")}` +
  `${sliceLine("let rtPollMs")}` +
  `${sliceLine("let rtRenderTimer")}` +
  `${sliceFunction("rtDetailOpen")}\n` +
  `${sliceFunction("desiredRtPollMs")}\n` +
  `${sliceFunction("syncRtPolling")}\n` +
  `${sliceFunction("rtLocalTick")}\n` +
  "return { rtQuietHours, desiredRtPollMs, syncRtPolling, rtLocalTick,\n" +
  "  pollMs: () => rtPollMs, timers: () => ({ poll: rtPollTimer !== null, render: rtRenderTimer !== null }),\n" +
  "  counts: () => ({ matchingCalls, fetchCount, renderCount }),\n" +
  "  setSelection: target => { selection = target; },\n" +
  "  setUsual: value => { usual = value; },\n" +
  "  setPendingFirst: value => { pendingFirst = value; },\n" +
  "  setActiveBus: (bus, enRoute) => { activeBus = bus; enRouteBuses.clear(); if (enRoute) enRouteBuses.add(bus); },\n" +
  "  registerMatches: (key, result) => { matchesByKey.set(key, result); } };",
);

const M = 1767193200; // 2026-01-01 00:00 JST の epoch 秒
const DAY = 86400;
const todayBus = { scheduled: M + 23 * 3600, predicted: M + 23 * 3600 }; // 今日 23:00
const tomorrowBus = { scheduled: M + DAY + 6 * 3600 + 16 * 60, predicted: M + DAY + 6 * 3600 + 16 * 60 }; // 翌日 06:16
const resumeAt = tomorrowBus.predicted - 30 * 60; // 翌日 05:46

let fakeNowMs = 0;
const DateStub = { now: () => fakeNowMs };
const doc = { hidden: false };
const detailsEl = { hidden: true };
const itineraryEl = { hidden: true };
const $ = id => (id === "details" ? detailsEl : id === "itinerary" ? itineraryEl : null);
const intervals = [];
const clears = [];
let nextTimerId = 1;
const setIntervalStub = (fn, ms) => {
  const id = nextTimerId++;
  intervals.push({ id, ms, fn });
  return id;
};
const clearIntervalStub = id => { clears.push(id); };

const env = factory(DateStub, doc, $, setIntervalStub, clearIntervalStub);

// 選択中のバス停を差し替える（stopId が毎回変わるので、判定の
// キャッシュキーが変わって前のケースの結果は引き継がれない）。
let selSeq = 0;
function selectWith(matches) {
  selSeq++;
  const stopId = `s${selSeq}`;
  const target = { stopId, __ids: [stopId] };
  env.registerMatches(stopId, { matches, midnight: M });
  env.setSelection(target);
  return target;
}

// --- 判定（rtQuietHours） -------------------------------------------
// 今日の便が残っている間は止めない。
selectWith([todayBus, tomorrowBus]);
assert.equal(env.rtQuietHours(M + 22 * 3600), false, "今日の便が残っていれば止めない");

// 終バス後（今日の便は出発済み、残りは翌日の始発だけ）で、始発まで
// 30分以上ある間は止める。この疑似環境では tripMap が空で再照会の
// 対象にできないため、猶予の判定は test-departures-delayed 側で
// 実物の tripMap を使って確かめる。
selectWith([todayBus, tomorrowBus]);
assert.equal(env.rtQuietHours(M + 23 * 3600 + 1800), true, "終バス後は止める");
selectWith([todayBus, tomorrowBus]);
assert.equal(env.rtQuietHours(M + 23 * 3600 + 3660), true, "猶予を過ぎても終バス後として止める");

// 始発30分前を切ったら再開する（境界ちょうどで再開）。
selectWith([todayBus, tomorrowBus]);
assert.equal(env.rtQuietHours(resumeAt - 1), true, "始発30分前の直前までは止める");
selectWith([todayBus, tomorrowBus]);
assert.equal(env.rtQuietHours(resumeAt), false, "始発30分前になったら再開する");
selectWith([todayBus, tomorrowBus]);
assert.equal(env.rtQuietHours(resumeAt + 600), false, "始発が近づいても再開のまま");

// 次の便が分からない（翌日の便も時刻表に無い）時は止めない。
selectWith([todayBus]);
assert.equal(env.rtQuietHours(M + 23 * 3600 + 1800), false, "次の便が不明なら止めない");

// 監視対象が1つも無い時は止めない。
env.setSelection(null);
assert.equal(env.rtQuietHours(M + 23 * 3600 + 1800), false, "監視対象が無ければ止めない");

// 時刻表の先行分が読み込めていない対象がある時は止めない。
selectWith([todayBus, tomorrowBus]);
env.setPendingFirst(Promise.resolve(true));
assert.equal(env.rtQuietHours(M + 23 * 3600 + 1800), false, "時刻表の読み込み中は止めない");
env.setPendingFirst(null);

// 詳細を開いている便がまだ走っている間は止めない（降車アラーム）。
selectWith([todayBus, tomorrowBus]);
env.setActiveBus({ index: 0 }, true);
assert.equal(env.rtQuietHours(M + 23 * 3600 + 1800), false, "走行中の便を追っている間は止めない");
env.setActiveBus(null, false);
selectWith([todayBus, tomorrowBus]);
assert.equal(env.rtQuietHours(M + 23 * 3600 + 3660), true, "便が走り終えたら止める");

// いつものバス停に今日の便が残っていれば、選択中が終わっていても
// 止めない（ホームのカードが監視対象）。いつものバス停側は、今日の
// 便（23:00発）が大きく遅れてまだ出ていない照合結果にする。
selectWith([todayBus, tomorrowBus]);
{
  env.registerMatches("いつもの停",
    { matches: [{ scheduled: M + 23 * 3600, predicted: M + 23 * 3600 + 7200, live: true }], midnight: M });
  env.setUsual(["いつもの停"]);
  assert.equal(env.rtQuietHours(M + 23 * 3600 + 3660), false,
    "いつものバス停に今日の便が残っていれば止めない");
  env.setUsual([]);
}

// キャッシュ: 同じ顔ぶれ・15秒以内は matchingBuses を再計算しない。
{
  selectWith([todayBus, tomorrowBus]);
  const before = env.counts().matchingCalls;
  const now = M + 23 * 3600 + 3660;
  assert.equal(env.rtQuietHours(now), true);
  assert.equal(env.counts().matchingCalls, before + 1, "初回は計算する");
  assert.equal(env.rtQuietHours(now + 10), true, "15秒以内はキャッシュで答える");
  assert.equal(env.counts().matchingCalls, before + 1, "15秒以内は再計算しない");
  assert.equal(env.rtQuietHours(now + 20), true, "15秒を過ぎたら計算し直す");
  assert.equal(env.counts().matchingCalls, before + 2, "15秒を過ぎたら再計算する");
}

// --- 取得タイマーの切り替え（syncRtPolling） -------------------------
// 通常時（今日の便あり）: 取得タイマーが60秒で張られる。
selectWith([todayBus, tomorrowBus]);
fakeNowMs = (M + 22 * 3600) * 1000;
env.syncRtPolling();
assert.deepEqual(env.timers(), { poll: true, render: false }, "通常時は取得タイマーだけ");
assert.equal(env.pollMs(), 60000, "通常時は60秒周期");

// 終バス後: 取得タイマーが止まり、ローカル再描画タイマーに替わる。
fakeNowMs = (M + 23 * 3600 + 1800) * 1000;
{
  const intervalsBefore = intervals.length;
  env.syncRtPolling();
  assert.deepEqual(env.timers(), { poll: false, render: true }, "終バス後は再描画タイマーだけ");
  assert.equal(env.pollMs(), 0, "取得周期は0");
  assert.equal(intervals.length, intervalsBefore + 1, "再描画タイマーが1つ登録される");
  assert.equal(intervals.at(-1).ms, 60000, "再描画は60秒周期");
  env.syncRtPolling();
  assert.equal(intervals.length, intervalsBefore + 1, "停止中は張り替えない");
}
// カウントダウンは取得なしでもローカル再描画で進む。裏画面では描かない。
{
  const before = env.counts().renderCount;
  env.rtLocalTick();
  assert.equal(env.counts().renderCount, before + 1, "再描画タイマーが描き直す");
  doc.hidden = true;
  env.rtLocalTick();
  assert.equal(env.counts().renderCount, before + 1, "裏画面では描き直さない");
  doc.hidden = false;
}

// 始発30分前: 再描画タイマーが止まり、取得タイマーが戻る（開きっぱ
// なしでも朝には通常の状態に戻る）。キャッシュの15秒を過ぎた時点
// で判定し直すため、境界の20秒後で見る。
fakeNowMs = (resumeAt + 20) * 1000;
env.syncRtPolling();
assert.deepEqual(env.timers(), { poll: true, render: false }, "再開後は取得タイマーだけに戻る");
assert.equal(env.pollMs(), 60000, "再開後は60秒周期に戻る");

console.log("test-rtquiet: ok");
