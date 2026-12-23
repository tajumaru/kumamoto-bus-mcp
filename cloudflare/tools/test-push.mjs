// src/worker.js の Web Push 土台のテスト。
// - encryptPayload の暗号文を、購読者側の秘密鍵で復号して往復を確認する
// - createVapidJwt の署名を公開鍵で検証する
// - PushStore の登録・解除（フェイク storage）と /api/push/key の応答
import assert from "node:assert/strict";
import worker, { PushStore, createVapidJwt, encryptPayload } from "../src/worker.js";

const b64url = bytes => Buffer.from(bytes).toString("base64url");
const fromB64url = value => new Uint8Array(Buffer.from(value, "base64url"));

async function hmac(keyBytes, data) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, data));
}

// --- encryptPayload の往復 ---
const uaKeys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits", "deriveKey"]);
const uaPublic = new Uint8Array(await crypto.subtle.exportKey("raw", uaKeys.publicKey));
const authSecret = crypto.getRandomValues(new Uint8Array(16));
const payload = JSON.stringify({ title: "テスト", body: "10分前です" });
const body = await encryptPayload(payload, b64url(uaPublic), b64url(authSecret));

const salt = body.subarray(0, 16);
assert.equal(new DataView(body.buffer, body.byteOffset).getUint32(16), 4096, "rs は 4096");
const keyLength = body[20];
const serverPublic = body.subarray(21, 21 + keyLength);
assert.equal(keyLength, 65, "サーバー公開鍵は65バイト");
const cipher = body.subarray(21 + keyLength);
const serverKey = await crypto.subtle.importKey("raw", serverPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: serverKey }, uaKeys.privateKey, 256));
const prkKey = await hmac(authSecret, shared);
const info = new Uint8Array([...new TextEncoder().encode("WebPush: info\0"), ...uaPublic, ...serverPublic]);
const ikm = await hmac(prkKey, new Uint8Array([...info, 1]));
const prk = await hmac(salt, ikm);
const cek = (await hmac(prk, new Uint8Array([...new TextEncoder().encode("Content-Encoding: aes128gcm\0"), 1]))).subarray(0, 16);
const nonce = (await hmac(prk, new Uint8Array([...new TextEncoder().encode("Content-Encoding: nonce\0"), 1]))).subarray(0, 12);
const aesKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["decrypt"]);
const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, aesKey, cipher));
assert.equal(plain.at(-1), 2, "末尾はレコード区切り 0x02");
assert.equal(new TextDecoder().decode(plain.subarray(0, -1)), payload, "復号した本文が一致する");

// --- createVapidJwt の署名検証 ---
const vapidKeys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const vapidPublic = new Uint8Array(await crypto.subtle.exportKey("raw", vapidKeys.publicKey));
const vapidJwk = await crypto.subtle.exportKey("jwk", vapidKeys.privateKey);
const env = {
  VAPID_PUBLIC_KEY: b64url(vapidPublic),
  VAPID_PRIVATE_KEY: vapidJwk.d,
  VAPID_SUBJECT: "mailto:test@example.jp",
};
const jwt = await createVapidJwt("https://push.example.jp/wpush/v2/abc", env);
const [head, claims, signature] = jwt.split(".");
const parsed = JSON.parse(Buffer.from(claims, "base64url").toString());
assert.equal(parsed.aud, "https://push.example.jp", "aud は push 先の origin");
assert.equal(parsed.sub, "mailto:test@example.jp");
assert.ok(parsed.exp > Date.now() / 1000, "exp は未来");
const verified = await crypto.subtle.verify(
  { name: "ECDSA", hash: "SHA-256" }, vapidKeys.publicKey,
  fromB64url(signature), new TextEncoder().encode(`${head}.${claims}`));
assert.ok(verified, "VAPID JWT の署名が公開鍵で検証できる");

