// GTFS-RT デコーダーの単体テスト。
// ライブフィードには依存せず、コード内で組み立てた合成 protobuf ペイロードで
// decodeFeed / combineFeeds の読み取り結果を検証する（決定的に合否判定できる）。
import assert from "node:assert/strict";
import { combineFeeds, decodeFeed, mergeWithPrevious } from "../src/worker.js";

// --- 最小の protobuf エンコーダー ---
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
function fieldFloat(field, value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setFloat32(0, value, true);
  return [...tag(field, 5), ...bytes];
}
const msg = (...parts) => parts.flat();
const feedMessage = entity => msg(
  fieldBytes(1, msg(fieldString(1, "2.0"))), // FeedHeader.gtfs_realtime_version
  fieldBytes(2, entity), // FeedEntity
);

// --- 合成フィードの組み立て ---
const tripDescriptor = msg(
  fieldString(1, "TEST_TRIP_1"), // trip_id
  fieldString(3, "20261203"), // start_date
  fieldString(5, "TEST_ROUTE"), // route_id
);
const stopEvent = (delay, time) => msg(fieldVarint(1, delay), fieldVarint(2, time));

const tripsFeed = feedMessage(fieldBytes(3, msg( // FeedEntity.trip_update
  fieldBytes(1, tripDescriptor),
  fieldBytes(2, msg( // stop_time_update: seq 1, STOP_A
    fieldVarint(1, 1),
    fieldBytes(2, stopEvent(120, 1796200000)), // arrival
    fieldBytes(3, stopEvent(120, 1796200060)), // departure
    fieldString(4, "STOP_A"),
  )),
  fieldBytes(2, msg( // stop_time_update: seq 2, STOP_B（負の遅れ＝早着）
    fieldVarint(1, 2),
    fieldBytes(2, stopEvent(-60, 1796200600)),
    fieldString(4, "STOP_B"),
  )),
  fieldBytes(2, msg( // stop_time_update: seq 3, stop_id なし（sequence 側に入る）
    fieldVarint(1, 3),
    fieldBytes(3, stopEvent(30, 1796201200)),
  )),
  fieldVarint(5, 300), // TripUpdate.delay
)));

const vehiclesFeed = feedMessage(fieldBytes(4, msg( // FeedEntity.vehicle
  fieldBytes(1, tripDescriptor),
  fieldBytes(2, msg(fieldFloat(1, 32.8), fieldFloat(2, 130.7))), // position
  fieldVarint(3, 5), // current_stop_sequence
  fieldString(7, "STOP_C"), // stop_id
)));

const alertsFeed = feedMessage(fieldBytes(5, msg( // FeedEntity.alert
  fieldBytes(5, msg(fieldString(2, "TEST_ROUTE"))), // informed_entity.route_id
  fieldBytes(5, msg(fieldString(5, "STOP_A"))), // informed_entity.stop_id
  fieldBytes(5, msg(fieldBytes(4, msg( // informed_entity.trip（route_id は日付つき）
    fieldString(1, "TEST_TRIP_9"),
    fieldString(5, "TEST_ROUTE2_1_20261203"),
  )))),
  fieldBytes(10, msg(fieldBytes(1, msg(fieldString(1, "テスト見出し"))))), // header_text
  fieldBytes(11, msg(fieldBytes(1, msg(fieldString(1, "テスト本文"))))), // description_text
)));

// --- decodeFeed の検証 ---
const trips = decodeFeed(new Uint8Array(tripsFeed), "trips");
assert.equal(trips.length, 1, "便の件数");
assert.equal(trips[0].trip.id, "TEST_TRIP_1");
assert.equal(trips[0].trip.date, "20261203");
assert.equal(trips[0].trip.route, "TEST_ROUTE");
assert.equal(trips[0].delay, 300, "便全体の遅れ");
assert.equal(trips[0].stops.STOP_A.delay, 120, "STOP_A の遅れ");
assert.equal(trips[0].stops.STOP_A.arr, 1796200000);
assert.equal(trips[0].stops.STOP_A.dep, 1796200060);
assert.equal(trips[0].stops.STOP_B.delay, -60, "負の遅れ（早着）が符号つきで読める");
assert.equal(trips[0].sequence[3].delay, 30, "stop_id なしの更新は sequence 側に入る");
assert.equal(trips[0].sequence[3].dep, 1796201200);

