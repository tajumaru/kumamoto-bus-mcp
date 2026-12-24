// 監査第10弾「中」7件の回帰テスト。
import { strictElements } from "./strict-elements.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { HandoffStore, HANDOFF_EXPIRED_NOTICE_MS, PushStore } from "../src/worker.js";

const scripts = ["core", "detail", "home", "departures", "simple", "push", "stops"];
const [core, detail, home, departures, simple, push, stops] = await Promise.all(
  scripts.map(name => readFile(new URL(`../public/js/${name}.js`, import.meta.url), "utf8")),
);

function fn(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  return source.slice(source.slice(start - 6, start) === "async " ? start - 6 : start,
    source.indexOf("\n}\n", start) + 3);
}

function declaration(source, name) {
  const line = source.split("\n").find(line => line.startsWith(`const ${name} = `));
  assert.ok(line, name);
  return line + "\n";
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

class FakeStorage {
  map = new Map();
  alarmAt = null;
  async get(key) { return this.map.get(key); }
  async put(key, value) { this.map.set(key, value); }
  async list({ prefix } = {}) {
    return new Map([...this.map].filter(([key]) => !prefix || key.startsWith(prefix)));
  }
  async delete(keys) {
    const batch = Array.isArray(keys) ? keys : [keys];
    assert.ok(batch.length <= 128, `一括削除の上限超過: ${batch.length}`);
    for (const key of batch) this.map.delete(key);
  }
  async getAlarm() { return this.alarmAt; }
  async setAlarm(at) { this.alarmAt = at; }
  async deleteAlarm() { this.alarmAt = null; }
  async fire(store) {
    // 実行中のアラームは getAlarm からは見えない。
    this.alarmAt = null;
    await store.alarm();
  }
}

const postHandoff = (store, suffix, body) => store.fetch(new Request(`https://example.test/api/handoff${suffix}`, {
  method: "POST", body: JSON.stringify(body),
}));
const payload = { v: 1, dests: [{ name: "熊本市民病院", lat: 32.79, lon: 130.72 }] };

// 中1・2：上限を超える期限切れキーを発行時に掃除し、無操作時はアラームで掃除する。
{
  const storage = new FakeStorage();
  const store = new HandoffStore({ storage });
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    const expiredKeys = Array.from({ length: 129 }, (_, i) => `c:${String(i).padStart(4, "0")}`);
    for (const key of expiredKeys) await storage.put(key, { expiresAt: now - 1 });

    const res = await postHandoff(store, "", payload);
    assert.equal(res.status, 200);
    const { code, expiresAt } = await res.json();
    assert.deepEqual([...await storage.list({ prefix: "c:" })].map(([key]) => key), [`c:${code}`]);
    assert.equal(await storage.getAlarm(), expiresAt);

    const second = await postHandoff(store, "", payload);
    assert.equal(second.status, 200);
    const { code: usedCode } = await second.json();
    assert.equal((await postHandoff(store, "/claim", { code: usedCode })).status, 200);
    assert.equal(await storage.getAlarm(), expiresAt, "受け取り後も最も早い期限を維持する");

    await storage.put("x:expired", { expiresAt });
    now = expiresAt;
    await storage.fire(store);
    for (const key of [`c:${code}`, `u:${usedCode}`, "x:expired"]) {
      assert.equal(await storage.get(key), undefined, key);
    }
    const next = expiresAt + HANDOFF_EXPIRED_NOTICE_MS;
    assert.deepEqual(await storage.get(`x:${code}`), { expiresAt: next });
    assert.ok(await storage.get("rc:unknown"));
    assert.ok(await storage.get("ra:unknown"));
    assert.equal(await storage.getAlarm(), next);
    assert.equal((await postHandoff(store, "/claim", { code })).status, 410);

    now = next;
    assert.equal((await postHandoff(store, "/claim", { code })).status, 404);
    assert.equal(await storage.getAlarm(), null, "最後のレコードを claim が消したら解除する");
  } finally {
    Date.now = realNow;
  }
}

const generationGuard = fn(core, "makeGenerationGuard");

