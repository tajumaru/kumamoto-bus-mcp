// src/worker.js の Web Push 定期送信（Cron）のテスト。
// - decideWatch / predictDepartureMs の送信判定（既定は10分以内で送る、
//   11分では送らない、購読ごとの leadMinutes、RT の遅れ・実時刻での推定）
// - PushStore.runNotifications の一巡（送信→再送しない→発車後の掃除）
// - VAPID 鍵未設定なら送信をスキップして落ちないこと
// - worker.scheduled が PushStore の /api/push/run を叩くこと
import assert from "node:assert/strict";
import worker, { PushStore, decideWatch, predictDepartureMs } from "../src/worker.js";

const b64url = bytes => Buffer.from(bytes).toString("base64url");
const NOW = 1_800_000_000_000; // 固定した基準時刻（ミリ秒）
const MIN = 60 * 1000;

// --- decideWatch: 時刻表どおりの判定 ---
const watchAt = minutes => ({ name: "保田窪本町", departAt: NOW + minutes * MIN });
assert.equal(decideWatch(watchAt(10), null, NOW), "send", "ちょうど10分前は送る");
assert.equal(decideWatch(watchAt(9), null, NOW), "send", "10分以内は送る");
assert.equal(decideWatch(watchAt(11), null, NOW), "keep", "11分前では送らない");
assert.equal(decideWatch({ ...watchAt(5), sentAt: NOW - MIN }, null, NOW), "keep", "送信済みは再送しない");
assert.equal(decideWatch(watchAt(0), null, NOW + 1), "drop", "発車を過ぎたら掃除する");
assert.equal(decideWatch({ ...watchAt(5), sentAt: NOW - MIN }, null, NOW + 6 * MIN), "drop", "送信済みでも発車後は掃除する");
assert.equal(decideWatch({ name: "旧形式" }, null, NOW), "drop", "departAt の無い旧購読は掃除する");

// --- decideWatch: 購読ごとの leadMinutes ---
assert.equal(decideWatch({ ...watchAt(5), leadMinutes: 5 }, null, NOW), "send", "5分設定はちょうど5分前で送る");
assert.equal(decideWatch({ ...watchAt(6), leadMinutes: 5 }, null, NOW), "keep", "5分設定は6分前では送らない");
assert.equal(decideWatch({ ...watchAt(12), leadMinutes: 15 }, null, NOW), "send", "15分設定は12分前でも送る");
assert.equal(decideWatch({ ...watchAt(16), leadMinutes: 15 }, null, NOW), "keep", "15分設定は16分前では送らない");
assert.equal(decideWatch({ ...watchAt(9), leadMinutes: 7 }, null, NOW), "send", "不正な leadMinutes は既定10分で扱う（9分前は送る）");
assert.equal(decideWatch({ ...watchAt(11), leadMinutes: 7 }, null, NOW), "keep", "不正な leadMinutes は既定10分で扱う（11分前は送らない）");

// --- predictDepartureMs: RT での推定 ---
const rtWatch = { name: "x", departAt: NOW + 15 * MIN, rtTrip: "sankobus:t1", rtStopId: "123" };
assert.equal(predictDepartureMs(rtWatch, null), NOW + 15 * MIN, "RT が無ければ予定どおり");
assert.equal(predictDepartureMs(rtWatch, { "sankobus:t1": { delay: 600, stops: {} } }),
  NOW + 25 * MIN, "便全体の遅れを予定に足す");
assert.equal(decideWatch(rtWatch, { "sankobus:t1": { delay: 600, stops: {} } }, NOW),
  "keep", "遅れで10分より先になれば送らない");
assert.equal(decideWatch(rtWatch, { "sankobus:t1": { delay: -600, stops: {} } }, NOW),
  "send", "早着で10分以内に入れば送る");
const eventTrips = { "sankobus:t1": { delay: 0, stops: { "123": { dep: (NOW + 8 * MIN) / 1000, delay: 0 } } } };
assert.equal(predictDepartureMs(rtWatch, eventTrips), NOW + 8 * MIN, "停留所イベントの実時刻を優先する");
assert.equal(decideWatch(rtWatch, eventTrips, NOW), "send", "実時刻で10分以内なら送る");
const seqWatch = { ...rtWatch, rtSeq: 7 };
const seqTrips = { "sankobus:t1": { delay: 0, stops: {}, sequence: { 7: { dep: (NOW + 3 * MIN) / 1000, stopId: "123" } } } };
assert.equal(predictDepartureMs(seqWatch, seqTrips), NOW + 3 * MIN, "停車順のイベントも使う");

// --- runNotifications: 購読→送信→再送なし→掃除 ---
const vapidKeys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const vapidPublic = new Uint8Array(await crypto.subtle.exportKey("raw", vapidKeys.publicKey));
const vapidJwk = await crypto.subtle.exportKey("jwk", vapidKeys.privateKey);
const uaKeys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
const uaPublic = new Uint8Array(await crypto.subtle.exportKey("raw", uaKeys.publicKey));
const authSecret = crypto.getRandomValues(new Uint8Array(16));