const vehicles = decodeFeed(new Uint8Array(vehiclesFeed), "vehicles");
assert.equal(vehicles.length, 1, "車両の件数");
assert.equal(vehicles[0].trip.id, "TEST_TRIP_1");
assert.ok(Math.abs(vehicles[0].vehicle.lat - 32.8) < 1e-4, "緯度");
assert.ok(Math.abs(vehicles[0].vehicle.lon - 130.7) < 1e-4, "経度");
assert.equal(vehicles[0].vehicle.seq, 5, "車両の stop sequence");
assert.equal(vehicles[0].vehicle.stopId, "STOP_C", "車両の現在バス停");

const alerts = decodeFeed(new Uint8Array(alertsFeed), "alerts");
assert.equal(alerts.length, 1, "お知らせの件数");
assert.equal(alerts[0].header, "テスト見出し");
assert.equal(alerts[0].description, "テスト本文");
assert.deepEqual(alerts[0].routes, ["TEST_ROUTE", "TEST_ROUTE2_1_20261203"],
  "informed_entity の route_id（trip 経由も含む）が生のまま読める");
assert.deepEqual(alerts[0].stops, ["STOP_A"], "informed_entity の stop_id が読める");

// ヘッダーがない入力はエラーになる
assert.throws(() => decodeFeed(new Uint8Array(0), "trips"), /ヘッダーがありません/);
assert.throws(() => decodeFeed(new Uint8Array(tripsFeed), "unknown"), /種類が不明/);

// --- combineFeeds の検証（便・車両の統合とお知らせの重複除去） ---
const combined = combineFeeds([
  { slug: "testop", type: "trips", entries: trips },
  { slug: "testop", type: "vehicles", entries: vehicles },
  { slug: "testop", type: "alerts", entries: alerts },
  { slug: "testop", type: "alerts", entries: alerts }, // 同一お知らせは1件にまとまる
], 1700000000);
const merged = combined.trips["testop:TEST_TRIP_1"];
assert.ok(merged, "便が slug:trip_id で登録される");
assert.equal(merged.delay, 300);
assert.equal(merged.stops.STOP_A.delay, 120);
assert.equal(merged.vehicle.stopId, "STOP_C");
assert.equal(merged.date, "20261203");
assert.equal(merged.delayDate, "20261203");
assert.equal(merged.stops.STOP_A.depDelay, 120);
assert.equal(merged.stops.STOP_B.depDelay, null);
const undated = combineFeeds([
  { slug: "testop", type: "vehicles", entries: vehicles },
  { slug: "testop", type: "trips", entries: [{ ...trips[0], trip: { id: trips[0].trip.id } }] },
], 1700000000).trips["testop:TEST_TRIP_1"];
assert.equal(undated.date, "20261203");
assert.equal(undated.delayDate, null);
assert.equal(combined.alerts.length, 1, "お知らせの重複除去");
assert.deepEqual(combined.alerts[0].routes, ["testop:TEST_ROUTE", "testop:TEST_ROUTE2_1"],
  "route_id は slug 前置＋日付落ちで正規化される");
assert.deepEqual(combined.alerts[0].stops, ["testop:STOP_A"],
  "stop_id は slug 前置で data 側の ID と一致する形になる");
assert.equal(combined.generatedAt, 1700000000);
assert.equal(combined.feedAt, null, "ヘッダー時刻が無いフィードでは feedAt は null");
assert.equal(merged.delayAt, undefined, "時刻の無い遅れ予測には delayAt が付かない");
// ヘッダー時刻がある場合は、その最大値が feedAt（データ自体の時点）になる
trips.timestamp = 1700000100;
vehicles.timestamp = 1700000050;
const stamped = combineFeeds([
  { slug: "testop", type: "trips", entries: trips },
  { slug: "testop", type: "vehicles", entries: vehicles },
], 1700000200);
assert.equal(stamped.feedAt, 1700000100, "feedAt は全フィードのヘッダー時刻の最大");
assert.equal(stamped.trips["testop:TEST_TRIP_1"].delayAt, 1700000100,
  "delayAt は便フィードのヘッダー時刻が付く");
