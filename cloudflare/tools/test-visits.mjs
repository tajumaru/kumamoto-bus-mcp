// 利用カウント（/api/visit ビーコン＋ RtStore の日次集計）のテスト。
// - 個人を追わない：保存されるのは日次集計と流入元の大区分だけで、
//   生のホスト名・IP・UA 類はストレージのどこにも残らない
// - 流入元ホストは大区分（threads / x / search / direct など）へ丸める
// - ビーコンだけでは書き込みをしない（保存は persist() の meta 相乗り）
// - 保存済みの集計は DO 再起動後も diag の visits で戻る
// - ストレージ障害でもビーコンは 204、/api/rt は 200 を返し続ける
// - 保持は直近 VISITS_KEEP_DAYS 暦日だけ（古い日は snapshot から落ちる）
// - 画面側ビーコンは同一セッションで1回だけ送り、流入元のホスト名
//   だけを送り、失敗しても例外にしない
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  RtStore, classifyReferrerHost, pruneVisitDays, mergeVisitDays,
  VISITS_KEEP_DAYS, trendDateKey, trendDateKeyBefore,
} from "../src/worker.js";

// --- 最小の protobuf エンコーダー（test-rtstore.mjs と同じ組み立て） ---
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

globalThis.fetch = async url => {
  const body = String(url).includes("trip_update") ? tripsFeed : emptyFeed;
  return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array(body).buffer };
};

// --- インメモリの疑似 DO ストレージ（test-rtstore.mjs と同じ） ---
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
const visitRequest = ref => new Request("https://rt.internal/api/visit", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ ref }),
});
const rtRequest = () => new Request("https://rt.internal/api/rt");
const diagRequest = () => new Request("https://rt.internal/api/diag");
const todayKey = trendDateKey(Math.floor(Date.now() / 1000));

// --- 1) 流入元ホストの大区分 ---
assert.equal(classifyReferrerHost(""), "direct", "空は direct");
assert.equal(classifyReferrerHost(null), "direct");
assert.equal(classifyReferrerHost("www.threads.net"), "threads");
assert.equal(classifyReferrerHost("threads.net"), "threads");
assert.equal(classifyReferrerHost("WWW.THREADS.NET"), "threads", "大文字でも丸める");
assert.equal(classifyReferrerHost("t.co"), "x");
assert.equal(classifyReferrerHost("x.com"), "x");
assert.equal(classifyReferrerHost("twitter.com"), "x");
assert.equal(classifyReferrerHost("www.google.com"), "search");
assert.equal(classifyReferrerHost("search.yahoo.co.jp"), "search");
assert.equal(classifyReferrerHost("www.bing.com"), "search");
assert.equal(classifyReferrerHost("l.facebook.com"), "facebook");
assert.equal(classifyReferrerHost("www.instagram.com"), "instagram");
assert.equal(classifyReferrerHost("line.me"), "line");
assert.equal(classifyReferrerHost("norukuma.com"), "self");
assert.equal(classifyReferrerHost("example.com"), "other");

// --- 2) 集計ヘルパー：合算と保持の窓 ---
{
  const merged = mergeVisitDays(
    { [todayKey]: { total: 2, refs: { threads: 2 } } },
    { [todayKey]: { total: 3, refs: { threads: 1, direct: 2 } } });
  assert.deepEqual(merged[todayKey], { total: 5, refs: { threads: 3, direct: 2 } }, "日次集計を合算する");
  const oldKey = trendDateKeyBefore(todayKey, VISITS_KEEP_DAYS);
  const edgeKey = trendDateKeyBefore(todayKey, VISITS_KEEP_DAYS - 1);
  const pruned = pruneVisitDays(
    { [oldKey]: { total: 9, refs: {} }, [edgeKey]: { total: 1, refs: {} }, [todayKey]: { total: 1, refs: {} } },
    todayKey);
  assert.ok(!(oldKey in pruned), "保持の窓より前の日は落とす");
  assert.ok(edgeKey in pruned && todayKey in pruned, "窓の内側は残す");
}

// --- 3) ビーコンで数え、ビーコンだけでは書き込まない ---
const storage = new FakeStorage();
const store = newStore(storage);
for (const ref of ["www.threads.net", "", "t.co", "www.google.com"]) {
  const res = await store.fetch(visitRequest(ref));
  assert.equal(res.status, 204, "ビーコンは 204");
}
assert.equal(storage.putCalls, 0, "ビーコンだけではストレージへ書かない");
{
  const snap = store.visitsSnapshot();
  assert.equal(snap.days[todayKey].total, 4, "ビーコン4回分が今日の集計に入る");
  assert.deepEqual(snap.days[todayKey].refs, { threads: 1, direct: 1, x: 1, search: 1 },
    "流入元は大区分で数える");
}

