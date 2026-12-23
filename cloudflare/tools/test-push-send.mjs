// src/worker.js の Web Push 定期送信（Cron）のテスト。
// - decideWatch / predictDepartureMs の送信判定（既定は10分以内で送る、
//   11分では送らない、購読ごとの leadMinutes、RT の遅れ・実時刻での推定）
// - PushStore.runNotifications の一巡（送信→再送しない→発車後の掃除）
// - VAPID 鍵未設定なら送信をスキップして落ちないこと
// - worker.scheduled が PushStore の /api/push/run を叩くこと
import assert from "node:assert/strict";
import worker, { PushStore, advanceDailyWatch, decideWatch, predictDailyMs, predictDepartureMs } from "../src/worker.js";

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
assert.equal(predictDepartureMs(rtWatch, { "sankobus:t1": { delay: 600, stops: {}, delayAt: NOW / 1000 } }),
  NOW + 25 * MIN, "便全体の遅れを予定に足す");
assert.equal(decideWatch(rtWatch, { "sankobus:t1": { delay: 600, stops: {}, delayAt: NOW / 1000 } }, NOW),
  "keep", "遅れで10分より先になれば送らない");
assert.equal(decideWatch(rtWatch, { "sankobus:t1": { delay: -600, stops: {}, delayAt: NOW / 1000 } }, NOW),
  "send", "早着で10分以内に入れば送る");
const eventTrips = { "sankobus:t1": { delay: 0, delayAt: NOW / 1000, stops: { "123": { dep: (NOW + 8 * MIN) / 1000, delay: 0 } } } };
assert.equal(predictDepartureMs(rtWatch, eventTrips), NOW + 8 * MIN, "停留所イベントの実時刻を優先する");
assert.equal(decideWatch(rtWatch, eventTrips, NOW), "send", "実時刻で10分以内なら送る");
const seqWatch = { ...rtWatch, rtSeq: 7 };
const firstPass = { delayAt: NOW / 1000, delay: 120, stops: { "123": { seq: 2, dep: (NOW + 8 * MIN) / 1000 } } };
assert.equal(predictDepartureMs(seqWatch, { "sankobus:t1": firstPass }, NOW),
  NOW + 17 * MIN, "別の停車順の予測を使わず便全体の遅れに戻す");
const seqTrips = { "sankobus:t1": { delay: 0, delayAt: NOW / 1000, stops: {}, sequence: { 7: { dep: (NOW + 3 * MIN) / 1000, stopId: "123" } } } };
assert.equal(predictDepartureMs(seqWatch, seqTrips), NOW + 3 * MIN, "停車順のイベントも使う");

// --- 古い予測は通知に使わない（レビュー第4弾・中4） ---
// 配信が止まって最後の予測（20分遅れ）だけが残っても、通知は時刻表の
// 予定で判定する。予測自体の更新時刻（delayAt）が画面と同じ物差し
// （180秒）を過ぎていたら、その便の遅れ・実時刻は使わない。
// feedAt が新しくても（車両位置の新しさで埋まっていても）delayAt が
// 古ければ使わない（レビュー第5弾・高1）。
const staleTrips = { "sankobus:t1": { delay: 1200, stops: {}, feedAt: NOW / 1000, delayAt: NOW / 1000 - 3600 } };
assert.equal(predictDepartureMs(rtWatch, staleTrips, NOW), NOW + 15 * MIN,
  "予測が古ければ遅れを使わず予定どおり");
const soonWatch = { name: "x", departAt: NOW + 5 * MIN, rtTrip: "sankobus:t1", rtStopId: "123" };
assert.equal(decideWatch(soonWatch, staleTrips, NOW), "send",
  "古い20分遅れに引きずられず、予定の5分先で送る");
const staleEventTrips = { "sankobus:t1": { delay: 0, delayAt: NOW / 1000 - 3600,
  stops: { "123": { dep: (NOW + 30 * MIN) / 1000, delay: 1200 } } } };
assert.equal(predictDepartureMs(rtWatch, staleEventTrips, NOW), NOW + 15 * MIN,
  "古い予測の停留所実時刻も使わない");
