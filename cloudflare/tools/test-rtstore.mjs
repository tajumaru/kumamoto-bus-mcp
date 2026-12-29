// RtStore のテスト。
// - 通常時：フィードを取り込んで 200 で返し、初回は永続化する
// - 永続化は最大5分に1回（2回目の refresh では put が増えない）
// - 保存が失敗しても（Durable Objects 無料枠の書き込み上限を模擬）
//   メモリから応答し続け、失敗は /api/diag の lastError に残る
// - 読み取りが失敗しても落ちずに取り込み直して応答する
// - DO 再起動直後（メモリ空）でも diag は保存済みの実態を返す
// - 保存は128件ずつに分けて書く（DO の put／delete は1回128キーが上限）
// - diag は保存済みが古ければ /api/rt と同じく取り込み直してから答える
import assert from "node:assert/strict";
import { combineFeeds, loadFeed, mergeWithPrevious, RtStore, persistedTripForm, TREND_PERSIST_INTERVAL_MS } from "../src/worker.js";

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
    // 指定した通算回数目（1始まり）の put だけを失敗させる。
    this.failPutCalls = null;
    // 本物の DO ストレージの上限（put／delete は1回に最大128キー）を
    // 再現するかどうか。旧実装の一括書き込みはここで必ず失敗する。
    this.enforceLimit = false;
  }
  async get(key) {
    if (this.failReads) throw new Error("read failed");
    return this.map.get(key);
  }
  async put(entries) {
    this.putCalls++;
    if (this.failPutCalls?.has(this.putCalls)) throw new Error("put batch failed (injected)");
    if (this.failWrites) throw new Error("Exceeded allowed rows written in Durable Objects free tier.");
    if (this.enforceLimit && Object.keys(entries).length > 128) {
      throw new Error("Too many key-value pairs to put at once.");
    }
    for (const [k, v] of Object.entries(entries)) { this.map.set(k, v); this.putRows++; }
  }
  async delete(keys) {
    if (this.enforceLimit && keys.length > 128) {
      throw new Error("Too many keys to delete at once.");
    }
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

  // 8) 利用量（usage）：/api/rt の応答回数を数え、persist() が書いた
  //    行数（put したキー数）を累計し、diag に上限と併記で返す。
  //    保存は meta への相乗りなので、利用量のためだけの put は増えない。
  const originalDate = Date;
  const fixedTime = Date.parse("2026-12-17T12:00:00Z");
  globalThis.Date = class extends originalDate {
    constructor(...args) {
      super(...(args.length ? args : [fixedTime]));
    }
    static now() { return fixedTime; }
  };
  try {
    const todayUtc = new Date().toISOString().slice(0, 10);
    const storage5 = new FakeStorage();
    const store5 = newStore(storage5);
    const res5 = await store5.fetch(rtRequest());
    assert.equal(res5.status, 200, "利用量テストの初回取得は 200");
    // 段階保存（監査ラウンド7・A8）では、初回の保存は「段階書き込み
    // →確定 meta→昇格＋最終 meta」の数回に分かれる。利用量のため
    // だけの put が増えていないことは、rowsWritten と実 put 行数の
    // 一致（下の assert）で担保する。
    assert.ok(storage5.putCalls <= 4, "初回の保存は段階保存の数回だけ");
    const diag5 = await (await store5.fetch(diagRequest())).json();
    assert.equal(diag5.usage.date, todayUtc, "usage の日付は今日（UTC）");
    assert.equal(diag5.usage.rtRequests, 1, "/api/rt の応答を数える（diag 自体は数えない）");
    assert.equal(diag5.usage.rowsWritten, storage5.putRows, "rowsWritten は実際に put したキー数の累計");
    assert.ok(diag5.usage.rowsWritten > 0, "rowsWritten が貯まる");
    assert.equal(diag5.usage.requestsLimit, 100000, "リクエスト上限を併記");
    assert.equal(diag5.usage.rowsWrittenLimit, 100000, "書き込み行数上限を併記");

    // 2回目の /api/rt は保存を伴わないので rowsWritten は増えず、
    // rtRequests だけが増える。
    await store5.fetch(rtRequest());
    const diag5b = await (await store5.fetch(diagRequest())).json();
    assert.equal(diag5b.usage.rtRequests, 2, "応答のたびに rtRequests が増える");
    assert.equal(diag5b.usage.rowsWritten, storage5.putRows, "保存がなければ rowsWritten は増えない");

    // DO 再起動直後（新しいインスタンス）でも、利用量は meta の相乗り
    // 保存から戻る（値は最後の persist 時点のもの）。
    const store5c = newStore(storage5);
    const diag5c = await (await store5c.fetch(diagRequest())).json();
    assert.equal(diag5c.usage.date, todayUtc, "再起動直後でも usage の日付が返る");
    assert.equal(diag5c.usage.rtRequests, 1, "再起動直後でも usage が保存時点の値で戻る");

    // 日付が変わったらカウンタは 0 から数え直す。
    store5.usageBase = { date: "1999-01-01", rtRequests: 50, rowsWritten: 60 };
    store5.usagePending = 0;
    await store5.fetch(rtRequest());
    const diag5d = await (await store5.fetch(diagRequest())).json();
    assert.equal(diag5d.usage.date, todayUtc, "日付が変われば今日の日付になる");
    assert.equal(diag5d.usage.rtRequests, 1, "日付が変われば rtRequests は 0 から");
    assert.equal(diag5d.usage.rowsWritten, 0, "日付が変われば rowsWritten は 0 から");

    // 利用量が数えられなくても（usageToday が例外）、/api/rt は応答し、
    // diag は usage だけ null にして既存項目を従来どおり返す。
    const store6 = newStore(new FakeStorage());
    store6.usageToday = () => { throw new Error("usage boom"); };
    const res6 = await store6.fetch(rtRequest());
    assert.equal(res6.status, 200, "利用量が数えられなくても /api/rt は 200");
    const diag6 = await (await store6.fetch(diagRequest())).json();
    assert.equal(diag6.usage, null, "利用量が壊れても diag の usage だけ null");
    assert.ok("generatedAt" in diag6 && "trips" in diag6, "diag の既存項目は従来どおり返る");
  } finally {
    globalThis.Date = originalDate;
  }

  // 9) 利用量は実体の入れ替わり（eviction）をまたいで積み上がる。
  //    入れ替わり直後の実体では /api/rt の数え（load() より前）が
  //    走るが、その増分が load() の確定値で上書きされて消えては
  //    いけない（旧実装はここで消え、36回叩いても 2 しか増え
  //    なかった）。増分が次の persist で確定し、もう一度実体を
  //    作り直しても合計が戻ること。
  const storage9 = new FakeStorage();
  const store9a = newStore(storage9);
  await store9a.fetch(rtRequest());
  const diag9a = await (await store9a.fetch(diagRequest())).json();
  assert.equal(diag9a.usage.rtRequests, 1, "最初の実体で1回数える");
  assert.equal(diag9a.usage.rowsWritten, storage9.putRows, "rowsWritten は put したキー数の累計");

  const store9b = newStore(storage9); // 実体の入れ替わりを模す
  await store9b.fetch(rtRequest());
  const diag9b = await (await store9b.fetch(diagRequest())).json();
  assert.equal(diag9b.usage.rtRequests, 2, "入れ替わり直後の1回も消えずに積み上がる");

  // 増分を persist で確定させる（間引きを外して refresh する）。
  store9b.lastPersistAt = 0;
  await store9b.refresh();
  const store9c = newStore(storage9); // もう一度入れ替わりを模す
  const diag9c = await (await store9c.fetch(diagRequest())).json();
  assert.equal(diag9c.usage.rtRequests, 2, "確定した利用量は再起動後も戻る");
  assert.equal(diag9c.usage.rowsWritten, storage9.putRows, "rowsWritten は再起動後も put したキー数の累計と一致する");

  // 10) 鮮度は便ごとに、その予測を出したフィードのヘッダー時刻が
  //     trip.feedAt として付く。全体の feedAt は予測を持つフィード
  //     （便・車両）だけで測り、お知らせの新しさでは進まない。
  //     一部のフィードの取得が失敗しても、取得できた会社の情報で
  //     更新し続け、失敗したフィードは前回成功分が期限内なら
  //     差し戻す（レビュー第4弾・高2）。
  const headerAt = ts => msg(fieldString(1, "2.0"), fieldVarint(3, ts));
  const tripsFeedAt = ts => msg(
    fieldBytes(1, headerAt(ts)),
    fieldBytes(2, fieldBytes(3, msg(
      fieldBytes(1, tripDescriptor),
      fieldBytes(2, msg(fieldVarint(1, 1), fieldBytes(3, stopEvent(60, ts + 600)), fieldString(4, "STOP_A"))),
    ))),
  );
  const emptyFeedAt = ts => msg(fieldBytes(1, headerAt(ts)));
  const feedResponse = body => ({ ok: true, status: 200, arrayBuffer: async () => new Uint8Array(body).buffer });

  {
    // 中断通知にも応答しない上流。本文の取得中も同じ上限を適用する。
    let calls = 0;
    const hang = () => new Promise(() => {});
    const start = Date.now();
    await assert.rejects(loadFeed("sanko", "trips", async () => {
      calls++;
      return hang();
    }, 40), /Feed timeout/);
    assert.ok(Date.now() - start < 1000);
    assert.equal(calls, 1);

    const stale = emptyFeedAt(nowSec - 600);
    let attempts = 0;
    const best = await loadFeed("sanko", "trips", async () => {
      if (++attempts === 1) return feedResponse(stale);
      return { ok: true, arrayBuffer: hang };
    }, 40);
    assert.equal(attempts, 2);
    assert.equal(best.timestamp, nowSec - 600);
  }
  console.log("test-rtstore: OK（取得の時間上限）");


  // 一社の便フィードだけ10分前のまま、他は今の時刻。
  globalThis.fetch = async url => {
    const u = String(url);
    const ts = u.includes("kumabus") && u.includes("trip_update") ? nowSec - 600 : nowSec;
    return feedResponse(u.includes("trip_update") ? tripsFeedAt(ts) : emptyFeedAt(ts));
  };
  const storeA = newStore(new FakeStorage());
  const bodyA = await (await storeA.fetch(rtRequest())).json();
  assert.equal(bodyA.trips["kumabus:TEST_TRIP_1"].feedAt, nowSec - 600,
    "古い便にはそのフィードのヘッダー時刻が付く");
  assert.equal(bodyA.trips["toshibus:TEST_TRIP_1"].feedAt, nowSec,
    "新しい便には新しいヘッダー時刻が付く");
  assert.equal(bodyA.feedAt, nowSec, "全体の feedAt は予測フィードの最新で測る");

  // 予測フィードが全て古く、お知らせだけが新しい場合、全体の
  // feedAt は進まず stale が付く（お知らせで延命されない）。
  globalThis.fetch = async url => {
    const u = String(url);
    const ts = u.includes("alrt_update") ? nowSec : nowSec - 600;
    return feedResponse(u.includes("trip_update") ? tripsFeedAt(ts) : emptyFeedAt(ts));
  };
  const storeA2 = newStore(new FakeStorage());
  const resA2 = await storeA2.fetch(rtRequest());
  const bodyA2 = await resA2.json();
  assert.equal(bodyA2.feedAt, nowSec - 600, "お知らせだけ新しくても全体の feedAt は進まない");
  assert.equal(resA2.headers.get("X-RT-Stale"), "1", "予測が全て古ければ stale が付く");

  // 一社の便フィードの取得が失敗しても、全体は止まらない。
  let kumabusDown = true;
  globalThis.fetch = async url => {
    const u = String(url);
    if (kumabusDown && u.includes("kumabus") && u.includes("trip_update")) {
      return { ok: false, status: 500, arrayBuffer: async () => new ArrayBuffer(0) };
    }
    return feedResponse(u.includes("trip_update") ? tripsFeedAt(nowSec) : emptyFeedAt(nowSec));
  };
  const storeB = newStore(new FakeStorage());
  const bodyB1 = await (await storeB.fetch(rtRequest())).json();
  assert.ok(bodyB1.trips["toshibus:TEST_TRIP_1"], "一社の取得が失敗しても他社は更新される");
  assert.ok(!("kumabus:TEST_TRIP_1" in bodyB1.trips), "失敗した会社は前回分が無ければ混ざらない");

  kumabusDown = false;
  await storeB.refresh();
  assert.ok(storeB.data.trips["kumabus:TEST_TRIP_1"], "復旧すれば取り込まれる");

  kumabusDown = true;
  await storeB.refresh();
  assert.ok(storeB.data.trips["kumabus:TEST_TRIP_1"], "再び失敗しても期限内なら前回分が差し戻される");

  // 期限を過ぎたら差し戻されず、引き継ぎの範囲も外れて消える。
  storeB.feedCache.get("kumabus:trips").at -= 200000;
  for (const trip of Object.values(storeB.data.trips)) trip.lastSeen -= 200;
  await storeB.refresh();
  assert.ok(!("kumabus:TEST_TRIP_1" in storeB.data.trips), "期限切れの失敗フィードは混ざらない");
  assert.ok(storeB.data.trips["toshibus:TEST_TRIP_1"], "他社は更新され続ける");

  // 11) 保存の128キー上限：DO のストレージは put／delete とも
  //     1回に最大128キーまで。便（数百）＋傾向を一括で書く旧実装は
  //     必ず失敗し、保存が 2026-12-03 18:16 で凍ったままメモリだけが
  //     進む障害になった。上限を再現する疑似ストレージで、240便でも
  //     保存が成功して実体を作り直しても残ること、便が減った時の
  //     消去（200件）も上限に当たらないこと。
  const tripsFeedMany = (count, ts) => {
    const parts = [fieldBytes(1, headerAt(ts))];
    for (let i = 1; i <= count; i++) {
      const descriptor = msg(fieldString(1, `BULK_TRIP_${i}`), fieldString(5, "TEST_ROUTE"));
      parts.push(fieldBytes(2, fieldBytes(3, msg(
        fieldBytes(1, descriptor),
        fieldBytes(2, msg(fieldVarint(1, 1), fieldBytes(3, stopEvent(60, ts + 600)), fieldString(4, "STOP_A"))),
      ))));
    }
    return msg(...parts);
  };
  const storage11 = new FakeStorage();
  storage11.enforceLimit = true;
  globalThis.fetch = async url => {
    const u = String(url);
    return feedResponse(u.includes("trip_update") ? tripsFeedMany(60, nowSec) : emptyFeedAt(nowSec));
  };
  const store11 = newStore(storage11);
  const body11 = await (await store11.fetch(rtRequest())).json();
  assert.equal(Object.keys(body11.trips).length, 240, "240便が返る");
  const diag11 = await (await store11.fetch(diagRequest())).json();
  assert.equal(diag11.lastError, null, "128件を超える保存でも失敗しない");
  assert.equal(storage11.map.get("meta")?.generatedAt, body11.generatedAt,
    "保存済み meta が最新の generatedAt になる（保存が凍らない）");
  assert.equal([...storage11.map.keys()].filter(k => k.startsWith("t:")).length, 240,
    "便が全部保存される");

  // 便が減ったら、消去も128件ずつに分けて行う。
  globalThis.fetch = async url => {
    const u = String(url);
    return feedResponse(u.includes("trip_update") ? tripsFeedMany(10, nowSec) : emptyFeedAt(nowSec));
  };
  for (const trip of Object.values(store11.data.trips)) trip.lastSeen -= 10000;
  store11.lastPersistAt = 0;
  await store11.refresh();
  assert.equal(Object.keys(store11.data.trips).length, 40, "減便後は40便になる");
  const diag11b = await (await store11.fetch(diagRequest())).json();
  assert.equal(diag11b.lastError, null, "200件の消去でも失敗しない");
  assert.equal([...storage11.map.keys()].filter(k => k.startsWith("t:")).length, 40,
    "消えた便は保存からも消える");

  // 12) diag は保存済みが古ければ取り込み直してから答える。保存が
  //     止まっていた時期、diag だけが保存時点の generatedAt を
  //     返し続け、/api/rt の新しさと食い違って見えた。rt と同じ
  //     鮮度判定（20秒）で揃え、再起動直後の実体でも diag が
  //     古い保存済みではなく今の実態を返すこと。
  const storage12 = new FakeStorage();
  globalThis.fetch = async url => {
    const u = String(url);
    return feedResponse(u.includes("trip_update") ? tripsFeedAt(nowSec) : emptyFeedAt(nowSec));
  };
  const store12a = newStore(storage12);
  await store12a.fetch(rtRequest());
  storage12.map.get("meta").generatedAt = nowSec - 3600; // 保存済みを1時間前の姿にしておく
  const store12b = newStore(storage12); // 再起動直後の実体
  const diag12 = await (await store12b.fetch(diagRequest())).json();
  assert.ok(diag12.generatedAt > nowSec - 3600,
    "diag は古い保存済みではなく取り込み直した実態を返す");
  assert.ok(diag12.generatedAt >= nowSec - 60, "diag の generatedAt は新しい");
  assert.ok(diag12.lastSuccessAt, "diag の取り込み直しで lastSuccessAt が付く");

  // 13) 保存の間引きは、読み込んだスナップショットの generatedAt
  //     から測る。実体が生まれ変わるたびに load() が間引き時計を
  //     今に巻き戻す実装では、実体の寿命が5分未満だと保存の窓が
  //     永遠に来ず、ストレージが古いまま凍り続ける。古い保存済みを
  //     読み込んだ実体は、最初の取り込みで即座に保存し直すこと。
  const storage13 = new FakeStorage();
  globalThis.fetch = async url => {
    const u = String(url);
    return feedResponse(u.includes("trip_update") ? tripsFeedAt(nowSec) : emptyFeedAt(nowSec));
  };
  const store13a = newStore(storage13);
  await store13a.fetch(rtRequest());
  storage13.map.get("meta").generatedAt = nowSec - 3600; // 保存済みを1時間前の姿にしておく
  const store13b = newStore(storage13); // 生まれ変わった実体
  const body13 = await (await store13b.fetch(rtRequest())).json();
  assert.equal(storage13.map.get("meta").generatedAt, body13.generatedAt,
    "古い保存済みを読んだ実体は最初の取り込みで保存し直す（間引きに阻まれない）");

  // 14) 保存の確定は全バッチ成功時のみ（監査ラウンド6・A7）。
  //     meta は確定印として最後のバッチに置くため、途中のバッチが
  //     失敗したら meta は前回のまま残る。さらに load() は、確定印
  //     より新しい lastSeen の便（未確定の途中書き込み）を復元
  //     しない。旧実装では meta が先頭バッチにあり、2バッチ目の
  //     失敗でも新しい generatedAt だけが先に確定して、一部の便が
  //     欠けた状態を新しいスナップショットとして復元してしまった。
  const storage14 = new FakeStorage();
  storage14.enforceLimit = true;
  globalThis.fetch = async url => {
    const u = String(url);
    return feedResponse(u.includes("trip_update") ? tripsFeedMany(1, nowSec) : emptyFeedAt(nowSec));
  };
  const store14a = newStore(storage14);
  await store14a.fetch(rtRequest());
  assert.equal([...storage14.map.keys()].filter(k => k.startsWith("t:")).length, 4,
    "前提：4便が保存される");
  // 保存済みを1時間前の確定スナップショットの姿にする
  // （generatedAt と lastSeen をそろえて巻き戻す）。
  const oldGen = nowSec - 3600;
  storage14.map.get("meta").generatedAt = oldGen;
  for (const [key, trip] of storage14.map) if (key.startsWith("t:")) trip.lastSeen = oldGen;
  // 240便の保存で、2バッチ目の put を失敗させる。
  storage14.failPutCalls = new Set([storage14.putCalls + 2]);
  globalThis.fetch = async url => {
    const u = String(url);
    return feedResponse(u.includes("trip_update") ? tripsFeedMany(60, nowSec) : emptyFeedAt(nowSec));
  };
  const store14b = newStore(storage14);
  await store14b.load();
  store14b.lastPersistAt = 0;
  await store14b.refresh();
  assert.equal(storage14.map.get("meta").generatedAt, oldGen,
    "途中のバッチが失敗したら meta（確定印）は前回のまま");
  // 新しい実体が復元するのは、前回の確定スナップショットだけ。
  const store14c = newStore(storage14);
  const loaded14 = await store14c.load();
  assert.equal(loaded14.generatedAt, oldGen, "復元されるのは前回の確定分");
  assert.ok(Object.keys(loaded14.trips).length <= 4, "未確定の途中書き込みは復元されない");
  assert.ok(Object.values(loaded14.trips)
    .every(trip => !Number.isFinite(trip.lastSeen) || trip.lastSeen <= oldGen),
    "復元される便はすべて確定印以前のもの");

  // 15) 段階保存（監査ラウンド7・A8）: 段階書き込みの失敗では、
  //     確定済みの便は本キーに残ったまま一切失われない。旧方式は
  //     本キーをその場で上書きしていたため、途中で失敗すると
  //     上書き済みの旧便が復元から外れて消えた。
  const storage15 = new FakeStorage();
  storage15.enforceLimit = true;
  globalThis.fetch = async url => {
    const u = String(url);
    return feedResponse(u.includes("trip_update") ? tripsFeedMany(1, nowSec) : emptyFeedAt(nowSec));
  };
  const store15a = newStore(storage15);
  await store15a.fetch(rtRequest());
  assert.equal([...storage15.map.keys()].filter(k => k.startsWith("t:")).length, 4,
    "前提：4便が本キーに保存される");
  const oldGen15 = nowSec - 3600;
  storage15.map.get("meta").generatedAt = oldGen15;
  for (const [key, trip] of storage15.map) if (key.startsWith("t:")) trip.lastSeen = oldGen15;
  // 次の保存は、最初の put（段階書き込み）で失敗させる。
  storage15.failPutCalls = new Set([storage15.putCalls + 1]);
  globalThis.fetch = async url => {
    const u = String(url);
    return feedResponse(u.includes("trip_update") ? tripsFeedMany(60, nowSec) : emptyFeedAt(nowSec));
  };
  const store15b = newStore(storage15);
  await store15b.load();
  store15b.lastPersistAt = 0;
  await store15b.refresh();
  assert.equal(storage15.map.get("meta").generatedAt, oldGen15,
    "段階書き込みが失敗したら meta（確定印）は前回のまま");
  const store15c = newStore(storage15);
  const loaded15 = await store15c.load();
  assert.equal(Object.keys(loaded15.trips).length, 4,
    "確定済みの4便は1つも失われずに復元される");
  assert.ok(Object.values(loaded15.trips).every(trip => trip.lastSeen <= oldGen15),
    "復元される便はすべて前回の確定分");

  // 16) 昇格の途中状態でも、確定済みは段階の重ね合わせで戻り、
  //     削除予定の便は実削除前でも復活しない（監査ラウンド7・A8）。
  const storage16 = new FakeStorage();
  globalThis.fetch = async url => {
    const u = String(url);
    return feedResponse(u.includes("trip_update") ? tripsFeedAt(nowSec) : emptyFeedAt(nowSec));
  };
  const store16a = newStore(storage16);
  await store16a.fetch(rtRequest());
  const tripIds16 = [...storage16.map.keys()].filter(k => k.startsWith("t:")).map(k => k.slice(2));
  assert.ok(tripIds16.length >= 2, "前提：複数便が保存される");
  const meta16 = storage16.map.get("meta");
  // 1便を「確定済みだが未昇格」の姿にする（段階キーにだけある）。
  const stagedId = tripIds16[0];
  storage16.map.set(`n:${stagedId}`, storage16.map.get(`t:${stagedId}`));
  storage16.map.delete(`t:${stagedId}`);
  meta16.stagedTrips = [stagedId];
  // 別の1便を「削除予定だが未実削除」の姿にする。
  const deletedId = tripIds16[1];
  meta16.deletedTrips = [deletedId];
  const store16b = newStore(storage16);
  const loaded16 = await store16b.load();
  assert.ok(loaded16.trips[stagedId], "未昇格でも確定済みの便は段階から復元される");
  assert.ok(!loaded16.trips[deletedId], "削除予定の便は実削除前でも復活しない");
  assert.deepEqual(new Set(store16b.stagedIds), new Set([stagedId]),
    "昇格残りが次の保存へ引き継がれる");
  assert.deepEqual(store16b.deletedIds, [deletedId], "削除予定が次の保存へ引き継がれる");

  // 17) 当番医の施設の記憶（内部エンドポイント）：書くのは新しい
  //     施設か、名前・住所・電話・座標のどれか1つでも違う施設だけ。
  //     diag に件数が出る（記憶が効いているかの観測用）。
  const storage17 = new FakeStorage();
  globalThis.fetch = async url => {
    const body = String(url).includes("trip_update") ? tripsFeed : emptyFeed;
    return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array(body).buffer };
  };
  const store17 = newStore(storage17);
  const dutyMemoryRequest = (method, records) => new Request("https://rt.internal/internal/duty-memory", {
    method,
    ...(records
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ records }) }
      : {}),
  });
  const facilityA = { name: "A医院", address: "熊本市中央区1-1", phone: "096-111-1111", lat: 32.8, lon: 130.7 };
  const facilityB = { name: "B医院", address: "熊本市東区2-2", lat: 32.81, lon: 130.71 };
  const post1 = await (await store17.fetch(dutyMemoryRequest("POST", [facilityA, facilityB]))).json();
  assert.equal(post1.saved, 2, "新しい施設は2件とも書く");
  const rowsAfterFirst = storage17.putRows;
  const post2 = await (await store17.fetch(dutyMemoryRequest("POST", [facilityA, facilityB]))).json();
  assert.equal(post2.saved, 0, "同じ内容は書き直さない");
  assert.equal(storage17.putRows, rowsAfterFirst, "差分が無ければ書き込み行数は増えない");
  const post3 = await (await store17.fetch(dutyMemoryRequest("POST", [{ ...facilityA, phone: "096-222-2222" }]))).json();
  assert.equal(post3.saved, 1, "電話だけの差分でも上書きする");
  const get17 = await (await store17.fetch(dutyMemoryRequest("GET"))).json();
  assert.equal(get17.facilities["A医院"].phone, "096-222-2222", "新しい方の電話で上書きされる");
  assert.equal(get17.facilities["B医院"].address, "熊本市東区2-2");
  const diag17 = await (await store17.fetch(diagRequest())).json();
  assert.equal(diag17.dutyFacilities, 2, "diag に記憶している施設の件数が出る");

  // 18) 書き込み削減（2026-12-06）: 便の差分判定は時刻（lastSeen・
  //     feedAt・delayAt）と車両位置を除いた形で行い、それらだけが
  //     変わった便は書き直さない。中身が変われば従来どおり書く。
  //     傾向の保存は約1時間に1回だけ（サンプルはメモリに貯まる）。
  assert.equal(
    persistedTripForm({ delay: 5, stops: { A: { delay: 5 } }, lastSeen: 1, feedAt: 2, delayAt: 3, vehicle: { lat: 1, lon: 2 } }),
    persistedTripForm({ delay: 5, stops: { A: { delay: 5 } }, lastSeen: 9, feedAt: 9, delayAt: 9, vehicle: { lat: 9, lon: 9 } }),
    "時刻と車両位置だけの違いは差分にならない");
  assert.notEqual(
    persistedTripForm({ delay: 5, stops: {} }),
    persistedTripForm({ delay: 6, stops: {} }),
    "中身の違いは差分になる");
  const storage18 = new FakeStorage();
  globalThis.fetch = async url => {
    const body = String(url).includes("trip_update") ? tripsFeed : emptyFeed;
    return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array(body).buffer };
  };
  const store18 = newStore(storage18);
  await store18.fetch(rtRequest());
  const data18 = store18.data;
  const tripId18 = Object.keys(data18.trips)[0];
  const clone18 = () => JSON.parse(JSON.stringify(data18));
  const rows18a = storage18.putRows;
  // 時刻と車両位置だけが変わった便は書き直さない（meta の2行だけ）。
  const volatileOnly = clone18();
  volatileOnly.trips[tripId18] = { ...volatileOnly.trips[tripId18],
    lastSeen: data18.generatedAt + 30, feedAt: (data18.feedAt ?? 0) + 30,
    delayAt: 1234567890, vehicle: { lat: 32.8, lon: 130.7, stopId: "X", seq: 1 } };
  store18.lastPersistAt = 0;
  await store18.persist(volatileOnly);
  assert.equal(storage18.putRows - rows18a, 2, "時刻・車両だけの変化では便を書き直さない");
  // 中身（停留所の遅れ）が変わった便は段階＋昇格＋meta で書く。
  const rows18b = storage18.putRows;
  const changed18 = clone18();
  const stopKey18 = Object.keys(changed18.trips[tripId18].stops)[0];
  changed18.trips[tripId18].stops[stopKey18] =
    { ...changed18.trips[tripId18].stops[stopKey18], delay: 999 };
  store18.lastPersistAt = 0;
  await store18.persist(changed18);
  assert.equal(storage18.putRows - rows18b, 4, "中身が変わった便は従来どおり書く");
  // 傾向：サンプルが貯まっても、間隔内は保存しない（meta のみ）。
  await store18.recordTrends({ trips: data18.trips, generatedAt: data18.generatedAt });
  const dirtyCount18 = store18.trendDirty.size;
  assert.ok(dirtyCount18 >= 1, "前提：サンプルで傾向が dirty になる");
  const rows18c = storage18.putRows;
  store18.lastPersistAt = 0;
  await store18.persist(changed18);
  assert.equal(storage18.putRows - rows18c, 2, "傾向の保存間隔内は傾向を書かない");
  assert.equal(store18.trendDirty.size, dirtyCount18, "傾向の dirty は保存まで残る");
  // 間隔を過ぎたら傾向も書いて dirty が消える。
  const rows18d = storage18.putRows;
  store18.lastTrendPersistAt = Date.now() - TREND_PERSIST_INTERVAL_MS - 1000;
  store18.lastPersistAt = 0;
  await store18.persist(changed18);
  assert.equal(storage18.putRows - rows18d, dirtyCount18 + 2, "傾向の保存間隔を過ぎたら傾向も書く");
  assert.equal(store18.trendDirty.size, 0, "傾向を保存したら dirty が消える");

  console.log("test-rtstore: OK（取り込み、永続化の間引き、書き込み／読み取り失敗でも応答、diag、再起動直後の diag、ETag/304、フィード鮮度 feedAt／X-RT-Stale、利用量 usage、実体の入れ替わりをまたぐ利用量の累計、便ごとの feedAt と一部フィード失敗時の継続、保存の128件分割、diag の取り込み直し、保存の間引き時計、保存の確定は全バッチ成功時のみ、段階保存の失敗時も確定分は無事・昇格途中でも復元、当番医の施設の記憶、書き込み削減（時刻・車両だけの変化は書き直さない／傾向の保存は約1時間に1回））");
} finally {
  globalThis.fetch = realFetch;
}