class FakeStorage {
  constructor() { this.map = new Map(); }
  async get(key) { return this.map.get(key); }
  async put(key, value) { this.map.set(key, value); }
  async delete(key) { this.map.delete(key); }
  async list({ prefix }) { return new Map([...this.map].filter(([k]) => k.startsWith(prefix))); }
}

let pushCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async () => { pushCalls++; return new Response(null, { status: 201 }); };
try {
  const rtTrips = {};
  const env = {
    VAPID_PUBLIC_KEY: b64url(vapidPublic),
    VAPID_PRIVATE_KEY: vapidJwk.d,
    VAPID_SUBJECT: "mailto:test@example.jp",
    RT_STORE: { idFromName: () => "global", get: () => ({ fetch: async () => Response.json({ trips: rtTrips }) }) },
  };
  const storage = new FakeStorage();
  const store = new PushStore({ storage }, env);
  const subscription = {
    endpoint: "https://push.example.jp/wpush/v2/abc",
    keys: { p256dh: b64url(uaPublic), auth: b64url(authSecret) },
  };
  const post = body => store.fetch(new Request("https://x/api/push/subscribe", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }));

  // 5分後に発車するバスで購読（登録直後の確認通知が1通飛ぶ）。
  let res = await post({ subscription, stop: {
    name: "保田窪本町", id: "sankobus:123", departAt: NOW + 5 * MIN,
    label: "熊本駅前行き", rtTrip: "sankobus:t1", rtStopId: "123",
  } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).testSent, true, "鍵ありでは確認通知が送られる");
  assert.equal(pushCalls, 1, "確認通知は1通");

  pushCalls = 0;
  let result = await store.runNotifications(NOW);
  assert.deepEqual([result.sent, result.skipped], [1, false], "10分以内なので Cron が1通送る");
  assert.equal(pushCalls, 1);
  const record = [...storage.map.values()][0];
  assert.ok(record.stops[0].sentAt === NOW, "送信済みが記録される");

  result = await store.runNotifications(NOW + MIN);
  assert.equal(result.sent, 0, "送信済みは次の分でも再送しない");
  assert.equal(pushCalls, 1);

  result = await store.runNotifications(NOW + 6 * MIN);
  assert.equal(result.dropped, 1, "発車を過ぎた購読は掃除される");
  assert.equal(storage.map.size, 0, "レコードが消える");

  // 11分先のバスは送らず、10分内に入ってから送る。
  await post({ subscription, stop: { name: "保田窪本町", departAt: NOW + 11 * MIN, label: "熊本駅前行き" } });
  pushCalls = 0;
  result = await store.runNotifications(NOW);
  assert.equal(result.sent, 0, "11分先は送らない");
  result = await store.runNotifications(NOW + MIN);
  assert.equal(result.sent, 1, "10分前に入ったら送る");
  assert.equal(pushCalls, 1, "確認通知の分と合わせて数えない");

  // leadMinutes=5 の購読は、8分先では送らず5分内に入ってから送る。
  // （同じバス停名の再登録なので、前の対象は付け替えられる）
  await post({ subscription, stop: { name: "保田窪本町", departAt: NOW + 8 * MIN, label: "熊本駅前行き", leadMinutes: 5 } });
  const leadRecord = [...storage.map.values()][0];
  assert.equal(leadRecord.stops.at(-1).leadMinutes, 5, "leadMinutes がレコードに保存される");
  pushCalls = 0;
  result = await store.runNotifications(NOW);
  assert.equal(result.sent, 0, "5分設定は8分先では送らない");
  result = await store.runNotifications(NOW + 3 * MIN);
  assert.equal(result.sent, 1, "5分設定は5分前に入ったら送る");
  assert.equal(pushCalls, 1);

  // leadMinutes=15 の購読は、12分先でも送る。
  await post({ subscription, stop: { name: "保田窪本町", departAt: NOW + 12 * MIN, label: "熊本駅前行き", leadMinutes: 15 } });
  result = await store.runNotifications(NOW);
  assert.equal(result.sent, 1, "15分設定は12分先でも送る");

  // 鍵未設定の環境ではスキップして落ちない。
  const bareStorage = new FakeStorage();
  const bare = new PushStore({ storage: bareStorage }, {});
  await bare.fetch(new Request("https://x/api/push/subscribe", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subscription, stop: { name: "x", departAt: NOW + MIN } }),
  }));
  result = await bare.runNotifications(NOW);
  assert.deepEqual([result.sent, result.skipped], [0, true], "鍵未設定なら送信スキップ");
} finally {
  globalThis.fetch = realFetch;
}

// --- worker.scheduled が PushStore の実行経路を叩く ---
let runPath = null;
const scheduledEnv = {
  PUSH_STORE: {
    idFromName: () => "global",
    get: () => ({ fetch: async request => { runPath = new URL(request.url).pathname; return Response.json({}); } }),
  },
};
await worker.scheduled({}, scheduledEnv);
assert.equal(runPath, "/api/push/run", "Cron が PushStore の定期送信を呼ぶ");

console.log("test-push-send: OK（送信判定、leadMinutes、RT推定、送信→再送なし→掃除、鍵未設定スキップ、Cron接続）");