const freshTrips = { "sankobus:t1": { delay: 1200, stops: {}, delayAt: NOW / 1000 } };
assert.equal(predictDepartureMs(rtWatch, freshTrips, NOW), NOW + 35 * MIN,
  "新しい予測なら遅れを予定に足す");
// 遅れ予測に時刻が付いていない（delayAt 無し）場合は、feedAt が新しく
// ても予測を使わない（レビュー第5弾・高1：時刻不明の遅れが車両位置の
// 新しさで新鮮に見える問題）。
const untimedTrips = { "sankobus:t1": { delay: 1200, stops: {}, feedAt: NOW / 1000 } };
assert.equal(predictDepartureMs(rtWatch, untimedTrips, NOW), NOW + 15 * MIN,
  "時刻不明の遅れ予測は使わず予定どおり");
assert.equal(predictDailyMs(
  { kind: "daily", departAt: NOW + 5 * MIN, upcoming: [NOW + 5 * MIN], rtTrip: "sankobus:t1", rtStopId: "123" },
  staleTrips, NOW), NOW + 5 * MIN, "毎日購読でも古い予測は使わない");

// --- 日付違いの RT を当てない（翌日の便に今日の予測を使わない） ---
const DAY_MS = 24 * 3600 * 1000;
const nextDayWatch = { name: "x", departAt: NOW + DAY_MS + 5 * MIN, rtTrip: "sankobus:t1", rtStopId: "123" };
const todayEventTrips = { "sankobus:t1": { delay: 0, delayAt: NOW / 1000, stops: { "123": { dep: (NOW + 5 * MIN) / 1000, delay: 0 } } } };
assert.equal(predictDepartureMs(nextDayWatch, todayEventTrips), NOW + DAY_MS + 5 * MIN,
  "翌日の便には今日の RT 実時刻を使わず予定どおり");
assert.equal(decideWatch(nextDayWatch, todayEventTrips, NOW), "keep",
  "今日の便の予測では翌日の通知を送らない");
assert.equal(decideWatch(nextDayWatch, todayEventTrips, NOW + 10 * MIN), "keep",
  "今日の便が発車済みでも翌日の予約は消さない");

// --- 別日の遅れを当てない（レビュー第5弾・中6） ---
// NOW は 2027-01-15 17:00 JST。登録便の運行日は 20270115。
// 実時刻のない「20分遅れ」だけの予測でも、運行日が違えば使わない
// （従来は3時間窓の内側なので別日の遅れがそのまま効いていた）。
const datedWatch = { ...rtWatch, rtDate: "20270115" };
const otherDayTrips = { "sankobus:t1": { delay: 1200, stops: {}, delayAt: NOW / 1000, date: "20270114" } };
assert.equal(predictDepartureMs(datedWatch, otherDayTrips, NOW), NOW + 15 * MIN,
  "別日の遅れは登録便に当てない");
const sameDayTrips = { "sankobus:t1": { delay: 1200, stops: {}, delayAt: NOW / 1000, date: "20270115" } };
assert.equal(predictDepartureMs(datedWatch, sameDayTrips, NOW), NOW + 35 * MIN,
  "同じ運行日の遅れは使う");