// 産交だけ、時刻表と実時間情報の両方で候補が一つなら日付違いを補う。
{
  const key = base => `sankobus:${base}_20261201`;
  const updated = base => `sankobus:${base}_20261204`;
  const entries = ["unique", "exact", "ambiguous-live", "ambiguous-table"]
    .map(base => [[key(base), []]]);
  entries.push([[updated("ambiguous-table"), []]]);
  let reads = 0;
  const store = new RtStore({ storage: new FakeStorage() }, {
    ASSETS: { async fetch(request) {
      assert.equal(new URL(request.url).pathname, "/trip-map.json");
      if (++reads === 1) return new Response(null, { status: 503 });
      return Response.json({ entries });
    } },
  });
  const trips = {
    [updated("unique")]: { delay: 1 },
    [key("exact")]: { delay: 2 },
    [updated("exact")]: { delay: 3 },
    [updated("ambiguous-live")]: { delay: 4 },
    "sankobus:ambiguous-live_20261205": { delay: 5 },
    "sankobus:ambiguous-table_20261205": { delay: 6 },
    [updated("unknown")]: { delay: 7 },
    "kumabus:unique_20261204": { delay: 8 },
  };
  const url = new URL("https://rt.internal/api/rt");
  const request = new Request(url);
  const data = { trips, alerts: [] };
  const response = async () => (await (await store.rtResponse(request, data, url, false)).json()).trips;
  assert.deepEqual(await response(), trips);
  assert.equal(reads, 0);
  url.searchParams.set("trips", [
    key("unique"), key("exact"), key("ambiguous-live"), key("ambiguous-table"),
    key("unknown"), "kumabus:unique_20261201", "kumabus:unique_20261204",
  ].join(","));
  const exact = { [key("exact")]: trips[key("exact")], "kumabus:unique_20261204": trips["kumabus:unique_20261204"] };
  assert.deepEqual(await response(), exact);
  const expected = { ...exact, [key("unique")]: trips[updated("unique")] };
  assert.deepEqual(await response(), expected);
  assert.deepEqual(await response(), expected);
  assert.equal(reads, 2);
  console.log("test-rtstore: OK（産交の便番号照合）");
}

