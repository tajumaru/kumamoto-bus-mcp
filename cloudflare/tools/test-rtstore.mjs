// RtStore のテスト。
// - 通常時：フィードを取り込んで 200 で返し、初回は永続化する
// - 永続化は最大5分に1回（2回目の refresh では put が増えない）
// - 保存が失敗しても（Durable Objects 無料枠の書き込み上限を模擬）
//   メモリから応答し続け、失敗は /api/diag の lastError に残る
// - 読み取りが失敗しても落ちずに取り込み直して応答する
// - DO 再起動直後（メモリ空）でも diag は保存済みの実態を返す
import assert from "node:assert/strict";
import { RtStore } from "../src/worker.js";

// --- 最小の protobuf エンコーダー（test-decode.mjs と同じ組み立て） ---
const encoder = new TextEncoder();
function varint(value) {
  let v = BigInt(value) & ((1n << 64n) - 1n);
  const bytes = [];
  do {
    let b = Number(v & 127n);
    v >>= 7n;
    if (v) b |= 128;
    bytes.push(b);
  } while (v);
  return bytes;
}
const tag = (field, wire) => varint((field << 3) | wire);
const fieldVarint = (field, value) => [...tag(field, 0), ...varint(value)];
const fieldBytes = (field, payload) => [...tag(field, 2), ...varint(payload.length), ...payload];
const fieldString = (field, text) => fieldBytes(field, [...encoder.encode(text)]);
const msg = (...parts) => parts.flat();

const nowSec = Math.floor(Date.now() / 1000);
const header = msg(fieldString(1, "2.0"), fieldVarint(3, nowSec));
const tripDescriptor = msg(fieldString(1, "TEST_TRIP_1"), fieldString(5, "TEST_ROUTE"));
const stopEvent = (delay, time) => msg(fieldVarint(1, delay), fieldVarint(2, time));
const tripsFeed = msg(
  fieldBytes(1, header),
  fieldBytes(2, fieldBytes(3, msg(
    fieldBytes(1, tripDescriptor),
    fieldBytes(2, msg(fieldVarint(1, 1), fieldBytes(3, stopEvent(60, nowSec + 600)), fieldString(4, "STOP_A"))),
  ))),
);
const emptyFeed = msg(fieldBytes(1, header));

const realFetch = globalThis.fetch;
globalThis.fetch = async url => {
  const body = String(url).includes("trip_update") ? tripsFeed : emptyFeed;
  return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array(body).buffer };
};

// --- インメモリの疑似 DO ストレージ ---
class FakeStorage {
  constructor() {
    this.map = new Map();
    this.putCalls = 0;
    this.putRows = 0;
    this.failWrites = false;
    this.failReads = false;
  }
  async get(key) {
    if (this.failReads) throw new Error("read failed");
    return this.map.get(key);
  }
  async put(entries) {
    this.putCalls++;
    if (this.failWrites) throw new Error("Exceeded allowed rows written in Durable Objects free tier.");
    for (const [k, v] of Object.entries(entries)) { this.map.set(k, v); this.putRows++; }
  }
  async delete(keys) {
    for (const k of keys) this.map.delete(k);
  }
  async list({ prefix }) {
    if (this.failReads) throw new Error("read failed");
    return new Map([...this.map].filter(([k]) => k.startsWith(prefix)));
  }
}

const newStore = storage => new RtStore({ storage }, {});
const rtRequest = () => new Request("https://rt.internal/api/rt");
const diagRequest = () => new Request("https://rt.internal/api/diag");