// --- 4) persist に相乗りして保存され、再起動後も diag で戻る ---
await store.fetch(rtRequest());
const savedMeta = storage.map.get("meta");
assert.ok(savedMeta?.visits, "集計が meta に相乗り保存される");
assert.equal(savedMeta.visits.days[todayKey].total, 4, "保存された集計が一致する");
{
  const storedText = JSON.stringify([...storage.map.values()]);
  for (const raw of ["threads.net", "t.co", "google.com", "www.google"]) {
    assert.ok(!storedText.includes(raw), `生の流入元ホストは保存されない: ${raw}`);
  }
  const allowed = new Set(["direct", "self", "threads", "x", "instagram", "facebook", "line", "search", "other"]);
  for (const day of Object.values(savedMeta.visits.days)) {
    assert.deepEqual(Object.keys(day).sort(), ["refs", "total"], "日の記録は total と refs だけ");
    for (const bucket of Object.keys(day.refs)) assert.ok(allowed.has(bucket), `区分は固定集合内: ${bucket}`);
  }
}
const store2 = newStore(storage);
const diag = await (await store2.fetch(diagRequest())).json();
assert.equal(diag.visits.days[todayKey].total, 4, "再起動後も diag の visits で戻る");
assert.equal(diag.visits.days[todayKey].refs.threads, 1, "内訳も戻る");

// --- 5) 保持の窓は snapshot でも適用される ---
{
  const storeOld = newStore(new FakeStorage());
  const oldKey = trendDateKeyBefore(todayKey, VISITS_KEEP_DAYS + 10);
  storeOld.visitsBase = { [oldKey]: { total: 7, refs: { direct: 7 } }, [todayKey]: { total: 1, refs: { direct: 1 } } };
  const snap = storeOld.visitsSnapshot();
  assert.ok(!(oldKey in snap.days), "古い日は diag に出ない");
  assert.equal(snap.days[todayKey].total, 1, "今日の分は出る");
}

// --- 6) ストレージ障害でもビーコンと /api/rt は落ちない ---
{
  const broken = new FakeStorage();
  broken.failWrites = true;
  broken.failReads = true;
  const storeBroken = newStore(broken);
  const resVisit = await storeBroken.fetch(visitRequest("www.threads.net"));
  assert.equal(resVisit.status, 204, "ストレージ障害でもビーコンは 204");
  const resRt = await storeBroken.fetch(rtRequest());
  assert.equal(resRt.status, 200, "書き込み失敗でも /api/rt は 200");
}

// --- 7) 画面側ビーコン：セッションに1回だけ、ホスト名だけ送る ---
const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
const html = pageHtml + "\n" + scriptParts.join("\n");
function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}
function makeBeacon({ referrer, session, fetchImpl }) {
  return new Function(
    "document", "sessionStorage", "fetch",
    `${sliceFunction("sendVisitBeacon")}\nreturn sendVisitBeacon;`,
  )({ referrer }, session, fetchImpl);
}
function fakeSession() {
  const map = new Map();
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
  };
}
{
  const calls = [];
  const beacon = makeBeacon({
    referrer: "https://www.threads.net/@yuuya_tasima/post/12345",
    session: fakeSession(),
    fetchImpl: async (url, opts) => { calls.push({ url, opts }); return {}; },
  });
  beacon();
  beacon();
  assert.equal(calls.length, 1, "同一セッションでは1回だけ送る");
  assert.equal(calls[0].url, "/api/visit");
  assert.deepEqual(JSON.parse(calls[0].opts.body), { ref: "www.threads.net" },
    "送るのは流入元のホスト名だけ（パスや投稿IDは送らない）");
}
{
  const calls = [];
  const beacon = makeBeacon({
    referrer: "",
    session: fakeSession(),
    fetchImpl: async (url, opts) => { calls.push({ url, opts }); return {}; },
  });
  beacon();
  assert.deepEqual(JSON.parse(calls[0].opts.body), { ref: "" }, "直接アクセスは空で送る");
}
{
  const beacon = makeBeacon({
    referrer: "https://x.com/someone/status/1",
    session: fakeSession(),
    fetchImpl: async () => { throw new Error("offline"); },
  });
  beacon(); // 送信失敗でも例外にならない
  const beaconNoStorage = makeBeacon({
    referrer: "",
    session: { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } },
    fetchImpl: async () => { throw new Error("must not be called"); },
  });
  beaconNoStorage(); // sessionStorage が使えなくても例外にならない
}

console.log("test-visits: ok");