{
  const alert = { header: "運休", description: "大雨" };
  const previous = { trips: {}, alerts: [alert], generatedAt: 1000 };
  const snapshot = generatedAt => ({ trips: {}, alerts: [], generatedAt });
  const carried = mergeWithPrevious(snapshot(1150), previous);
  assert.deepEqual(carried.alerts, [{ ...alert, lastSeen: 1000 }]);
  assert.deepEqual(mergeWithPrevious(snapshot(1151), previous).alerts, []);
  assert.deepEqual(mergeWithPrevious(snapshot(1151), carried).alerts, []);
  const current = { ...snapshot(1100), alerts: [{ ...alert, header: " 運休 " }] };
  assert.deepEqual(mergeWithPrevious(current, previous).alerts, current.alerts);
}

{
  const vehicle = { lat: null, lon: null, seq: 7, stopId: "STOP_A" };
  const entries = [{ trip: { id: "T" }, vehicle }];
  entries.timestamp = nowSec;
  const { trips } = combineFeeds([{ slug: "sanko", type: "vehicles", entries }]);
  assert.deepEqual(trips["sanko:T"].vehicle, vehicle);
  assert.equal(trips["sanko:T"].vehicleAt, nowSec);
}

console.log("test-rtstore: OK（お知らせの期限・座標なし車両）");