// 中3：同じバス停で便2を開いた後、便1の取得が終わっても何も描き直さない。
{
  const first = deferred();
  const calls = [];
  const makeDetail = new Function("first", "calls",
    generationGuard + declaration(detail, "showBusGuard") + fn(detail, "showBus") + `
    const simpleMode = false;
    const selection = {};
    const data = { routes: ["路線"], heads: ["行き先"] };
    let activeBus, routeRequest, itineraryReturn, mapBusIndex, vehicleLayer;
    const ensureTripsFor = ([index]) => index === 1 ? first.promise : null;
    const $ = () => ({ focus() {}, setAttribute() {} });
    const clearAlightAlarm = () => calls.push(["clear", activeBus.index]);
    const renderDepartures = () => calls.push(["render", activeBus.index]);
    const takeItineraryReturn = () => null;
    const ensureFareIndex = () => {};
    const renderDetailFare = () => {};
    const renderDetailTrend = () => {};
    const clearDetailRainRadar = () => {};
    const removeRoute = () => {};
    const updateDetails = () => {};
    const scrollRouteListToCurrent = () => {};
    const refreshRealtime = () => {};
    return { showBus, activeBus: () => activeBus };
    `);
  const api = makeDetail(first, calls);
  const bus1 = { index: 1, route: 0, head: 0 };
  const bus2 = { ...bus1, index: 2 };
  const older = api.showBus(bus1);
  await api.showBus(bus2);
  first.resolve(true);
  await older;
  assert.equal(api.activeBus(), bus2);
  assert.deepEqual(calls, [["clear", 2], ["render", 2]]);
}

// 中4：実際の戻るハンドラーで、開こうとしていた深夜便を無効にする。
{
  const pending = deferred();
  const start = simple.indexOf('$("simple-dep-back").addEventListener');
  assert.ok(start >= 0);
  const handler = simple.slice(start, simple.indexOf("\n});", start) + 4);
  const makeEvent = new Function("pending",
    generationGuard + declaration(home, "eventTripGuard") + declaration(detail, "showBusGuard") +
    declaration(core, "jst") + declaration(core, "daySeconds") +
    fn(home, "eventNowParts") + fn(departures, "serviceDay") +
    fn(home, "findEventBus") + fn(home, "openEventTrip") + `
    const data = { heads: ["行き先"] };
    const simpleMode = true;
    let selection, back;
    let simpleView = "home";
    const simpleOpenStop = stopName => { selection = { stopName }; simpleView = "departures"; };
    const simpleOpenBus = () => { simpleView = "details"; };
    const targetStopIds = () => [1];
    const ensureStopDepartures = () => pending.promise;
    const busesAtStop = (_id, _target, [day]) => [{ head: 0, scheduled: day.start + 1420 * 60 }];
    const renderSimpleViews = () => {};
    const window = { scrollTo() {} };
    const $ = () => ({ addEventListener(_type, cb) { back = cb; } });
    ` + handler + `return { openEventTrip, back, view: () => simpleView };`);
  const api = makeEvent(pending);
  const item = { stopName: "桜町バスターミナル", minutes: 1420, head: "行き先" };
  const opened = api.openEventTrip(item);
  assert.equal(api.view(), "departures");
  api.back();
  assert.equal(api.view(), "home");
  pending.resolve(true);
  await opened;
  assert.equal(api.view(), "home");
  await api.openEventTrip(item);
  assert.equal(api.view(), "details", "待機中に戻らなければ便を開く");
}