// --- PushStore の登録・解除 ---
class FakeStorage {
  constructor() { this.map = new Map(); }
  async get(key) { return this.map.get(key); }
  async put(key, value) { this.map.set(key, value); }
  async delete(key) { this.map.delete(key); }
  async list({ prefix } = {}) {
    return new Map([...this.map].filter(([key]) => !prefix || key.startsWith(prefix)));
  }
}
const storage = new FakeStorage();
const store = new PushStore({ storage }, {}); // 鍵なし env: テスト送信はスキップされる
const subscription = {
  endpoint: "https://push.example.jp/wpush/v2/abc",
  keys: { p256dh: b64url(uaPublic), auth: b64url(authSecret) },
};
const post = body => store.fetch(new Request("https://x/api/push/subscribe", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
}));
const del = body => store.fetch(new Request("https://x/api/push/subscribe", {
  method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
}));

let res = await post({ subscription, stop: { name: "保田窪本町" } });
assert.equal(res.status, 200);
let json = await res.json();
assert.deepEqual([json.ok, json.testSent, json.stops], [true, false, 1], "鍵なしでは登録のみ・送信スキップ");

res = await post({ subscription, stop: { name: "保田窪本町" } });
json = await res.json();
assert.equal(json.stops, 1, "同じバス停の再登録は重複しない");
res = await post({ subscription, stop: { id: "sankobus:123" } });
json = await res.json();
assert.equal(json.stops, 2, "別のバス停は追加される");
res = await post({ subscription: { endpoint: "http://insecure.example.jp" }, stop: { name: "x" } });
assert.equal(res.status, 400, "https でない endpoint は拒否");

res = await del({ endpoint: subscription.endpoint, stop: { name: "保田窪本町" } });
json = await res.json();
assert.equal(json.stops, 1, "バス停単位で解除できる");
res = await del({ endpoint: subscription.endpoint });
json = await res.json();
assert.equal(json.stops, 0, "endpoint ごと解除するとレコードが消える");
assert.equal(storage.map.size, 0, "storage が空に戻る");

// --- leadMinutes の保存（選べる値だけ残し、不正な値は既定10分扱い） ---
res = await post({ subscription, stop: { name: "通知タイミング", leadMinutes: 15 } });
assert.equal(res.status, 200);
let record = [...storage.map.values()][0];
assert.equal(record.stops[0].leadMinutes, 15, "leadMinutes が保存される");
res = await post({ subscription, stop: { name: "通知タイミング", leadMinutes: 7 } });
record = [...storage.map.values()][0];
assert.equal(record.stops[0].leadMinutes, undefined, "不正な leadMinutes は保存しない");
res = await del({ endpoint: subscription.endpoint });
assert.equal(storage.map.size, 0, "後片付けで storage が空に戻る");

// --- /api/push/key ---
const assets = { fetch: () => new Response("asset") };
res = await worker.fetch(new Request("https://x/api/push/key"), { ASSETS: assets });
json = await res.json();
assert.deepEqual(json, { enabled: false, publicKey: null }, "鍵未設定なら無効を返す");
res = await worker.fetch(new Request("https://x/api/push/key"), { ASSETS: assets, ...env });
json = await res.json();
assert.deepEqual(json, { enabled: true, publicKey: env.VAPID_PUBLIC_KEY }, "鍵設定時は公開鍵を返す");

// --- 画面側：未登録ベルの再タップで設定パネルを閉じられる（監査第6弾・B3） ---
{
  const { readFile } = await import("node:fs/promises");
  const pushSource = await readFile(new URL("../public/js/push.js", import.meta.url), "utf8");
  const render = pushSource.slice(pushSource.indexOf("function renderPushAction"), pushSource.indexOf("async function togglePush"));
  function element(tag, text) {
    return {
      tag, text, children: [], classList: { add() {} }, setAttribute() {},
      append(...items) { this.children.push(...items); },
      addEventListener(event, handler) { this[event] = handler; },
    };
  }
  const actions = element("div");
  const env = {
    element, actions, button: text => element("button", text), pushPublicKey: true, pushRegistration: {},
    pushStops: [], pushOptionsFor: {}, pushStopOf: () => ({ name: "駅前" }), samePushStop: () => true,
    selection: {}, pruneExpiredPushStops() {}, pushKindChoice: "once", pushLeadOptions: [5], pushLeadMinutes: 5,
  };
  new Function(...Object.keys(env), "let pushNote; " + render + "renderPushAction(actions, true);")(...Object.values(env));
  const [choices, notice, confirmRow] = actions.children[0].children;
  const kind = choices.children[1];
  assert.equal(notice.hidden, true);
  kind.value = "daily";
  kind.change();
  assert.equal(notice.hidden, false);
  assert.match(notice.text, /通知先.*バス停名.*発車予定.*便の情報.*解除/);
  assert.equal(confirmRow.children[0].text, "設定する");
  kind.value = "once";
  kind.change();
  assert.equal(notice.hidden, true);
  assert.ok(pushSource.includes("else if (optionsOpen) { pushOptionsFor = null; renderDepartures(); }"),
    "パネルが開いている時のベルの再タップで閉じる分岐がない");
  assert.ok(pushSource.includes('setAttribute("aria-expanded", String(optionsOpen))'),
    "ベルの開閉状態（aria-expanded）が出ていない");
}

