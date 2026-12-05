// src/worker.js の遅れ傾向（蓄積・集計・表示条件）の単体テスト。
// ライブフィードには依存せず、合成スナップショットとフェイク storage で
// RtStore の蓄積経路までを通しで検証する。
// 蓄積はメモリ上だけで行い、ストレージへの保存は RtStore.persist()
// （最大5分に1回）に相乗りする。recordTrends 単体では書かないこと、
// persist で初めて書かれること、5分以内の persist では書かれない
// ことまでを確認する。
import assert from "node:assert/strict";
import {
  RtStore, TREND_MAX_KEYS, recordDelay, summarizeTrend, trendDateKey,
  trendDateKeyBefore, trendForDisplay, tripDelaySample,
} from "../src/worker.js";

// --- tripDelaySample ---
assert.equal(tripDelaySample({ delay: 240, stops: { a: { delay: 999 } } }), 240, "便全体の delay を優先する");
assert.equal(
  tripDelaySample({ delay: null, stops: { a: { delay: 60 }, b: { delay: 300 }, c: { delay: 120 } } }),
  120, "停留所 delay の中央値を取る");
assert.equal(tripDelaySample({ delay: null, stops: {} }), null, "材料が無ければ null");
assert.equal(tripDelaySample({ delay: null, stops: { a: { delay: null } } }), null, "delay が全て null なら null");
assert.equal(tripDelaySample({ delay: -120, stops: {} }), -120, "早着（負の遅れ）もサンプルにする");

// --- trendDateKey（JST の日付） ---
const jstMidnight = Date.UTC(2026, 11, 2, 15, 0, 0) / 1000; // 2026-12-03 00:00 JST
assert.equal(trendDateKey(jstMidnight), "20261203");
assert.equal(trendDateKey(jstMidnight + 86399), "20261203", "JST 23:59:59 は同日");
assert.equal(trendDateKey(jstMidnight + 86400), "20261204", "JST 00:00 で日が変わる");

// --- recordDelay: 蓄積と保持日数の打ち切り ---
let record = null;
record = recordDelay(record, "20261201", 300);
record = recordDelay(record, "20261201", 600);
assert.deepEqual(record.days["20261201"], { sum: 900, n: 2 }, "同日は合計と件数に積む");
for (let day = 2; day <= 15; day++) {
  record = recordDelay(record, `202612${String(day).padStart(2, "0")}`, 100);
}
assert.equal(Object.keys(record.days).length, 14, "保持は直近14日分まで");
assert.equal(record.days["20261201"], undefined, "古い日から落とす");
assert.ok(record.days["20261215"], "新しい日は残る");

// --- summarizeTrend / trendForDisplay の境界 ---
const build = entries => {
  let r = null;
  for (const [date, samples] of entries) for (const s of samples) r = recordDelay(r, date, s);
  return r;
};
assert.equal(summarizeTrend(null), null);
assert.equal(summarizeTrend({ days: {} }), null);
const fourDays = build([["20261201", [600]], ["20261202", [600]], ["20261203", [600]], ["20261204", [600]]]);
assert.deepEqual(summarizeTrend(fourDays), { days: 4, avg: 600 });
assert.equal(trendForDisplay(fourDays), null, "観測4日では出さない");
const fiveDaysSmall = build([1, 2, 3, 4, 5].map(d => [`2026120${d}`, [120]]));
assert.equal(trendForDisplay(fiveDaysSmall), null, "平均2分では出さない");
const fiveDaysLate = build([1, 2, 3, 4, 5].map(d => [`2026120${d}`, [200]]));
assert.deepEqual(trendForDisplay(fiveDaysLate), { days: 5, avg: 200 }, "5日・平均3分以上で出す");

// --- RtStore の蓄積経路（フェイク storage） ---
class FakeStorage {
  constructor() { this.map = new Map(); }
  async get(key) { return this.map.get(key); }
  async put(entries) { for (const [k, v] of Object.entries(entries)) this.map.set(k, v); }
  async delete(keys) { for (const k of Array.isArray(keys) ? keys : [keys]) this.map.delete(k); }
  async list({ prefix } = {}) {
    const out = new Map();
    for (const [k, v] of this.map) if (!prefix || k.startsWith(prefix)) out.set(k, v);
    return out;
  }
}

const storage = new FakeStorage();
const store = new RtStore({ storage }, {});
const snapshot = (date, trips) => ({ generatedAt: jstMidnight, trips, alerts: [] });
for (const date of ["20261201", "20261202", "20261203", "20261204", "20261205"]) {
  await store.recordTrends(snapshot(date, {
    "kumabus:T1": { delay: 600, stops: {}, date },
    "kumabus:T2": { delay: 60, stops: {}, date },
    "kumabus:T3": { delay: null, stops: {}, date },
  }));
}
assert.deepEqual(
  summarizeTrend(await store.trendRecord("kumabus:T1")), { days: 5, avg: 600 },
  "5日分の観測が日別に貯まる");
assert.equal(await store.trendRecord("kumabus:T3"), null, "サンプルの無い便は記録しない");

// 蓄積はメモリ上だけ：recordTrends を何度呼んでもストレージには書かない。
assert.equal(storage.map.size, 0, "recordTrends 単体ではストレージに書かない");

// persist() に相乗りして初めて保存される。
await store.persist({ trips: {}, alerts: [], generatedAt: jstMidnight });
assert.equal(storage.map.get("trendmeta")?.count, 2, "新規キーは2件（T1・T2）だけ数える");
assert.deepEqual(
  summarizeTrend(storage.map.get("d:kumabus:T1")), { days: 5, avg: 600 },
  "persist で傾向の記録がストレージに残る");