// 便フィードに時刻が無く車両だけ新しい場合、feedAt は車両の時刻で
// 埋まるが delayAt は付かない（遅れの鮮度を車両の新しさで測らない。
// レビュー第5弾・高1）。
trips.timestamp = null;
const vehicleOnly = combineFeeds([
  { slug: "testop", type: "trips", entries: trips },
  { slug: "testop", type: "vehicles", entries: vehicles },
], 1700000200);
assert.equal(vehicleOnly.trips["testop:TEST_TRIP_1"].feedAt, 1700000050,
  "feedAt は車両フィードの時刻で埋まる");
assert.equal(vehicleOnly.trips["testop:TEST_TRIP_1"].delayAt, undefined,
  "車両の時刻では delayAt は付かない");
trips.timestamp = 1700000100;

// 同じお知らせが別事業者から来たら、対象路線・バス停は合算される
const alertsOther = decodeFeed(new Uint8Array(feedMessage(fieldBytes(5, msg(
  fieldBytes(5, msg(fieldString(5, "STOP_Z"))),
  fieldBytes(10, msg(fieldBytes(1, msg(fieldString(1, "テスト見出し"))))),
  fieldBytes(11, msg(fieldBytes(1, msg(fieldString(1, "テスト本文"))))),
)))), "alerts");
const mergedAlerts = combineFeeds([
  { slug: "testop", type: "alerts", entries: alerts },
  { slug: "otherop", type: "alerts", entries: alertsOther },
], 1700000000);
assert.equal(mergedAlerts.alerts.length, 1, "同一お知らせは事業者をまたいでも1件");
assert.deepEqual(mergedAlerts.alerts[0].stops, ["testop:STOP_A", "otherop:STOP_Z"],
  "重複したお知らせの対象バス停は合算される");

// --- mergeWithPrevious：今回欠けた便は、最終確認から150秒以内なら前回分から残す ---
const mkTrips = (op, n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${op}:T${i}`, { delay: null, stops: {}, vehicle: null }]));
const prev = { trips: { ...mkTrips("sanko", 100), ...mkTrips("kuma", 50) }, alerts: [], generatedAt: 1000 };
// sanko が 100→60 に減った回（30秒後）：欠けた40便が前回分で戻る
const dropped = mergeWithPrevious({ trips: { ...mkTrips("sanko", 60), ...mkTrips("kuma", 50) }, alerts: [], generatedAt: 1030 }, prev);
assert.equal(Object.keys(dropped.trips).length, 150, "欠けた便は前回分で補完される");
assert.ok(dropped.trips["sanko:T99"], "欠けた便が前回分から戻る");
assert.equal(dropped.trips["sanko:T99"].lastSeen, 1000, "lastSeen は前回分の時刻を引き継ぐ");
// 200秒経っていたら補完しない（本当に終わった便を残さない）
const aged = mergeWithPrevious({ trips: { ...mkTrips("sanko", 60), ...mkTrips("kuma", 50) }, alerts: [], generatedAt: 1200 }, prev);
assert.equal(Object.keys(aged.trips).length, 110, "150秒を超えた便は補完しない");
// 今回ある便は今回分が優先される
const freshTrip = { delay: 60, stops: {}, vehicle: null };
const overridden = mergeWithPrevious({ trips: { "sanko:T0": freshTrip }, alerts: [], generatedAt: 1030 }, prev);
assert.equal(overridden.trips["sanko:T0"].delay, 60, "今回分が優先される");
// 前回分が無い場合はそのまま
assert.equal(mergeWithPrevious({ trips: mkTrips("sanko", 3), alerts: [], generatedAt: 2 }, null).trips["sanko:T0"] !== undefined, true);

console.log("test-decode: OK（合成フィードで delay・stop event・vehicle の stopId/seq・alert・統合を検証）");