// --- 購読先が変わったら同じ予定でも全件再登録し、失敗・休眠分は端末に残す ---
{
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../public/js/push.js", import.meta.url), "utf8");
  const upcoming = [Date.UTC(2026, 0, 6)];
  let saved = JSON.stringify(["A", "B", "C"].map(name => ({
    name, kind: "daily", anchorId: name, trip: 1, minutes: 600, upcoming, routeName: "東線", headName: "駅前",
  })));
  const server = new PushStore({ storage: new FakeStorage() }, env);
  const timetable = { version: "v2", routes: ["東線"], heads: ["駅前"],
    times: { A: { g: [[600, 0, 0, 1]] }, B: { g: [[600, 0, 0, 1]] } } };
  const scheduled = [];
  async function refill(endpoint, failB = false) {
    const sent = [];
    const context = {
      localStorage: {
        getItem: key => key === "kumamoto-bus-push-stops" ? saved : null,
        setItem: (_, value) => { saved = value; },
      },
      fullLoaded: true, routeInfoReady: true, selection: null,
      ensureTimesForStops() {}, ensureRouteInfo() {},
      data: timetable,
      manager: { getSubscription: () => ({ endpoint, toJSON: () => ({ ...subscription, endpoint }) }) },
      schedule: anchor => { scheduled.push(anchor.trip); return upcoming; },
      fetch: async (_, options) => {
        const body = JSON.parse(options.body);
        sent.push(body.stop.name);
        if (failB && body.stop.name === "B") return new Response(null, { status: 503 });
        return server.subscribe(body);
      },
    };
    await new Function(...Object.keys(context), source + `
      pushRegistration = { pushManager: manager };
      dailyUpcoming = schedule;
      return refillDailyPush();
    `)(...Object.values(context));
    return sent;
  }
  const oldEndpoint = subscription.endpoint;
  const newEndpoint = oldEndpoint + "/new";
  assert.deepEqual(await refill(oldEndpoint), ["A", "B"], "同期先未記録の旧データも登録");
  assert.deepEqual(await refill(oldEndpoint), [], "同じ購読先・予定なら送らない");
  assert.deepEqual(await refill(newEndpoint, true), ["A", "B"], "購読先変更時は両方送る");
  assert.deepEqual(JSON.parse(saved).map(entry => entry.name), ["A", "B", "C"], "失敗・休眠分を保持");
  assert.deepEqual(await refill(newEndpoint), ["B"], "次回は失敗分だけ再送");
  assert.deepEqual(await refill(newEndpoint), []);

  const original = { ...JSON.parse(saved)[0], timetableVersion: "v1",
    rtTrip: "old", rtStopId: "old-stop", rtSeq: 2 };
  async function revised(overrides, trips) {
    scheduled.length = 0;
    saved = JSON.stringify([{ ...original, ...overrides }]);
    assert.deepEqual(await refill(newEndpoint), trips.length ? ["A"] : []);
    assert.deepEqual(scheduled, trips, "休眠中は予定を生成しない");
    const [entry] = JSON.parse(saved);
    assert.equal(Boolean(entry.stale), !trips.length);
    return entry;
  }
  await revised({ routeName: "西線" }, []);
  await revised({ headName: "空港" }, []);
  await revised({ timetableVersion: undefined, routeName: "西線" }, []);
  const matched = await revised({}, [1]);
  assert.equal(matched.timetableVersion, "v2");
  for (const key of ["rtTrip", "rtStopId", "rtSeq"]) assert.ok(!(key in matched));
  timetable.times.A.g.push([600, 0, 0, 2]);
  await revised({}, []);
  timetable.times.A.g.shift();
  assert.equal((await revised({}, [2])).trip, 2);
  saved = JSON.stringify([{ ...original, timetableVersion: "v2", trip: 2, routeName: "西線" }]);
  scheduled.length = 0;
  assert.deepEqual(await refill(newEndpoint), []);
  assert.deepEqual(scheduled, [2], "同じ版では便番号と発車分を優先");
  assert.equal(JSON.parse(saved)[0].rtTrip, "old");
}