try {
  // 1) 通常時：取り込んで返し、初回は永続化する
  const storage1 = new FakeStorage();
  const store1 = newStore(storage1);
  const res1 = await store1.fetch(rtRequest());
  assert.equal(res1.status, 200, "通常時は 200");
  const body1 = await res1.json();
  assert.ok(Object.keys(body1.trips).length >= 1, "便が返る");
  assert.ok(storage1.putCalls >= 1, "初回は永続化する");

  // 2) 5分以内の再取り込みでは保存しない
  const putsBefore = storage1.putCalls;
  await store1.refresh();
  assert.equal(storage1.putCalls, putsBefore, "永続化は最大5分に1回");

  // 3) 書き込み上限に達してもメモリから応答し、diag に失敗が残る
  const storage2 = new FakeStorage();
  storage2.failWrites = true;
  const store2 = newStore(storage2);
  const res2 = await store2.fetch(rtRequest());
  assert.equal(res2.status, 200, "書き込み失敗でも 200");
  const body2 = await res2.json();
  assert.ok(Object.keys(body2.trips).length >= 1, "書き込み失敗でも便が返る");
  const diag2 = await (await store2.fetch(diagRequest())).json();
  assert.ok(diag2.lastError?.includes("Exceeded allowed rows"), "diag に書き込み失敗が残る");
  assert.ok(diag2.lastSuccessAt, "diag に最終成功が残る");

  // 4) 読み取りが失敗しても落ちずに取り込み直す
  const storage3 = new FakeStorage();
  storage3.failReads = true;
  const store3 = newStore(storage3);
  const res3 = await store3.fetch(rtRequest());
  assert.equal(res3.status, 200, "読み取り失敗でも 200");
  const body3 = await res3.json();
  assert.ok(Object.keys(body3.trips).length >= 1, "読み取り失敗でも便が返る");

  // 5) DO 再起動直後（新しいインスタンス＝メモリ空）でも、diag は
  //    保存済みのスナップショットを読み込んで実態を返す
  const store1b = newStore(storage1);
  assert.equal(store1b.data, null, "新しいインスタンスのメモリは空");
  const diag1b = await (await store1b.fetch(diagRequest())).json();
  assert.equal(diag1b.generatedAt, body1.generatedAt, "再起動直後でも diag に保存済みの generatedAt が返る");
  assert.equal(diag1b.trips, Object.keys(body1.trips).length, "再起動直後でも diag に保存済みの便数が返る");

  // 6) ETag / 304：応答に ETag が付き、If-None-Match が一致すれば
  //    本文なしの 304 が返る。絞り条件が違えば ETag も変わり 304 に
  //    ならない。不一致の ETag では通常どおり 200 で返す。
  const resNow = await store1.fetch(rtRequest());
  assert.equal(resNow.status, 200, "ETag 確認用の取得は 200");
  const etagNow = resNow.headers.get("ETag");
  assert.ok(etagNow, "応答に ETag が付く");
  const res304 = await store1.fetch(new Request("https://rt.internal/api/rt",
    { headers: { "If-None-Match": etagNow } }));
  assert.equal(res304.status, 304, "ETag 一致で 304");
  assert.equal(await res304.text(), "", "304 に本文はない");
  assert.equal(res304.headers.get("ETag"), etagNow, "304 にも同じ ETag が付く");
  const resAlerts = await store1.fetch(new Request("https://rt.internal/api/rt?alerts=1",
    { headers: { "If-None-Match": etagNow } }));
  assert.equal(resAlerts.status, 200, "絞り条件が違えば 304 にならない");
  assert.notEqual(resAlerts.headers.get("ETag"), etagNow, "絞り条件が違えば ETag も変わる");
  const resWrong = await store1.fetch(new Request("https://rt.internal/api/rt",
    { headers: { "If-None-Match": '"deadbeefdeadbeef"' } }));
  assert.equal(resWrong.status, 200, "ETag 不一致では 200");

  // 7) フィード自体の鮮度：ヘッダー時刻が新しいフィードでは stale は
  //    付かず、feedAt にヘッダー時刻が返る。全フィードのヘッダー時刻が
  //    120秒より古いと、取り込みが成功しても X-RT-Stale が付き、
  //    feedAt は古い時刻のままになる（generatedAt は組み立て時刻として
  //    進むので、鮮度の正は feedAt の方）。
  const resFresh = await store1.fetch(rtRequest());
  assert.equal(resFresh.status, 200, "新鮮なフィードでは 200");
  assert.equal(resFresh.headers.get("X-RT-Stale"), null, "新鮮なフィードでは X-RT-Stale が付かない");
  const bodyFresh = await resFresh.json();
  assert.equal(bodyFresh.feedAt, nowSec, "feedAt はフィードのヘッダー時刻");

  const oldSec = nowSec - 600;
  const oldHeader = msg(fieldString(1, "2.0"), fieldVarint(3, oldSec));
  const oldTripsFeed = msg(
    fieldBytes(1, oldHeader),
    fieldBytes(2, fieldBytes(3, msg(
      fieldBytes(1, tripDescriptor),
      fieldBytes(2, msg(fieldVarint(1, 1), fieldBytes(3, stopEvent(60, oldSec + 600)), fieldString(4, "STOP_A"))),
    ))),
  );
  const oldEmptyFeed = msg(fieldBytes(1, oldHeader));
  globalThis.fetch = async url => {
    const body = String(url).includes("trip_update") ? oldTripsFeed : oldEmptyFeed;
    return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array(body).buffer };
  };
  const storage4 = new FakeStorage();
  const store4 = newStore(storage4);
  const res4 = await store4.fetch(rtRequest());
  assert.equal(res4.status, 200, "古いフィードでも 200 で返す");
  assert.equal(res4.headers.get("X-RT-Stale"), "1", "全フィードが古ければ X-RT-Stale が付く");
  const body4 = await res4.json();
  assert.equal(body4.feedAt, oldSec, "feedAt は古いヘッダー時刻のまま");
  assert.ok(body4.generatedAt > oldSec, "generatedAt は組み立て時刻として進む");
  const diag4 = await (await store4.fetch(diagRequest())).json();
  assert.equal(diag4.feedAt, oldSec, "diag にも feedAt が返る");
  const res4b = await store4.fetch(new Request("https://rt.internal/api/rt",
    { headers: { "If-None-Match": res4.headers.get("ETag") } }));
  assert.equal(res4b.status, 304, "古いフィードでも ETag が一致すれば 304");
  assert.equal(res4b.headers.get("X-RT-Stale"), "1", "304 でも stale が伝わる");

  console.log("test-rtstore: OK（取り込み、永続化の間引き、書き込み／読み取り失敗でも応答、diag、再起動直後の diag、ETag/304、フィード鮮度 feedAt／X-RT-Stale）");
} finally {
  globalThis.fetch = realFetch;
}