{
  // swr=1（プラグイン向け即返し）: 手元の写しが古くても、取り込みの
  // 完了を待たずに写しを返し、取り込みは裏で始まっている。
  const storage = new FakeStorage();
  const store = new RtStore({ storage, waitUntil: () => {} }, {});
  store.data = {
    trips: { "kumabus:TEST_TRIP_1": { delay: 60, stops: {}, date: "20261229", delayAt: nowSec - 30, delayDate: "20261229" } },
    alerts: [], generatedAt: nowSec - 300, feedAt: nowSec,
  };
  store.refresh = () => new Promise(() => {}); // 取り込みが終わらない状況
  const res = await Promise.race([
    store.fetch(new Request("https://rt.internal/api/rt?swr=1")),
    new Promise((_, reject) => setTimeout(() => reject(new Error("swr が即返しになっていない")), 1500)),
  ]);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-RT-Stale"), null, "フィードが新しければ stale 印は付けない");
  const body = await res.json();
  assert.ok(body.trips["kumabus:TEST_TRIP_1"], "手元の写しが返る");
  assert.ok(store.loading, "裏で取り込みが始まっている");
  console.log("test-rtstore: OK（swr 即返し）");
}

{
  // /internal/refresh（Cron の温め）: 取り込んで 204 を返し、
  // 利用量（/api/rt の応答回数）には数えない。
  globalThis.fetch = async url => {
    const body = String(url).includes("trip_update") ? tripsFeed : emptyFeed;
    return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array(body).buffer };
  };
  const storage = new FakeStorage();
  const store = newStore(storage);
  const res = await store.fetch(new Request("https://rt.internal/internal/refresh", { method: "POST" }));
  assert.equal(res.status, 204);
  assert.ok(store.data, "温めで取り込みが済んでいる");
  assert.equal(store.usageSnapshot().rtRequests, 0, "温めは利用量に数えない");
  const again = await store.fetch(new Request("https://rt.internal/internal/refresh", { method: "POST" }));
  assert.equal(again.status, 204, "新しくても 204 で返る");
  globalThis.fetch = realFetch;
  console.log("test-rtstore: OK（internal/refresh の温め）");
}