const body = await store.withTrends(
  { trips: {}, alerts: [], generatedAt: jstMidnight },
  new URL("https://example.invalid/api/rt?trips=" + encodeURIComponent("kumabus:T1,kumabus:T2")));
assert.deepEqual(body.trends, { "kumabus:T1": { days: 5, avg: 600 } },
  "応答には条件を満たした便だけ trends が付く");
const noParam = await store.withTrends(
  { trips: {}, alerts: [], generatedAt: jstMidnight },
  new URL("https://example.invalid/api/rt?alerts=1"));
assert.equal(noParam.trends, undefined, "?trips= が無ければ trends は付けない");

// 蓄積途中（1〜4日）の便は trends には出ず、日数だけ trendProgress に付く。
for (const date of ["20261201", "20261202"]) {
  await store.recordTrends(snapshot(date, {
    "kumabus:T4": { delay: 600, stops: {}, date },
  }));
}
const progressBody = await store.withTrends(
  { trips: {}, alerts: [], generatedAt: jstMidnight },
  new URL("https://example.invalid/api/rt?trips=" + encodeURIComponent("kumabus:T4,kumabus:T2,kumabus:T3")));
assert.equal(progressBody.trends, undefined, "蓄積途中・条件未達の便は trends に出ない");
assert.deepEqual(progressBody.trendProgress, { "kumabus:T4": { days: 2 } },
  "観測2日の便は trendProgress に日数だけ付く（5日・平均不足の T2 と記録の無い T3 には付かない）");

// 保存の間引き：persist の窓（5分）と傾向の保存間隔（約1時間）の
// 両方を過ぎた persist でまとめて書かれる。
await store.recordTrends(snapshot("20261206", {
  "kumabus:T1": { delay: 600, stops: {}, date: "20261206" },
}));
await store.persist({ trips: {}, alerts: [], generatedAt: jstMidnight });
assert.deepEqual(
  summarizeTrend(storage.map.get("d:kumabus:T1")), { days: 5, avg: 600 },
  "5分以内の persist では傾向を書かない");
store.lastPersistAt = 0;
await store.persist({ trips: {}, alerts: [], generatedAt: jstMidnight });
assert.deepEqual(
  summarizeTrend(storage.map.get("d:kumabus:T1")), { days: 5, avg: 600 },
  "persist の窓を過ぎても傾向の保存間隔内なら傾向は書かない");
store.lastPersistAt = 0;
store.lastTrendPersistAt = 0;
await store.persist({ trips: {}, alerts: [], generatedAt: jstMidnight });
assert.deepEqual(
  summarizeTrend(storage.map.get("d:kumabus:T1")), { days: 6, avg: 600 },
  "傾向の保存間隔を過ぎた persist で新しい蓄積が書かれる");

// --- キー総数の上限 ---
const cappedStorage = new FakeStorage();
cappedStorage.map.set("trendmeta", { count: TREND_MAX_KEYS });
const cappedStore = new RtStore({ storage: cappedStorage }, {});
await cappedStore.recordTrends(snapshot("20261201", {
  "kumabus:NEW": { delay: 600, stops: {}, date: "20261201" },
}));
assert.equal(await cappedStore.trendRecord("kumabus:NEW"), null, "上限到達後は新規キーを作らない");

// --- 保持・集計は暦日で切る（監査ラウンド6・A8） ---
// 「サンプルが取れた最大14日分」ではなく直近14暦日で切るため、
// 運行しなくなった便の古い観測は、集計の基準日が進むと期限切れに
// なる（記録側の掃除は新しいサンプルが来た時にしか走らない）。
assert.equal(trendDateKeyBefore("20270101", 1), "20261231", "年をまたいで前日を返す");
assert.equal(trendDateKeyBefore("20270301", 13), "20270216", "月をまたいで13日前を返す");
const january = build([1, 2, 3, 4, 5].map(d => [`2027010${d}`, [300]]));
assert.deepEqual(trendForDisplay(january, "20270105"), { days: 5, avg: 300 },
  "観測した週は従来どおり出す");
assert.equal(trendForDisplay(january, "20270120"), null,
  "直近14暦日の窓を過ぎたら、観測が残っていても出さない");
assert.equal(summarizeTrend(january, "20270120"), null, "集計でも窓の外は数えない");
// 窓の境界は基準日を含めて14暦日：1/5 の観測は 1/18 まで残り、
// 1/19 から落ちる。
const singleDay = build([["20270105", [300]]]);
assert.deepEqual(summarizeTrend(singleDay, "20270118"), { days: 1, avg: 300 },
  "14暦日目までは残る");
assert.equal(summarizeTrend(singleDay, "20270119"), null, "15暦日目で落ちる");
// 記録側も暦日で落とす：間隔が空いた次のサンプルで古い日が消える
// （件数ベースなら3日分しかないので残ってしまうケース）。
let sparse = build([["20270101", [300]], ["20270102", [300]]]);
sparse = recordDelay(sparse, "20270301", 300);
assert.deepEqual(Object.keys(sparse.days), ["20270301"],
  "間隔が空いたら古い日は記録からも落ちる");

console.log("test-trend: OK（サンプル抽出、日別蓄積・保持上限、表示条件、応答への混載、キー上限、メモリ蓄積と persist 相乗り、暦日での期限切れ）");