// 中5：初期表示と空欄のフォールバックから同じ既定名を作り、リンクで往復する。
{
  const dest = { name: "ヤマダデンキ Tecc LIFE SELECT 熊本春日店", lat: 32.79, lon: 130.68 };
  const makeFamily = new Function("dest", "strictElements",
    ["defaultFamilyLabel", "renderFamilyNames", "familyCollectLabels"].map(name => fn(simple, name)).join("") +
    ["SIMPLE_DESTS_MAX", "destLinkCompressedPrefix"].map(name => declaration(core, name)).join("") +
    ["encodeSettingsText", "decodeSettingsText", "bytesToBase64Url", "base64UrlToBytes",
      "pipeBytesThroughStream", "encodeDestLinkText", "decodeDestLinkText", "validateSimpleDest",
      "parseSimpleDests", "validateSimpleHomeStop", "buildDestPayload", "buildDestLinkUrl",
      "destLinkParts", "parseDestLinkDecoded"].map(name => fn(core, name)).join("") + `
    const familyPicked = [dest];
    const familyHomeStop = null;
    const location = { href: "https://example.test/" };
    const invalidateFamilyHandoff = () => {};
    const input = { setAttribute() {}, addEventListener() {} };
    const box = { append() {}, replaceChildren() {}, querySelectorAll() { return [input]; } };
    const $ = strictElements({ "family-names": box });
    const element = () => box;
    const document = { createElement() { return input; } };
    const renderFamilyBoard = () => box;
    return { $, renderFamilyNames, familyCollectLabels, input, buildDestLinkUrl, parseDestLinkDecoded };
    `);
  const api = makeFamily(dest, strictElements);
  assert.throws(() => api.$("unknown"), /未知のID: unknown/);
  api.renderFamilyNames();
  const label = api.input.value;
  assert.ok(label.length <= 30);
  assert.ok(label.endsWith("へ行く"));
  api.input.value = "";
  api.familyCollectLabels();
  assert.equal(dest.label, label);
  const url = await api.buildDestLinkUrl([dest]);
  assert.ok(url);
  const material = await api.parseDestLinkDecoded(new URL(url).hash.slice(3));
  assert.deepEqual(material.dests, [dest]);
}

// 中6：21件目で外れた予約だけを落とし、保持された端末側の情報は維持する。
{
  const store = new PushStore({ storage: new FakeStorage() }, {});
  const subscription = { endpoint: "https://push.example.test/test", keys: { p256dh: "test", auth: "test" } };
  const local = Array.from({ length: 21 }, (_, i) => ({
    name: "同じ名前", id: `stop-${i}`, kind: "daily", upcoming: [1],
  }));
  let result;
  for (const stop of local) {
    const response = await store.subscribe({ subscription, stop, silent: true });
    assert.equal(response.status, 200);
    result = await response.json();
  }
  assert.deepEqual([result.ok, result.testSent, result.stops], [true, false, 20]);
  assert.deepEqual(result.retainedStops, local.slice(1).map(({ name, id }) => ({ name, id })));
  const reconcile = new Function(fn(push, "samePushStop") + fn(push, "reconcilePushStops") +
    "return reconcilePushStops;")();
  assert.deepEqual(reconcile(local, result.retainedStops), local.slice(1));
  assert.deepEqual(reconcile(local, undefined), local, "旧 Worker の応答との互換");
  assert.equal(local.length, 21, "照合関数は入力を書き換えない");
}

// 中7：選択変更と測位の開始し直しを再現し、最新の成功だけが画面を開く。
{
  const callbacks = [];
  const calls = { settled: 0, scrolled: 0 };
  const makeLocate = new Function("callbacks", "calls",
    generationGuard + declaration(stops, "locateNearbyGuard") + fn(stops, "locateNearbyStops") + `
    const geoReady = true, ensureGeo = () => null;
    const stop = { id: 1, name: "バス停", lat: 32.79, lon: 130.68 };
    const data = { stops: [stop] };
    const stopsByName = new Map([[stop.name, [stop.id]]]);
    const distanceMeters = () => 0;
    const clearStatusError = () => {};
    const $ = () => ({ focus() {}, scrollIntoView() { calls.scrolled++; } });
    const navigator = { geolocation: { getCurrentPosition(ok) { callbacks.push(ok); } } };
    let selection;
    const selectStop = target => { selection = target; };
    return { selectStop, selected: () => selection,
      locate: () => locateNearbyStops(false, () => calls.settled++) };
    `);
  const api = makeLocate(callbacks, calls);
  const position = { coords: { latitude: 32.79, longitude: 130.68 } };
  const chosen = { stopName: "選んだバス停" };
  api.locate();
  api.selectStop(chosen);
  callbacks[0](position);
  assert.equal(api.selected(), chosen);
  assert.deepEqual(calls, { settled: 1, scrolled: 0 });

  api.locate();
  api.locate();
  callbacks[1](position);
  assert.equal(api.selected(), chosen);
  assert.deepEqual(calls, { settled: 2, scrolled: 0 });
  callbacks[2](position);
  assert.equal(api.selected().stopName, "現在地付近のバス停");
  assert.deepEqual(calls, { settled: 3, scrolled: 1 });
}

console.log("test-review10-mid: OK（監査第10弾・中7件）");