// 深夜便：暦日は翌日（2027-01-16 01:30 JST 発車）でも運行日は前日。
// rtDate が無くても、発車エポックから運行日を復元して照合する。
const nightDepartAt = NOW + 510 * MIN; // 2027-01-16 01:30 JST
const nightWatch = { name: "x", departAt: nightDepartAt, rtTrip: "sankobus:t1", rtStopId: "123" };
const nightTrips = { "sankobus:t1": { delay: 1200, stops: {}, delayAt: nightDepartAt / 1000, date: "20270115" } };
assert.equal(predictDepartureMs(nightWatch, nightTrips, nightDepartAt), nightDepartAt + 20 * MIN,
  "深夜便は前日を運行日として照合する");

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
  store.now = () => NOW; // 登録の当日判定はテストの現在時刻で見る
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

  // --- 毎日購読: 先頭を消費して進み、尽きたら休眠する ---
  const DAY = 24 * 3600 * 1000;
  const dailyStorage = new FakeStorage();
  const dailyStore = new PushStore({ storage: dailyStorage }, env);
  const postDaily = body => dailyStore.fetch(new Request("https://x/api/push/subscribe", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }));
  const dailyWatch = () => [...dailyStorage.map.values()][0]?.stops[0];
  const upcoming = [NOW + 5 * MIN, NOW + DAY + 5 * MIN, NOW + 2 * DAY + 5 * MIN];

  // 空のリストは拒む。
  res = await postDaily({ subscription, stop: { name: "x", kind: "daily", upcoming: [] } });
  assert.equal(res.status, 400, "毎日の発車リストが空なら拒否");

  pushCalls = 0;
  res = await postDaily({ subscription, stop: {
    name: "保田窪本町", id: "sankobus:123", kind: "daily", upcoming, label: "熊本駅前行き",
  } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).testSent, true, "通常の登録では確認通知が送られる");
  assert.equal(pushCalls, 1);
  assert.equal(dailyWatch().departAt, upcoming[0], "先頭が次の対象になる");

  pushCalls = 0;
  result = await dailyStore.runNotifications(NOW);
  assert.equal(result.sent, 1, "1日目の10分前で送る");
  assert.equal(dailyWatch().sentAt, NOW, "送信済みが記録される");
  result = await dailyStore.runNotifications(NOW + MIN);
  assert.equal(result.sent, 0, "同じ発車では再送しない");
  result = await dailyStore.runNotifications(NOW + 6 * MIN);
  assert.deepEqual([result.sent, result.dropped], [0, 0], "発車後は送らず・消さず、先頭だけ進む");
  assert.equal(dailyWatch().departAt, upcoming[1], "2日目の発車が次の対象になる");
  assert.equal(dailyWatch().sentAt, undefined, "進んだら送信済み印は落ちる");
  assert.equal(dailyWatch().upcoming.length, 2, "過ぎたエポックは消費される");

  result = await dailyStore.runNotifications(upcoming[1] - 5 * MIN);
  assert.equal(result.sent, 1, "2日目も10分前で送る");
  result = await dailyStore.runNotifications(upcoming[2] + 6 * MIN);
  assert.deepEqual([result.sent, result.dropped], [0, 0], "最後の発車が過ぎても消さない");
  assert.equal(dailyStorage.map.size, 1, "休眠してもレコードは残る");
  assert.deepEqual(dailyWatch().upcoming, [], "リストが尽きて休眠する");
  assert.equal(dailyWatch().departAt, undefined, "休眠中は次の対象を持たない");
  result = await dailyStore.runNotifications(upcoming[2] + 7 * MIN);
  assert.equal(result.sent, 0, "休眠中は送らない");
  assert.equal(dailyStorage.map.size, 1, "休眠のまま残り続ける");

  // 再充填（silent）: 確認通知なしで新しいリストに差し替わり、目覚める。
  pushCalls = 0;
  const refilled = [NOW + 3 * DAY + 5 * MIN, NOW + 4 * DAY + 5 * MIN];
  res = await postDaily({ subscription, silent: true, stop: {
    name: "保田窪本町", id: "sankobus:123", kind: "daily", upcoming: refilled, label: "熊本駅前行き",
  } });
  assert.equal((await res.json()).testSent, false, "再充填では確認通知を送らない");
  assert.equal(pushCalls, 0, "再充填で push は飛ばない");
  assert.equal(dailyWatch().departAt, refilled[0], "再充填で次の対象が戻る");
  result = await dailyStore.runNotifications(refilled[0] - 5 * MIN);
  assert.equal(result.sent, 1, "再充填後はまた送る");

  // advanceDailyWatch / predictDailyMs の単体確認。
  const stale = { kind: "daily", upcoming: [NOW - MIN] };
  assert.equal(advanceDailyWatch(stale, null, NOW).state, "dormant", "全部過去なら休眠");
  const farHead = { kind: "daily", departAt: NOW + DAY, upcoming: [NOW + DAY], rtTrip: "sankobus:t1", rtStopId: "123" };
  assert.equal(predictDailyMs(farHead, eventTrips), NOW + DAY,
    "明日の発車に今日の RT 実時刻は適用しない");
  const nearHead = { kind: "daily", departAt: NOW + 15 * MIN, upcoming: [NOW + 15 * MIN], rtTrip: "sankobus:t1", rtStopId: "123" };
  assert.equal(predictDailyMs(nearHead, eventTrips), NOW + 8 * MIN, "今日の発車には RT 実時刻を適用する");

  // 「今日だけ」で翌日の便は登録できない（レビュー第5弾・中5）。
  const nextDayStorage = new FakeStorage();
  const nextDayStore = new PushStore({ storage: nextDayStorage }, env);
  nextDayStore.now = () => NOW;
  rtTrips["sankobus:t1"] = { delay: 0, delayAt: NOW / 1000, stops: { "123": { dep: (NOW + 5 * MIN) / 1000, delay: 0 } } };
  const nextDayRes = await nextDayStore.fetch(new Request("https://x/api/push/subscribe", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subscription, stop: {
      name: "保田窪本町", id: "sankobus:123", departAt: NOW + DAY + 5 * MIN,
      label: "熊本駅前行き", rtTrip: "sankobus:t1", rtStopId: "123",
    } }),
  }));
  assert.equal(nextDayRes.status, 400, "翌日の便の「今日だけ」登録は拒否される");
  assert.equal(nextDayStorage.map.size, 0, "拒否された登録は保存されない");
  // 規則より前に保存された翌日分の登録（旧クライアント由来）は、
  // 今日の RT で誤送信・誤掃除されない。当日の便で登録してから
  // 発車時刻だけ翌日にずらして再現する。
  await nextDayStore.fetch(new Request("https://x/api/push/subscribe", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subscription, stop: {
      name: "保田窪本町", id: "sankobus:123", departAt: NOW + 5 * MIN,
      label: "熊本駅前行き", rtTrip: "sankobus:t1", rtStopId: "123",
    } }),
  }));
  [...nextDayStorage.map.values()][0].stops[0].departAt = NOW + DAY + 5 * MIN;
  pushCalls = 0;
  result = await nextDayStore.runNotifications(NOW);
  assert.equal(result.sent, 0, "翌日の登録は今日の予測では送らない");
  result = await nextDayStore.runNotifications(NOW + 10 * MIN);
  assert.deepEqual([result.sent, result.dropped], [0, 0], "今日の便が過ぎても翌日の予約は消さない");
  assert.equal(nextDayStorage.map.size, 1, "翌日の予約が残る");
  delete rtTrips["sankobus:t1"];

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

  // 毎日×タイミング: leadMinutes=5 の毎日購読は、8分先では送らず
  // 5分内に入ってから送る（先頭の発車について）。
  await postDaily({ subscription, stop: {
    name: "保田窪本町", id: "sankobus:123", kind: "daily", leadMinutes: 5,
    upcoming: [NOW + 8 * MIN, NOW + DAY + 8 * MIN], label: "熊本駅前行き",
  } });
  assert.equal(dailyWatch().leadMinutes, 5, "毎日購読にも leadMinutes が保存される");
  pushCalls = 0;
  result = await dailyStore.runNotifications(NOW);
  assert.equal(result.sent, 0, "毎日×5分設定は8分先では送らない");
  result = await dailyStore.runNotifications(NOW + 3 * MIN);
  assert.equal(result.sent, 1, "毎日×5分設定は5分前に入ったら送る");

  // --- 再登録で送信済みの印を引き継ぐ（レビュー第4弾・中3） ---
  // 通知済みの当日の発車を先頭にしたまま、翌日以降の予定を補って
  // 送り直しても、同じ発車の通知は二度届かない。先頭が別の発車に
  // 変わる再登録では、印は引き継がない。
  const carryStorage = new FakeStorage();
  const carryStore = new PushStore({ storage: carryStorage }, env);
  const postCarry = body => carryStore.fetch(new Request("https://x/api/push/subscribe", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }));
  const carryWatch = () => [...carryStorage.map.values()][0]?.stops[0];
  await postCarry({ subscription, silent: true, stop: {
    name: "保田窪本町", id: "sankobus:123", kind: "daily",
    upcoming: [NOW + 5 * MIN, NOW + DAY + 5 * MIN], label: "熊本駅前行き",
  } });
  result = await carryStore.runNotifications(NOW);
  assert.equal(result.sent, 1, "引き継ぎ確認用：当日の発車を送る");
  assert.equal(carryWatch().sentAt, NOW);
  await postCarry({ subscription, silent: true, stop: {
    name: "保田窪本町", id: "sankobus:123", kind: "daily",
    upcoming: [NOW + 5 * MIN, NOW + DAY + 5 * MIN, NOW + 2 * DAY + 5 * MIN], label: "熊本駅前行き",
  } });
  assert.equal(carryWatch().sentAt, NOW, "先頭が同じ再登録では送信済みの印を引き継ぐ");
  assert.equal(carryWatch().upcoming.length, 3, "補われた予定は取り込まれる");
  result = await carryStore.runNotifications(NOW + MIN);
  assert.equal(result.sent, 0, "引き継いだ発車は再送しない");
  await postCarry({ subscription, silent: true, stop: {
    name: "保田窪本町", id: "sankobus:123", kind: "daily",
    upcoming: [NOW + DAY + 5 * MIN, NOW + 2 * DAY + 5 * MIN], label: "熊本駅前行き",
  } });
  assert.equal(carryWatch().sentAt, undefined, "先頭が変わる再登録では印を引き継がない");

  // 同じ端末からの再送は確認通知も重ねず、後から付け替えた予約も戻さない。
  const retryStorage = new FakeStorage();
  const retryStore = new PushStore({ storage: retryStorage }, env);
  const reserve = (requestId, name = "熊本駅前") => retryStore.subscribe({
    subscription, requestId, stop: { name, departAt: NOW + MIN },
  }, NOW);
  pushCalls = 0;
  await reserve("a");
  assert.equal((await (await reserve("a")).json()).stops, 1);
  await reserve("a", "別の停留所");
  assert.equal(pushCalls, 1);
  const reservations = () => [...retryStorage.map.values()][0].stops;
  assert.deepEqual(reservations().map(s => s.name), ["熊本駅前"]);
  await reserve("b");
  await reserve("a");
  assert.deepEqual(reservations().map(s => s.requestId), ["b"]);
  assert.equal(pushCalls, 2);

  // 登録確認・単発・毎日の各送信で、確定した404/410だけ購読ごと削除する。
  for (const kind of ["confirm", "once", "daily"]) {
    for (const status of [201, 404, 410, 503, null]) {
      const target = new FakeStorage();
      const sender = new PushStore({ storage: target }, env);
      globalThis.fetch = async () => {
        if (status === null) throw new Error("HTTP 410");
        return new Response(null, { status });
      };
      const stop = { name: "熊本駅前", departAt: NOW + MIN };
      if (kind === "daily") Object.assign(stop, { kind, upcoming: [stop.departAt] });
      const response = await sender.subscribe({ subscription, stop, silent: kind !== "confirm" }, NOW);
      const dead = status === 404 || status === 410;
      if (kind === "confirm") assert.equal(response.ok, !dead);
      else await sender.runNotifications(NOW);
      assert.equal(target.map.size, dead ? 0 : 1, kind + " " + status);
    }
  }

  // 鍵未設定の環境ではスキップして落ちない。
  const bareStorage = new FakeStorage();
  const bare = new PushStore({ storage: bareStorage }, {});
  bare.now = () => NOW;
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

console.log("test-push-send: OK（送信判定、leadMinutes、RT推定、古い予測を使わない、日付違いのRTを当てない、送信→再送なし→掃除、毎日購読の消費・休眠・再充填、再登録での送信済み印の引き継ぎ、毎日×タイミング、鍵未設定スキップ、Cron接続）");