// --- 定期送信と解除の競合（監査ラウンド7・A5） ---
// 定期送信の走査中に解除が届いても、書き戻しで購読が復活しない
// こと。再読込して差分だけを反映するため、送信の裏で消えた記録は
// 消えたままになる。通常時は送信済みの印が付き、記録は残る。
{
  const storage2 = new FakeStorage();
  const store2 = new PushStore({ storage: storage2 }, env);
  const now = Date.UTC(2026, 0, 5, 3, 0, 0); // 日本時間の昼
  const departAt = now + 5 * 60000;
  const realFetch = globalThis.fetch;
  try {
    await store2.subscribe({ subscription, silent: true, stop: { name: "競合テスト", departAt } }, now);
    assert.equal(storage2.map.size, 1, "前提：購読が1件ある");
    // 送信の裏で解除が届く状況を、送信 fetch の中で再現する。
    let interleaved = false;
    globalThis.fetch = async () => {
      if (!interleaved) {
        interleaved = true;
        await store2.unsubscribe({ endpoint: subscription.endpoint });
      }
      return new Response(null, { status: 201 });
    };
    const result = await store2.runNotifications(now);
    assert.equal(result.sent, 1, "送信自体は行われる");
    assert.equal(storage2.map.size, 0, "走査中に解除された購読は書き戻しで復活しない");

    // 一覧取得後、先の端末への送信中に次の端末へ新規登録する。
    const second = { ...subscription, endpoint: subscription.endpoint + "2" };
    const register = (subscription, name, time) =>
      store2.subscribe({ subscription, silent: true, stop: { name, departAt: time } }, now);
    await register(subscription, "送信中", departAt);
    await register(second, "期限切れ", now - 1);
    const list = storage2.list.bind(storage2);
    storage2.list = async options => structuredClone(await list(options));
    globalThis.fetch = async () => {
      await register(second, "追加", departAt);
      await register(subscription, "再登録", departAt);
      return new Response(null, { status: 410 });
    };
    await store2.runNotifications(now);
    const names = async sub => (await storage2.get(await store2.keyFor(sub.endpoint)))?.stops.map(s => s.name);
    assert.deepEqual(await names(second), ["追加"], "期限切れの掃除中に追加された通知を残す");
    assert.ok((await names(subscription))?.includes("再登録"), "古い送信の410で再登録を消さない");
    storage2.map.clear();

    // 通常時（競合なし）は送信済みの印が付いて記録が残る。
    await store2.subscribe({ subscription, silent: true, stop: { name: "競合テスト", departAt } }, now);
    globalThis.fetch = async () => new Response(null, { status: 201 });
    const result2 = await store2.runNotifications(now);
    assert.equal(result2.sent, 1, "通常時も送信される");
    const record2 = [...storage2.map.values()][0];
    assert.ok(record2?.stops[0]?.sentAt, "通常時は送信済みの印が付く");
  } finally {
    globalThis.fetch = realFetch;
  }
}

console.log("test-push: OK（暗号の往復、VAPID署名、PushStore登録/解除、leadMinutes保存、/api/push/key、定期送信と解除の競合）");
