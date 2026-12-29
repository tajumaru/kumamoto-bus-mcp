import { handleMcp } from "./mcp.mjs";
import { PredcheckStore } from "./predcheck-store.mjs";
export { PredcheckStore };
import { DelayRecordStore } from "./delay-record-store.mjs";
export { DelayRecordStore };
import { aggregateForecast, FORECAST_SLOTS, radarVehicles, aggregateDelayCells, aggregateUsualCells, USUAL_BANDS, USUAL_DAYS } from "./delay-map.mjs";

const decoder = new TextDecoder();
export const operators = ["kumabus", "toshibus", "sankobus", "dentetsu"];
export const feeds = { trips: "trip_update", vehicles: "vpos_update", alerts: "alrt_update" };

class Reader {
  constructor(bytes, start = 0, end = bytes.length, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)) {
    this.bytes = bytes;
    this.pos = start;
    this.end = end;
    this.view = view;
  }

  advance(size) {
    const start = this.pos;
    this.pos += size;
    if (this.pos > this.end) throw new Error("protobuf のデータが途中で終わりました");
    return start;
  }

  int() {
    let value = 0;
    let factor = 1;
    for (let i = 0; i < 10; i++, factor *= 128) {
      const byte = this.bytes[this.advance(1)];
      value += (byte & 127) * factor;
      if (byte < 128) return i < 7 ? value : NaN;
    }
    throw new Error("protobuf の整数が不正です");
  }

  signed() {
    // A negative int32 occupies ten bytes. Keep its low 32 bits.
    let value = 0;
    for (let i = 0; i < 10; i++) {
      const byte = this.bytes[this.advance(1)];
      if (i < 5) value |= (byte & 127) << (7 * i);
      if (byte < 128) return value;
    }
    throw new Error("protobuf の整数が不正です");
  }

  message() {
    const length = this.int();
    if (!Number.isSafeInteger(length)) throw new Error("protobuf の長さが不正です");
    const start = this.advance(length);
    return new Reader(this.bytes, start, this.pos, this.view);
  }

  string() {
    const part = this.message();
    return decoder.decode(this.bytes.subarray(part.pos, part.end));
  }

  float() {
    return this.view.getFloat32(this.advance(4), true);
  }

  read(handlers) {
    while (this.pos < this.end) {
      const tag = this.int();
      const handler = handlers[tag];
      if (handler) handler(this);
      else {
        switch (tag & 7) {
          case 0: this.int(); break;
          case 1: this.advance(8); break;
          case 2: this.message(); break;
          case 5: this.advance(4); break;
          default: throw new Error("protobuf のフィールド形式が不正です");
        }
      }
    }
  }
}

function tripDescriptor(reader) {
  const trip = {};
  reader.read({
    10: r => { trip.id = r.string(); },
    26: r => { trip.date = r.string(); },
    42: r => { trip.route = r.string(); },
  });
  return trip;
}

function stopEvent(reader) {
  const event = {};
  reader.read({
    8: r => { event.delay = r.signed(); },
    16: r => { event.time = r.int(); },
  });
  return event;
}

function tripUpdate(reader) {
  let trip;
  let delay = null;
  let at = null;
  const stops = Object.create(null);
  const sequence = Object.create(null);
  reader.read({
    10: r => { trip = tripDescriptor(r.message()); },
    // TripUpdate 自体の更新時刻（field 4）。遅れ予測の鮮度はこの時刻
    // （無ければフィードのヘッダー時刻）で測り、車両位置の時刻とは
    // 混ぜない（レビュー第5弾・高1）。
    32: r => { at = r.int(); },
    18: r => {
      let id, seq;
      let arrival = {}, departure = {};
      r.message().read({
        8: s => { seq = s.int(); },
        18: s => { arrival = stopEvent(s.message()); },
        26: s => { departure = stopEvent(s.message()); },
        34: s => { id = s.string(); },
      });
      const update = { arr: arrival.time ?? null, dep: departure.time ?? null,
        depDelay: departure.delay ?? null, delay: departure.delay ?? arrival.delay ?? null, seq };
      if (id && !Object.hasOwn(stops, id)) stops[id] = update;
      else if (seq !== undefined) sequence[seq] = { ...update, stopId: id };
    },
    40: r => { delay = r.signed(); },
  });
  return { trip, delay, stops, sequence, at };
}

function vehiclePosition(reader) {
  let trip;
  const vehicle = { lat: null, lon: null, stopId: null, seq: null };
  reader.read({
    10: r => { trip = tripDescriptor(r.message()); },
    18: r => r.message().read({
      13: p => { vehicle.lat = p.float(); },
      21: p => { vehicle.lon = p.float(); },
    }),
    24: r => { vehicle.seq = r.int(); },
    58: r => { vehicle.stopId = r.string(); },
  });
  return { trip, vehicle };
}

function translated(reader) {
  let translation;
  reader.read({ 10: r => {
    const entry = r.message();
    if (translation === undefined) {
      translation = "";
      entry.read({ 10: t => { translation = t.string(); } });
    }
  } });
  return translation ?? "";
}

function alertMessage(reader) {
  const alert = { header: "", description: "", routes: [], stops: [] };
  const routes = new Set();
  const stops = new Set();
  reader.read({
    // informed_entity: route_id (field 2) と stop_id (field 5) を拾い、
    // trip (field 4) があればその route_id も対象に含める。
    42: r => r.message().read({
      18: e => routes.add(e.string()),
      34: e => e.message().read({ 42: t => routes.add(t.string()) }),
      42: e => stops.add(e.string()),
    }),
    82: r => { alert.header = translated(r.message()); },
    90: r => { alert.description = translated(r.message()); },
  });
  alert.routes = [...routes];
  alert.stops = [...stops];
  return alert;
}

export function decodeFeed(input, type) {
  const result = [];
  const entity = {
    trips: { 26: r => result.push(tripUpdate(r.message())) },
    vehicles: { 34: r => result.push(vehiclePosition(r.message())) },
    alerts: { 42: r => result.push(alertMessage(r.message())) },
  }[type];
  if (!entity) throw new Error("フィードの種類が不明です");
  let header = false;
  let timestamp = null;
  new Reader(new Uint8Array(input)).read({
    10: r => {
      r.message().read({
        10: h => { header = Boolean(h.string()); },
        24: h => { timestamp = h.int(); },
      });
    },
    18: r => r.message().read(entity),
  });
  if (!header) throw new Error("GTFS-RT のヘッダーがありません");
  result.timestamp = timestamp;
  return result;
}

export async function loadFeed(slug, type, fetcher = fetch, budgetMs = 10000) {
  // The serving side has more than one copy of these files and they
  // are not equally fresh: the Worker can be handed a snapshot over
  // an hour old (running buses then look finished and lose their
  // realtime data) while another fetch gets the current one. The
  // feed header carries its own timestamp, so freshness is checkable:
  // retry while the snapshot is stale and keep the freshest copy.
  const url = `https://km.bus-vision.jp/realtime/${slug}_${feeds[type]}.bin?t=${Date.now()}`;
  const deadline = Date.now() + budgetMs;
  let lastError = new Error("Feed timeout");
  let best = null;
  async function readFeed(signal) {
    const response = await fetcher(url, {
      signal,
      headers: { "Cache-Control": "no-cache" },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return decodeFeed(await response.arrayBuffer(), type);
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const controller = new AbortController();
    let timer;
    // 本文の読み込みも含め、1回8秒、全試行で10秒まで待つ。
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error("Feed timeout"));
        controller.abort();
      }, Math.min(8000, remaining));
    });
    try {
      const entries = await Promise.race([readFeed(controller.signal), timeout]);
      if (!best || (entries.timestamp ?? 0) > (best.timestamp ?? 0)) best = entries;
      if (entries.timestamp && Date.now() / 1000 - entries.timestamp <= 120) return entries;
    } catch (error) {
      lastError = error;
      if (controller.signal.aborted && remaining <= 8000) break;
    } finally {
      clearTimeout(timer);
    }
  }
  if (best) return best;
  throw new Error(`${slug}/${feeds[type]}: ${lastError.message}`, { cause: lastError });
}

function alertKey(entry) {
  return `${(entry.header ?? "").trim()}\n${(entry.description ?? "").trim()}`;
}

// generatedAt はこのスナップショットを組み立てた時刻、feedAt は
// GTFS-RT ヘッダーの時刻のうち最新のもの（＝データ自体の時点）。
// 上流が古いスナップショットを返し続ける場合に generatedAt だけを
// 見ると「更新（0秒前）」と新しく見えてしまうため、feedAt を分けて
// 持ち、データの古さはこちらで判定する（isFeedStale）。
// feedAt は予測を持つフィード（便・車両）だけで測る。お知らせは
// 予測ではないので、その新しさで全体の時点を進めない。さらに便
// ごとに、その予測を出したフィードのヘッダー時刻を trip.feedAt
// として持つ。画面の鮮度判定は便ごとの時刻で行い、一社の古い
// 予測が他社の新着情報で延命されることはない（レビュー第4弾・高2）。
export function combineFeeds(results, generatedAt = Math.floor(Date.now() / 1000)) {
  const trips = Object.create(null);
  const alerts = [];
  const seenAlerts = new Map();
  let feedAt = null;
  for (const { slug, type, entries } of results) {
    const ts = entries?.timestamp;
    if (type !== "alerts" && Number.isFinite(ts) && ts > 0 && (feedAt === null || ts > feedAt)) feedAt = ts;
    if (type === "alerts") {
      for (const entry of entries) {
        const key = alertKey(entry);
        // route_id は末尾の日付あり・なしの揺れがあるので落として揃え、
        // 事業者 slug を前置して data 側の ID と突き合わせられる形にする
        // （バス停は data 側が "slug:stop_id" 形式なので同じ前置で一致する）。
        const routes = (entry.routes ?? []).map(id => `${slug}:${id.replace(/_\d{8}$/, "")}`);
        const stops = (entry.stops ?? []).map(id => `${slug}:${id}`);
        const existing = seenAlerts.get(key);
        if (existing) {
          // 同じお知らせが複数事業者から来たら、対象路線・バス停は合算する。
          existing.routes = [...new Set([...existing.routes, ...routes])];
          existing.stops = [...new Set([...existing.stops, ...stops])];
          continue;
        }
        const alert = { header: entry.header, description: entry.description,
          routes: [...new Set(routes)], stops: [...new Set(stops)] };
        seenAlerts.set(key, alert);
        alerts.push(alert);
      }
      continue;
    }
    for (const entry of entries) {
      if (!entry.trip?.id) continue;
      const id = `${slug}:${entry.trip.id}`;
      const trip = trips[id] ??= { delay: null, stops: {}, vehicle: null, date: entry.trip.date };
      trip.date ??= entry.trip.date;
      if (type === "trips") {
        // プラグインでは車両位置から補った日付を遅れの根拠にしない。
        trip.delayDate = entry.trip.date ?? null;
        trip.delay = entry.delay;
        trip.stops = entry.stops;
        if (Object.keys(entry.sequence).length) trip.sequence = entry.sequence;
        // 予測の更新時刻は、その予測を出したフィードのヘッダー時刻。
        if (Number.isFinite(ts) && ts > 0) trip.feedAt = ts;
        // 遅れ予測自体の更新時刻は別に持つ（TripUpdate の時刻、無ければ
        // 便フィードのヘッダー時刻）。車両位置の時刻で feedAt が埋まって
        // も、遅れの鮮度はこちらで測る。どちらからも時刻が取れない予測
        // は delayAt が付かず、画面・通知とも定刻に倒れる
        // （レビュー第5弾・高1）。
        const delayAt = entry.at ?? ts;
        if (Number.isFinite(delayAt) && delayAt > 0) trip.delayAt = delayAt;
      } else {
        const { lat, lon, seq } = entry.vehicle;
        const hasPosition = Number.isFinite(lat) && Number.isFinite(lon);
        if (!hasPosition && !Number.isFinite(seq)) continue;
        trip.vehicle = hasPosition ? entry.vehicle : { ...entry.vehicle, lat: null, lon: null };
        if (Number.isFinite(ts) && ts > 0) {
          trip.vehicleAt = ts;
          // 車両だけが届く便は、車両フィードの時刻を予測の時刻とする。
          trip.feedAt ??= ts;
        }
      }
    }
  }
  return { trips, alerts, generatedAt, feedAt };
}

// Buses flicker in and out of the source feeds: a vehicle that was
// present in one refresh can be missing from the next few, then come
// back. Without a grace period those buses vanish from the app (and
// silently fall back to timetable-only times). So trips missing from
// the fresh merge are carried over from the previous merge, stamped
// with when the feed last actually reported them (lastSeen), and only
// while that stamp is under 150 seconds old — a bus that really ended
// its run ages out instead of lingering.
// 1フィードの取得に失敗したとき、前回成功した取り込みをそのまま
// 使える上限（ミリ秒）。mergeWithPrevious の引き継ぎ上限（150秒）と
// 揃える。これを超えた失敗フィードの情報は新しい取り込みに混ぜず、
// 取得できたフィードの情報だけで組み立て直す。
const FEED_CARRY_MS = 150000;

export function mergeWithPrevious(fresh, previous) {
  if (!previous?.trips) return fresh;
  let trips = null;
  for (const [id, trip] of Object.entries(previous.trips)) {
    if (id in fresh.trips) continue;
    const lastSeen = trip.lastSeen ?? previous.generatedAt ?? 0;
    if (fresh.generatedAt - lastSeen > 150) continue;
    trips ??= { ...fresh.trips };
    trips[id] = { ...trip, lastSeen };
  }
  let alerts = null;
  if (previous.alerts?.length && fresh.generatedAt - previous.generatedAt <= 150) {
    const seen = new Set(fresh.alerts.map(alertKey));
    for (const alert of previous.alerts) {
      const key = alertKey(alert);
      if (seen.has(key)) continue;
      // 連続して欠けても、引き継ぐたびに期限を延ばさない。
      const lastSeen = alert.lastSeen ?? previous.generatedAt;
      if (fresh.generatedAt - lastSeen > 150) continue;
      alerts ??= [...fresh.alerts];
      alerts.push({ ...alert, lastSeen });
      seen.add(key);
    }
  }
  return trips || alerts ? { ...fresh, trips: trips ?? fresh.trips, alerts: alerts ?? fresh.alerts } : fresh;
}

// --- 遅れの傾向 ---
// 「この便はいつも◯分遅れがち」を出すための実績蓄積。スナップショット
// 更新のたびに、便ごとの遅れサンプルを日別バケットへ足していく。
// 蓄積はメモリ上だけで行い、ストレージへの保存は RtStore.persist()
// （最大5分に1回）に相乗りさせる。refresh のたびに書くと Durable
// Objects 無料枠の書き込み行数を使い切ってしまうため、ここでは
// 絶対に書かない。
// 蓄積キーは RT の便ID（"slug:tripId"）: フィードの trip_id は日付を
// 含まず、同じダイヤの便は毎日同じ ID で現れる（クライアント側も
// trip.date と分けて照合している）ので、日々繰り返し現れる単位になる。
// 記録はキー d:<便ID> に { days: { "YYYYMMDD": { sum, n } } } を持ち、
// 保持は直近 TREND_KEEP_DAYS 暦日だけ（記録時・集計時の両方で
// 窓を適用する）、キー総数は trendmeta の
// カウンタで TREND_MAX_KEYS 件までに抑える（肥大化防止）。
// 表示条件（観測 TREND_MIN_DAYS 日以上・平均遅れ TREND_MIN_DELAY_SEC
// 以上）を満たした便だけを /api/rt の応答に trends として混ぜる。
// データが貯まるまでは trends 自体が付かない＝画面には何も出ない。
// 蓄積途中の便は日数だけを trendProgress として混ぜ、詳細画面が
// 「記録中」と出す（発車カードには出さない）。
export const TREND_MIN_DAYS = 5;
export const TREND_MIN_DELAY_SEC = 180;
export const TREND_KEEP_DAYS = 14;
export const TREND_MAX_KEYS = 20000;

// 1便分の遅れサンプル（秒）。便全体の delay があればそれを、無ければ
// 停留所ごとの delay の中央値を使う（外れ値に引っ張られないため）。
export function tripDelaySample(trip) {
  if (Number.isFinite(trip?.delay)) return trip.delay;
  const delays = [];
  for (const stop of Object.values(trip?.stops ?? {})) {
    if (Number.isFinite(stop?.delay)) delays.push(stop.delay);
  }
  if (!delays.length) return null;
  delays.sort((a, b) => a - b);
  return delays[Math.floor(delays.length / 2)];
}

// JST の日付キー（"YYYYMMDD"）。便の service date が無い時の代替。
export function trendDateKey(epochSec) {
  return new Date((epochSec + 9 * 3600) * 1000).toISOString().slice(0, 10).replaceAll("-", "");
}

// 日付キー（"YYYYMMDD"）の days 日前のキーを返す。
export function trendDateKeyBefore(dateKey, days) {
  const base = Date.UTC(
    Number(dateKey.slice(0, 4)), Number(dateKey.slice(4, 6)) - 1, Number(dateKey.slice(6, 8)));
  const d = new Date(base - days * 86400000);
  const pad = value => String(value).padStart(2, "0");
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}

// 保持・集計の窓の開始キー: 基準日を含めて直近 TREND_KEEP_DAYS 暦日。
export function trendWindowStart(todayKey) {
  return trendDateKeyBefore(todayKey, TREND_KEEP_DAYS - 1);
}

// 記録に1日分のサンプルを足し、保持の窓から外れた古い日を落とす。
// 保持は「サンプルが取れた日数」ではなく暦日で切る（監査ラウンド6・
// A8）。運行しなくなった便は新しいサンプルが来ないため、件数ベースの
// 打ち切りでは古い観測がいつまでも残り、「遅れがち」として表示され
// 続けてしまう。今回のサンプルの日を基準に、窓より前の日を落とす。
export function recordDelay(record, dateKey, sampleSec) {
  const days = { ...(record?.days ?? {}) };
  const bucket = days[dateKey] ?? { sum: 0, n: 0 };
  days[dateKey] = { sum: bucket.sum + sampleSec, n: bucket.n + 1 };
  if (/^\d{8}$/.test(dateKey)) {
    const start = trendWindowStart(dateKey);
    for (const key of Object.keys(days)) if (key < start) delete days[key];
  }
  const keys = Object.keys(days).sort();
  while (keys.length > TREND_KEEP_DAYS) delete days[keys.shift()];
  return { days };
}

// 記録の要約: 観測日数と、全日通算の平均遅れ（秒）。
// todayKey を渡すと、直近 TREND_KEEP_DAYS 暦日より前の日は数えない
// （運行しなくなった便の古い観測が表示条件を通らないようにする）。
// 記録側の掃除（recordDelay）は新しいサンプルが来た時にしか走らない
// ため、集計側でも窓を適用するのが期限切れの本体。
export function summarizeTrend(record, todayKey) {
  const start = todayKey && /^\d{8}$/.test(todayKey) ? trendWindowStart(todayKey) : null;
  let sum = 0;
  let n = 0;
  let days = 0;
  for (const [key, bucket] of Object.entries(record?.days ?? {})) {
    if (start && key < start) continue;
    if (!bucket?.n) continue;
    days++;
    sum += bucket.sum;
    n += bucket.n;
  }
  if (!n) return null;
  return { days, avg: Math.round(sum / n) };
}

// 表示してよい傾向だけを返す（条件未満は null）。
export function trendForDisplay(record, todayKey) {
  const summary = summarizeTrend(record, todayKey);
  if (!summary || summary.days < TREND_MIN_DAYS || summary.avg < TREND_MIN_DELAY_SEC) return null;
  return summary;
}

// The merged realtime snapshot lives in a single Durable Object so
// every edge location serves the same data and the carry-over history
// actually persists. (With the per-location Cache API, each location
// had its own usually-cold cache: the previous merge was almost never
// there when a refresh ran, so buses flickered in and out depending on
// which location a request happened to land on.)
// Trips are stored one key each: a whole snapshot exceeds the
// per-value storage limit.

// /api/diag の usage に併記する Cloudflare 無料枠の1日上限。
export const USAGE_REQUESTS_LIMIT = 100000;
export const USAGE_ROWS_WRITTEN_LIMIT = 100000;

// --- 利用カウント ---
// 「1日に何人くらい使ったか」と「どこから来たか」だけを見る集計。
// 個人は絶対に追わない：記録するのは JST の日付ごとの起動回数と、
// 流入元ホストを大区分（下の classifyReferrerHost）に丸めた内訳だけ。
// IP アドレス・ユーザーエージェント・Cookie・指紋類は一切扱わない
// （クライアントが送るのも流入元のホスト名だけで、サーバーは区分に
// 変換してから数え、生のホスト名は保存しない）。
// 蓄積は usage と同じ二層（確定値 visitsBase＋メモリ上の増分
// visitsPending）で、保存は persist() の meta への相乗りだけ。
// ビーコン（/api/visit）のためだけの書き込みは作らない。
export const VISITS_KEEP_DAYS = 90;

// 流入元ホストを大区分へ丸める。返るのは固定の区分名だけ。
export function classifyReferrerHost(host) {
  const h = String(host ?? "").trim().toLowerCase();
  if (!h) return "direct";
  if (h === "norukuma.com" || h.endsWith(".norukuma.com")
    || h === "kumamoto-bus.tajumaru.workers.dev") return "self";
  if (h === "threads.net" || h.endsWith(".threads.net")) return "threads";
  if (h === "x.com" || h.endsWith(".x.com") || h === "t.co"
    || h === "twitter.com" || h.endsWith(".twitter.com")) return "x";
  if (h === "instagram.com" || h.endsWith(".instagram.com")) return "instagram";
  if (h === "facebook.com" || h.endsWith(".facebook.com")) return "facebook";
  if (h === "line.me" || h.endsWith(".line.me")) return "line";
  if (h.includes("google.") || h.endsWith("bing.com") || h.includes("yahoo.")
    || h.includes("duckduckgo") || h === "search.brave.com") return "search";
  return "other";
}

// 互換用の「直近7日の合計」の窓（今日を含む7暦日）。
export const VISITS_WEEK_DAYS = 7;

// 直近 VISITS_WEEK_DAYS 日の起動回数の合計。窓の中に記録が1日も
// 無ければ null を返す（画面には出さない。0や推定は出さない）。
export function visitsWeekTotal(days, todayKey) {
  const start = trendDateKeyBefore(todayKey, VISITS_WEEK_DAYS - 1);
  let total = 0;
  let seen = false;
  for (const [key, day] of Object.entries(days ?? {})) {
    if (!/^\d{8}$/.test(key) || key < start || key > todayKey || !day) continue;
    total += day.total ?? 0;
    seen = true;
  }
  return seen ? total : null;
}

// 保持の窓（直近 VISITS_KEEP_DAYS 暦日）より前の日を落とす。
export function pruneVisitDays(days, todayKey) {
  const start = trendDateKeyBefore(todayKey, VISITS_KEEP_DAYS - 1);
  const kept = {};
  for (const [key, day] of Object.entries(days ?? {})) {
    if (/^\d{8}$/.test(key) && key >= start && day) kept[key] = day;
  }
  return kept;
}

// 2つの日次集計（確定値と増分など）を合算する。
export function mergeVisitDays(a, b) {
  const merged = {};
  for (const source of [a, b]) {
    for (const [key, day] of Object.entries(source ?? {})) {
      if (!day) continue;
      const target = merged[key] ?? (merged[key] = { total: 0, refs: {} });
      target.total += day.total ?? 0;
      for (const [bucket, n] of Object.entries(day.refs ?? {})) {
        target.refs[bucket] = (target.refs[bucket] ?? 0) + n;
      }
    }
  }
  return merged;
}

// フィード自体の古さの判定。loadFeed が「新鮮」とみなす上限（120秒）を、
// 全フィードのヘッダー時刻の最新（feedAt）から測った年齢が超えていたら、
// 取り込み自体は成功していても上流が古いスナップショットを返し続けて
// いるとみなす。ヘッダー時刻が無い場合は判定できないので古いとはしない。
function isFeedStale(data) {
  return Boolean(data?.feedAt) && Date.now() / 1000 - data.feedAt > 120;
}

// 永続化の差分判定に使う便の「変わらない部分」の JSON。lastSeen・
// feedAt・delayAt・vehicleAt は取り込みのたびに進み、vehicle は走行中ほぼ毎回
// 動くため、これらだけが変わった便を毎回書き直すと書き込み行数の
// 大半が中身の変わらない便で埋まる（2026-12-06 の実測では、5分間隔
// の2スナップショット間で変化した便の約1/4が時刻と車両位置だけの
// 変化だった）。保存済みスナップショットは復旧用の控えで、時刻と
// 車両位置は控えの時点のもので十分に整合する（復元後の鮮度判定は
// 従来どおり delayAt 等を見るが、保存自体が最大5分に1回なので
// 実用上の差は無い）。中身（delay・stops・sequence・date）が変わった
// 便は、その時点の全体（時刻・車両込み）を従来どおり保存する。
// persist() の差分判定と load() の控え再構築で同じ形を使うこと。
export function persistedTripForm(trip) {
  if (!trip || typeof trip !== "object") return JSON.stringify(trip);
  const { lastSeen, feedAt, delayAt, vehicleAt, vehicle, ...rest } = trip;
  return JSON.stringify(rest);
}

// 遅れ傾向の保存間隔。傾向は14日分の統計で、サンプル自体は
// refresh のたびにメモリ上で積み上がる。保存まで毎回（最大5分に
// 1回の persist ごと）全件書き直すと、便本体と同規模の書き込みが
// もう一式発生する。保存を約1時間に1回へ間引いても、失われ得る
// のは実体が入れ替わった時の最大1時間分のサンプルだけで、表示
// （観測日数と平均遅れ）への影響は誤差の範囲に収まる。
export const TREND_PERSIST_INTERVAL_MS = 55 * 60 * 1000;

export class RtStore {
  constructor(state, env) {
    this.state = state;
    this.assets = env?.ASSETS;
    this.sankoTimetable = null;
    this.data = null;
    this.loading = null;
    // 永続化の節約（Durable Objects 無料枠の書き込み行数対策）：
    // 全便を20秒ごとに書き直すと1日の上限を使い切ってしまうため、
    // 保存は最大5分に1回・変わった便だけに絞る。通常の応答は
    // メモリ上の this.data から返すので、保存が失敗しても
    // （上限到達など）表示は止めない。
    this.persistedJson = null;
    // 段階保存の未昇格分（監査ラウンド7・A8）。確定済みだが、まだ
    // 段階キー（n:）から本キー（t:）へ移し終わっていない便と、
    // 確定後に消す便の ID。load() が meta から戻し、persist() の
    // 昇格で片付ける。
    this.stagedIds = [];
    this.deletedIds = [];
    this.lastPersistAt = 0;
    this.lastError = null;
    this.lastErrorAt = null;
    this.lastSuccessAt = null;
    // 遅れ傾向はメモリ上で蓄積し、保存は persist() に相乗りさせる。
    // trendDirty は「前回の保存から変わった記録」の便IDの集合。
    this.trends = new Map();
    this.trendCount = null;
    this.trendDirty = new Set();
    this.trendMetaDirty = false;
    // 傾向を最後に保存した時刻。TREND_PERSIST_INTERVAL_MS に1回だけ
    // 保存する（trendDirty は保存するまで貯め続ける）。実体の
    // 生まれ変わり直後は 0 なので、最初の persist で必ず保存する。
    this.lastTrendPersistAt = 0;
    // 今日の利用量（/api/rt の応答回数と、persist() が書いた行数）。
    // 最後に保存できた確定値（usageBase）と、確定以降にメモリ上で
    // 数えた応答回数の増分（usagePending）を分けて持つ。実体が
    // 入れ替わっても確定値は meta から戻るので、日次の累計として
    // 積み上がる。失われ得るのは最後の persist 以降に数えた増分
    // だけで、誤差は最大でも persist 1区間（5分）分の応答回数に
    // 収まる（rowsWritten は確定した put の分まで正確）。
    // 保存は persist() の meta への相乗りだけで、利用量のため
    // だけの書き込みは作らない。
    this.usageBase = null;
    this.usagePending = 0;
    // 利用カウント（日次集計＋流入元の大区分）。usage と同じく、
    // 確定値（visitsBase、persist の meta に相乗り保存）と、確定以降に
    // メモリ上で数えた増分（visitsPending、日付キー→集計）に分けて
    // 持つ。失われ得るのは最後の persist 以降の増分だけで、誤差は
    // 最大でも persist 1区間（5分）分に収まる。
    this.visitsBase = null;
    this.visitsPending = {};
    // フィードごとの前回成功した取り込み（"slug:type" -> {entries, at}）。
    // 一部の取得が失敗したとき、期限内のものだけ差し戻して使う。
    // メモリ上だけに持ち、保存はしない（再起動直後は空でよい:
    // 保存済みスナップショットと mergeWithPrevious がつなぐ）。
    this.feedCache = new Map();
  }

  // 今日（UTC＝無料枠のリセット境界）の利用量。確定値と増分の
  // 合計を返す。日付が変わっていたらどちらも 0 から数え直す。
  usageToday() {
    const date = new Date().toISOString().slice(0, 10);
    if (!this.usageBase || this.usageBase.date !== date) {
      this.usageBase = { date, rtRequests: 0, rowsWritten: 0 };
      this.usagePending = 0;
    }
    return {
      date,
      rtRequests: this.usageBase.rtRequests + this.usagePending,
      rowsWritten: this.usageBase.rowsWritten,
    };
  }

  // /api/rt の応答を1回分、増分として数える。確定は persist() が
  // meta へ相乗り保存する時に行う（ここでは書き込みをしない）。
  countRtRequest() {
    this.usageToday();
    this.usagePending++;
  }

  // /api/diag に載せる形（無料枠の上限を併記）。
  usageSnapshot() {
    const usage = this.usageToday();
    return {
      date: usage.date,
      rtRequests: usage.rtRequests,
      rowsWritten: usage.rowsWritten,
      requestsLimit: USAGE_REQUESTS_LIMIT,
      rowsWrittenLimit: USAGE_ROWS_WRITTEN_LIMIT,
    };
  }

  // 利用カウントの「今日」は JST（利用者の1日）。usage の UTC
  // （無料枠のリセット境界）とは役割が違うので、こちらは傾向の
  // 日付キーと同じ JST で数える。
  visitTodayKey() {
    return trendDateKey(Math.floor(Date.now() / 1000));
  }

  // ビーコン1回分を増分として数える。ここでは書き込みをしない
  // （確定は persist() が meta へ相乗り保存する時に行う）。
  countVisit(bucket) {
    const key = this.visitTodayKey();
    const day = this.visitsPending[key] ?? (this.visitsPending[key] = { total: 0, refs: {} });
    day.total++;
    day.refs[bucket] = (day.refs[bucket] ?? 0) + 1;
  }

  // /api/diag に載せる形。確定値と増分を合算し、保持の窓を適用して
  // 新しい日付順に返す。
  visitsSnapshot() {
    const merged = pruneVisitDays(
      mergeVisitDays(this.visitsBase, this.visitsPending), this.visitTodayKey());
    const days = {};
    for (const key of Object.keys(merged).sort().reverse()) days[key] = merged[key];
    return { days };
  }

  // /api/visits 用に、同じ日付キーと集計から当日分と互換用の週合計を返す。
  visitsTotals() {
    const todayKey = this.visitTodayKey();
    const days = mergeVisitDays(this.visitsBase, this.visitsPending);
    return { week: visitsWeekTotal(days, todayKey), today: days[todayKey]?.total ?? null };
  }

  noteError(error) {
    this.lastError = String(error?.message ?? error);
    this.lastErrorAt = Date.now();
  }

  // 遅れ傾向の記録（無ければ null）を、メモリキャッシュ越しに読む。
  async trendRecord(id) {
    if (this.trends.has(id)) return this.trends.get(id);
    const record = (await this.state.storage.get(`d:${id}`)) ?? null;
    this.trends.set(id, record);
    return record;
  }

  async trendCountTotal() {
    if (this.trendCount == null) {
      this.trendCount = (await this.state.storage.get("trendmeta"))?.count ?? 0;
    }
    return this.trendCount;
  }

  // 新鮮なスナップショットの各便から遅れサンプルを取り、日別バケット
  // へ蓄積する。更新はメモリ上だけで、ストレージへは書かない（保存は
  // persist() が最大5分に1回まとめて行う）。サンプルの無い便は記録
  // しない。新規キーは上限まで。
  async recordTrends(fresh) {
    try {
      for (const [id, trip] of Object.entries(fresh.trips)) {
        const sample = tripDelaySample(trip);
        if (sample == null) continue;
        const dateKey = /^\d{8}$/.test(trip.date ?? "") ? trip.date : trendDateKey(fresh.generatedAt);
        let record = await this.trendRecord(id);
        if (!record) {
          if (await this.trendCountTotal() >= TREND_MAX_KEYS) continue;
          this.trendCount++;
          this.trendMetaDirty = true;
          record = { days: {} };
        }
        this.trends.set(id, recordDelay(record, dateKey, sample));
        this.trendDirty.add(id);
      }
    } catch (error) {
      // 傾向の蓄積で取り込みや応答自体を落とさない。
      this.noteError(error);
    }
  }

  // /api/rt の応答に、表示条件を満たした便の傾向だけを trends として
  // 混ぜる（?trips= で要求された便だけを引く）。蓄積途中（観測
  // 1〜TREND_MIN_DAYS-1 日）の便は日数だけを trendProgress として
  // 混ぜる。詳細画面が「記録中」と出すためで、表示条件（閾値）は
  // trends 側と変えていない。記録の無い便には何も付けない。
  async withTrends(data, url) {
    const body = await filterData(data, url, () => this.sankoTimetableIds(url));
    const wanted = url.searchParams.get("trips");
    if (!wanted) return body;
    const trends = {};
    const trendProgress = {};
    // 傾向の期限は、返すスナップショットの日付を「今日」として測る
    // （運行しなくなった便の古い観測を期限切れにするため）。
    const todayKey = trendDateKey(data.generatedAt ?? Math.floor(Date.now() / 1000));
    // public/js/realtime.js の refreshRealtime の batchSize と同じ上限。
    for (const id of wanted.split(",").filter(Boolean).slice(0, 300)) {
      const record = await this.trendRecord(id);
      const display = trendForDisplay(record, todayKey);
      if (display) {
        trends[id] = display;
        continue;
      }
      const summary = summarizeTrend(record, todayKey);
      if (summary && summary.days < TREND_MIN_DAYS) {
        trendProgress[id] = { days: summary.days };
      }
    }
    if (Object.keys(trends).length) body.trends = trends;
    if (Object.keys(trendProgress).length) body.trendProgress = trendProgress;
    return body;
  }

  async sankoTimetableIds(url) {
    if (!this.assets) return null;
    const pending = this.sankoTimetable ??= (async () => {
      const response = await this.assets.fetch(new Request(new URL("/trip-map.json", url)));
      if (!response.ok) throw new Error(`trip-map.json: HTTP ${response.status}`);
      const map = await response.json();
      const rows = Array.isArray(map) ? map : map.entries;
      return uniqueSankoIds(rows.flatMap(row => row.map(([id]) => id)));
    })();
    try {
      return await pending;
    } catch {
      // 対応表が読めない間は完全一致だけで返し、次の要求で再試行する。
      if (this.sankoTimetable === pending) this.sankoTimetable = null;
      return null;
    }
  }

  async load() {
    if (this.data) return this.data;
    try {
      const meta = await this.state.storage.get("meta");
      if (!meta) return null;
      // 利用量は meta の確定値を usageBase として戻す。増分
      // （usagePending）とは別に持つので、load() より前に数えた
      // 増分が上書きで消えることはない（旧実装は this.usage を
      // 丸ごと差し替えていたため、実体の入れ替わり直後の増分が
      // 消えていた）。日付が今日でない確定値は引き継がず、今日の
      // 0 を base にする（今日すでに数えた増分はそのまま残す）。
      if (meta.usage) {
        const date = new Date().toISOString().slice(0, 10);
        this.usageBase = meta.usage.date === date
          ? { date, rtRequests: meta.usage.rtRequests ?? 0, rowsWritten: meta.usage.rowsWritten ?? 0 }
          : { date, rtRequests: 0, rowsWritten: 0 };
      }
      // 利用カウントも meta の確定値を visitsBase として戻す（増分
      // visitsPending とは別に持つので、load() より前に数えた増分が
      // 上書きで消えることはない）。保持の窓はここでも適用する。
      this.visitsBase = pruneVisitDays(meta.visits?.days, this.visitTodayKey());
      const entries = await this.state.storage.list({ prefix: "t:" });
      const trips = {};
      const persisted = new Map();
      for (const [key, trip] of entries) {
        // 確定印（meta の generatedAt）より新しい lastSeen の便は、
        // 確定できなかった保存が途中まで書いたもの（監査ラウンド6・
        // A7）。確定済みスナップショットの一部ではないので復元せず、
        // 前回の確定分だけを正とする。確定済みの便は lastSeen が
        // generatedAt 以下である（取り込み時に lastSeen = その
        // スナップショットの generatedAt、引き継いだ便はそれ以前）。
        if (Number.isFinite(trip?.lastSeen) && Number.isFinite(meta.generatedAt)
          && trip.lastSeen > meta.generatedAt) continue;
        trips[key.slice(2)] = trip;
        persisted.set(key.slice(2), persistedTripForm(trip));
      }
      // 段階保存の重ね合わせ（監査ラウンド7・A8）。確定済みの便は
      // まず段階キー（n:）に書かれ、meta の stagedTrips がその一覧を
      // 持つ。昇格（n:→t:）が終わる前に実体が入れ替わっても、
      // ここで重ねれば確定済みスナップショットがそのまま戻る。
      // 一覧に無い段階キーは未確定の残骸として読まない。削除予定
      // （deletedTrips）の便は、実削除が済んでいなくても戻さない。
      const deletedIds = new Set(Array.isArray(meta.deletedTrips) ? meta.deletedTrips : []);
      for (const id of deletedIds) {
        delete trips[id];
        persisted.delete(id);
      }
      const stagedIds = Array.isArray(meta.stagedTrips) ? meta.stagedTrips : [];
      if (stagedIds.length) {
        const stagedSet = new Set(stagedIds);
        const stagedEntries = await this.state.storage.list({ prefix: "n:" });
        for (const [key, trip] of stagedEntries) {
          const id = key.slice(2);
          if (!stagedSet.has(id) || deletedIds.has(id)) continue;
          if (Number.isFinite(trip?.lastSeen) && Number.isFinite(meta.generatedAt)
            && trip.lastSeen > meta.generatedAt) continue;
          trips[id] = trip;
          persisted.set(id, persistedTripForm(trip));
        }
      }
      this.stagedIds = stagedIds.filter(id => !deletedIds.has(id));
      this.deletedIds = [...deletedIds];
      this.persistedJson = persisted;
      // 保存の間引き（最大5分に1回）は「最後に保存できた時刻」から
      // 測る。読み込んだスナップショットは generatedAt の時点で
      // 保存されたものなので、間引き時計はそこから数える。実体が
      // 生まれ変わるたびに今へ巻き戻すと、寿命が5分に届かない
      // 実体では保存の窓が永遠に来ず、ストレージが古いまま凍る
      // （2026-12-03 18:16 で保存が止まったままになった一因）。
      this.lastPersistAt = Math.min(Date.now(), (meta.generatedAt ?? 0) * 1000);
      this.data = { trips, alerts: meta.alerts, generatedAt: meta.generatedAt, feedAt: meta.feedAt ?? null };
      return this.data;
    } catch (error) {
      // 保存まわりの障害（上限到達など）で応答自体を落とさない。
      this.noteError(error);
      return null;
    }
  }

  async refresh() {
    const previous = await this.load();
    // フィード単位で取り込む。1つの取得失敗で全体を止めない:
    // 失敗したフィードは、前回成功した取り込みが期限内
    // （FEED_CARRY_MS）ならそれを差し戻し、取得できた会社の
    // 情報は更新する。期限切れの失敗フィードは今回の組み立て
    // から外れ、その便は mergeWithPrevious の引き継ぎ（150秒）
    // の範囲でだけ残る。全部のフィードが（差し戻しも含め）使え
    // なければ、従来どおり失敗として呼び出し側に返す。
    const results = [];
    const failures = [];
    await Promise.all(operators.flatMap(slug =>
      Object.keys(feeds).map(async type => {
        const key = `${slug}:${type}`;
        try {
          const entries = await loadFeed(slug, type);
          this.feedCache.set(key, { entries, at: Date.now() });
          results.push({ slug, type, entries });
        } catch (error) {
          const cached = this.feedCache.get(key);
          if (cached && Date.now() - cached.at <= FEED_CARRY_MS) {
            results.push({ slug, type, entries: cached.entries });
          } else {
            failures.push(error);
            this.noteError(error);
          }
        }
      })));
    if (!results.length && failures.length) throw failures[0];
    const fresh = combineFeeds(results);
    for (const trip of Object.values(fresh.trips)) trip.lastSeen = fresh.generatedAt;
    const data = mergeWithPrevious(fresh, previous);
    this.data = data;
    this.lastSuccessAt = Date.now();
    await this.recordTrends(fresh);
    await this.persist(data);
    return data;
  }

  // 保存は最大5分に1回、変わった便だけ。失敗しても例外にしない
  // （メモリから応答できる）。失敗は lastError に残して /api/diag で見える。
  // 遅れ傾向の記録も同じ put に相乗りさせるが、保存自体は約1時間に
  // 1回だけ（TREND_PERSIST_INTERVAL_MS）。保存できなかった分は
  // trendDirty に残り、次回の保存で再試行する。
  // 便の差分判定は時刻・車両位置を除いた形（persistedTripForm）で
  // 行い、それらだけが動いた便は書き直さない。
  //
  // 書き込みは段階方式（監査ラウンド7・A8）。旧方式は本キー（t:）を
  // その場で上書きしてから meta を確定印として書いていたため、
  // 途中のバッチが失敗すると、上書き済みの旧便が「確定印より新しい
  // lastSeen」として復元から外れて消え、逆に全 put 成功後の消去
  // 失敗では、確定済みの meta に対して消したはずの便が残って
  // 復活した。そこで、変わった便はまず段階キー（n:）へ書き、
  // meta の put を確定点とする（meta に段階一覧 stagedTrips と
  // 削除予定 deletedTrips を持たせる）。確定後に段階キーを本キーへ
  // 昇格し、削除予定を実削除して meta の一覧を片付ける。昇格が
  // 失敗しても、復元は段階の重ね合わせで確定済みを正しく戻し、
  // 昇格は次回の保存で再試行する。DO のストレージは put／delete
  // とも1回に最大128キーまで（Cloudflare の上限）なので、全段を
  // 128件ずつに分ける（2026-12-03 の保存凍結の原因）。
  async persist(data) {
    const now = Date.now();
    if (this.persistedJson && now - this.lastPersistAt < 300000) return;
    try {
      // 利用量は meta に相乗りで保存する（専用の書き込みは作らない）。
      // この保存で実際に書いたキー数を数え、確定値として meta へ
      // 書く。成功したら usageBase をその値まで進めて増分を差し
      // 引く。失敗時は増分も dirty も残し、次回の保存で再試行する。
      const totals = this.usageToday();
      const pending = this.usagePending;
      // 利用カウントも meta に相乗りで保存する（専用の書き込みは
      // 作らない）。確定値と、ここまでの増分を合算したものを meta へ
      // 書き、成功したら visitsBase をその値まで進めて、増分からは
      // 今回確定した分だけを差し引く（保存中に数えた増分は残す）。
      // 失敗時は確定値も増分もそのまま残し、次回の保存で再試行する。
      const visitsCaptured = JSON.parse(JSON.stringify(this.visitsPending));
      const visitsMerged = pruneVisitDays(
        mergeVisitDays(this.visitsBase, visitsCaptured), this.visitTodayKey());
      let written = 0;
      const putBatched = async entries => {
        for (let i = 0; i < entries.length; i += 128) {
          const chunk = Object.fromEntries(entries.slice(i, i + 128));
          await this.state.storage.put(chunk);
          written += Object.keys(chunk).length;
        }
      };
      const deleteBatched = async keys => {
        for (let i = 0; i < keys.length; i += 128) {
          await this.state.storage.delete(keys.slice(i, i + 128));
        }
      };
      const next = new Map();
      const stagePuts = {};
      for (const [id, trip] of Object.entries(data.trips)) {
        // 差分判定は時刻・車両位置を除いた形で行う（persistedTripForm）。
        // 保存する値そのものは従来どおり便の全体。
        const json = persistedTripForm(trip);
        next.set(id, json);
        if (!this.persistedJson || this.persistedJson.get(id) !== json) stagePuts[`n:${id}`] = trip;
      }
      const gone = this.persistedJson
        ? [...this.persistedJson.keys()].filter(id => !next.has(id))
        : [];
      // 傾向は累積統計で世代の確定とは独立しているため、従来どおり
      // 本キーへ直接書く（相乗りは維持）。ただし保存は
      // TREND_PERSIST_INTERVAL_MS に1回だけに間引き、それ以外の
      // persist では trendDirty を貯めたままにする。
      const trendDue = now - this.lastTrendPersistAt >= TREND_PERSIST_INTERVAL_MS;
      const trendPuts = {};
      if (trendDue) {
        for (const id of this.trendDirty) {
          const record = this.trends.get(id);
          if (record) trendPuts[`d:${id}`] = record;
        }
        if (this.trendMetaDirty && this.trendCount != null) trendPuts.trendmeta = { count: this.trendCount };
      }
      // 前回の昇格残りと今回分を合わせる（片付け損ねても次で直る）。
      const stagedIds = [...new Set([
        ...this.stagedIds,
        ...Object.keys(stagePuts).map(key => key.slice(2)),
      ])];
      const deletedIds = [...new Set([...this.deletedIds, ...gone])];
      // 段階書き込み（本キーはまだ触らない）。
      await putBatched([...Object.entries(trendPuts), ...Object.entries(stagePuts)]);
      // 確定点: この meta の put でスナップショットが切り替わる。
      const meta = {
        alerts: data.alerts, generatedAt: data.generatedAt, feedAt: data.feedAt ?? null,
        usage: null, visits: { days: visitsMerged },
        stagedTrips: stagedIds, deletedTrips: deletedIds,
      };
      const committed = {
        date: totals.date,
        rtRequests: totals.rtRequests,
        rowsWritten: totals.rowsWritten + written + 1,
      };
      meta.usage = committed;
      await this.state.storage.put({ meta });
      written += 1;
      this.stagedIds = stagedIds;
      this.deletedIds = deletedIds;
      // 昇格: 段階キーを本キーへ移し、meta の一覧を片付けた最終形を
      // 同じ put で書く。ここで失敗しても確定は済んでおり、復元は
      // 重ね合わせで正しく戻る（メモリ側の印は成功時のみ進める）。
      // 段階キーの消去は最後に行い、失敗しても残骸は復元時に
      // 一覧外として無視される。
      const stagedSet = new Set(stagedIds);
      const deletedSet = new Set(deletedIds);
      const stagedEntries = stagedIds.length
        ? await this.state.storage.list({ prefix: "n:" })
        : new Map();
      const promotePuts = {};
      for (const [key, trip] of stagedEntries) {
        const id = key.slice(2);
        if (stagedSet.has(id) && !deletedSet.has(id)) promotePuts[`t:${id}`] = trip;
      }
      const promoteEntries = Object.entries(promotePuts);
      const finalUsage = {
        date: totals.date,
        rtRequests: totals.rtRequests,
        rowsWritten: totals.rowsWritten + written + promoteEntries.length + 1,
      };
      await putBatched([...promoteEntries,
        ["meta", { ...meta, stagedTrips: [], deletedTrips: [], usage: finalUsage }]]);
      const removeKeys = [...new Set([
        ...stagedIds.map(id => `n:${id}`),
        ...deletedIds.flatMap(id => [`t:${id}`, `n:${id}`]),
      ])];
      if (removeKeys.length) await deleteBatched(removeKeys);
      this.usageBase = finalUsage;
      // 保存中に数えた増分は差し引かずに残す。
      this.usagePending -= pending;
      this.visitsBase = visitsMerged;
      // 利用カウントの増分から、今回確定した分だけを差し引く
      // （保存中に数えた増分は visitsPending に残っている）。
      for (const [key, day] of Object.entries(visitsCaptured)) {
        const left = this.visitsPending[key];
        if (!left) continue;
        left.total -= day.total;
        for (const [bucket, n] of Object.entries(day.refs)) {
          left.refs[bucket] = (left.refs[bucket] ?? 0) - n;
          if (left.refs[bucket] <= 0) delete left.refs[bucket];
        }
        if (left.total <= 0) delete this.visitsPending[key];
      }
      this.persistedJson = next;
      this.lastPersistAt = now;
      if (trendDue) {
        this.lastTrendPersistAt = now;
        this.trendDirty.clear();
        this.trendMetaDirty = false;
      }
      this.stagedIds = [];
      this.deletedIds = [];
    } catch (error) {
      this.noteError(error);
    }
  }

  // /api/rt の応答を組み立てる。本文に ETag を付け、クライアントの
  // If-None-Match が一致したら本文なしの 304 を返す（30秒ポーリングの
  // 大半はスナップショット不変なので、通信量がほぼゼロになる）。
  // stale 時は 304 にも X-RT-Stale を付け、クライアントが状態表示を
  // 維持できるようにする。
  async rtResponse(request, data, url, stale) {
    const text = JSON.stringify(await this.withTrends(data, url));
    const etag = etagFor(text);
    const headers = { "Cache-Control": "no-store", ETag: etag };
    if (stale) headers["X-RT-Stale"] = "1";
    if (etagMatches(request.headers.get("If-None-Match"), etag)) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(text, { headers: { ...headers, "Content-Type": "application/json" } });
  }

  // 当番医の施設の記憶（/api/duty の Worker 本体から内部的に使う）。
  // 施設名をキーに `f:` で保存する。書き込みは、覚えている内容と
  // 名前・住所・電話・座標のどれか1つでも違う施設だけに絞る
  // （dutyFacilityChanged で判定し、呼び出し側の絞り込みと二重に
  // 守る）。読み書きの失敗は呼び出し側が従来の取得に倒れる前提で、
  // ここでは例外をそのまま上げる。
  async dutyMemoryResponse(request) {
    if (request.method === "GET") {
      const stored = await this.state.storage.list({ prefix: "f:" });
      const facilities = {};
      for (const record of stored.values()) {
        if (record?.name) facilities[record.name] = record;
      }
      return Response.json({ facilities }, { headers: { "Cache-Control": "no-store" } });
    }
    if (request.method === "POST") {
      const body = await request.json().catch(() => null);
      const records = Array.isArray(body?.records) ? body.records : [];
      const puts = {};
      let saved = 0;
      for (const record of records) {
        if (!record?.name || !record?.address) continue;
        const key = `f:${record.name}`;
        const current = await this.state.storage.get(key);
        if (!dutyFacilityChanged(current, record)) continue;
        puts[key] = record;
        saved++;
      }
      if (saved) await this.state.storage.put(puts);
      return Response.json({ saved }, { headers: { "Cache-Control": "no-store" } });
    }
    return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/internal/duty-memory") {
      return this.dutyMemoryResponse(request);
    }
    if (url.pathname === "/api/visit") {
      // 利用カウントのビーコン。クライアントが送るのは流入元の
      // ホスト名だけで、ここで大区分に丸めてから数える（生の
      // ホスト名は保存しない）。数える処理の例外で応答を落とさず、
      // 書き込みもしない（確定は persist() の相乗り任せ）。
      try {
        const body = await request.json().catch(() => null);
        const host = typeof body?.ref === "string" ? body.ref.slice(0, 128) : "";
        this.countVisit(classifyReferrerHost(host));
      } catch { /* 数えられなくても応答は返す */ }
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/api/visits") {
      // /api/diag の visits と同じ元データを使い、再起動後は load() で
      // 保存済みの確定値を戻してから数える。
      try { await this.load(); } catch { /* 戻せなくてもメモリ分で答える */ }
      let totals = { week: null, today: null };
      try { totals = this.visitsTotals(); } catch { /* 集計できなければ null を返す */ }
      return Response.json(totals, { headers: { "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/api/diag") {
      // DO が再起動（evict）された直後はメモリが空でも、保存済みの
      // 実態を返すため、まず load() で取り込んでから答える。
      // load() は失敗しても例外にせず null を返すので、ここも落ちない。
      // ただし保存済みが古い場合は /api/rt と同じく取り込み直して
      // から答える。以前は load() だけで答えていたため、保存が
      // 止まると diag だけが保存時点の古い実態（generatedAt 等）を
      // 返し続け、本体の新しさと食い違って見えた。
      let data = await this.load();
      const fresh = data && Date.now() / 1000 - data.generatedAt < 20;
      if (!fresh) {
        try {
          this.loading ??= this.refresh().finally(() => { this.loading = null; });
          data = await this.loading;
        } catch { /* 取り込めなければ保存済みの実態で答える */ }
      }
      // 利用量が数えられなくても diag の既存項目は従来どおり返す。
      let usage = null;
      try { usage = this.usageSnapshot(); } catch { /* usage だけ落とす */ }
      // 利用カウントも同じく、数えられなければ visits だけ落とす。
      let visits = null;
      try { visits = this.visitsSnapshot(); } catch { /* visits だけ落とす */ }
      // 当番医の施設の記憶の件数（記憶が効いているかの観測用）。
      // 数えられなければ dutyFacilities だけ落とす。
      let dutyFacilities = null;
      try {
        dutyFacilities = (await this.state.storage.list({ prefix: "f:" })).size;
      } catch { /* dutyFacilities だけ落とす */ }
      return Response.json({
        generatedAt: data?.generatedAt ?? null,
        feedAt: data?.feedAt ?? null,
        trips: data ? Object.keys(data.trips).length : 0,
        lastSuccessAt: this.lastSuccessAt,
        lastError: this.lastError,
        lastErrorAt: this.lastErrorAt,
        usage,
        visits,
        dutyFacilities,
      }, { headers: { "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/internal/refresh") {
      // Cron（毎分）からの温め専用。外向きの経路からは到達せず、
      // 利用量（/api/rt の応答回数）にも数えない。手元の写しが
      // 古ければ取り込み直してから返し、呼び出し側は応答を
      // 待たない（waitUntil で受ける）ので、温めが他の定期処理を
      // 遅らせることはない。利用者の呼び出しが来た時に写しが
      // 新しく、実体もメモリに残っている状態を保つのが目的。
      let data = await this.load();
      const fresh = data && Date.now() / 1000 - data.generatedAt < 20;
      if (!fresh) {
        try {
          this.loading ??= this.refresh().finally(() => { this.loading = null; });
          await this.loading;
        } catch { /* 温めの失敗は次の分に回す */ }
      }
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    }
    // /api/rt の応答回数を数える（利用量の可視化用）。数える処理の
    // 例外で応答自体を落とさない。保存は persist() の相乗り任せで、
    // ここではメモリ上のカウンタを進めるだけ（書き込みは増えない）。
    try { this.countRtRequest(); } catch { /* 数えられなくても応答は返す */ }
    let data = await this.load();
    const fresh = data && Date.now() / 1000 - data.generatedAt < 20;
    if (!fresh && data && url.searchParams.get("swr") === "1") {
      // プラグイン（MCP）向けの即返し。手元の写しがあれば、取り込みの
      // 完了を待たずに返し、取り込みは裏で進める（静かな時間帯の
      // 初回が取り込み待ちで数秒かかる問題への対処）。写しの古さの
      // 印は通常経路と同じ判定（フィード自体の古さ）で付け、呼び出し
      // 側も便ごとの予測の鮮度（delayAt の180秒）で絞るため、古い
      // 写しが誤った予測にはならない（古ければ定刻に倒れる）。
      try {
        this.loading ??= this.refresh().finally(() => { this.loading = null; });
        this.state.waitUntil?.(this.loading.catch(() => {}));
      } catch { /* 裏の取り込みが始まらなくても応答は返す */ }
      return this.rtResponse(request, data, url, isFeedStale(data));
    }
    if (!fresh) {
      try {
        this.loading ??= this.refresh().finally(() => { this.loading = null; });
        data = await this.loading;
      } catch (error) {
        if (!data) {
          return Response.json({ error: error.message }, { status: 502, headers: { "Cache-Control": "no-store" } });
        }
        return this.rtResponse(request, data, url, true);
      }
    }
    // 取り込みが成功していても、フィード自体が古ければ stale として
    // 返す（画面が「○○時点の情報を表示中」と正直に出せるように）。
    return this.rtResponse(request, data, url, isFeedStale(data));
  }
}

// --- Web Push ---
// 購読の保存（PushStore）、登録直後の確認通知1通、そして定期送信
// ジョブ（Cron から毎分 PushStore.runNotifications を呼び、対象バスの
// 予測発車が10分以内に入った購読へ1通だけ送る）。
// 購読はワンショット: 登録時に「次のバス」（発車予定・行き先ラベル・
// RT 照合キー）を一緒に保存し、送ったら再送せず、発車を過ぎたら掃除する。
// 「毎日」購読（kind: "daily"）は、登録時にクライアントが時刻表から
// 計算した今後7日分の発車エポック（upcoming、先頭が次の対象）を一緒に
// 保存する。Cron は過ぎた先頭を落として次の発車へ進め、リストが尽きたら
// 休眠（送らないが記録は残す）にする。休眠の再開は、次にアプリを開いた
// 時にクライアントがリストを再計算して送り直す（再充填）ことで行う。
// 再充填の POST は silent: true を付け、確認通知は送らない。
// VAPID 鍵は env の secret（VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY /
// VAPID_SUBJECT）で渡す。未設定なら /api/push/key が enabled:false を
// 返し、画面側は通知ボタン自体を出さない。登録だけは鍵なしでも受け、
// テスト送信と定期送信は鍵がある時だけ行う。
// 鍵の形式: PUBLIC は非圧縮点（65バイト）の base64url、PRIVATE は
// 秘密スカラー d（32バイト）の base64url。

function bytesFromB64url(value) {
  const base64 = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), ch => ch.charCodeAt(0));
}

function bytesToB64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function pushConfigured(env) {
  return Boolean(env?.VAPID_PUBLIC_KEY && env?.VAPID_PRIVATE_KEY);
}

async function hmacSha256(keyBytes, data) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, data));
}

// VAPID (RFC 8292): push サービス宛ての JWT を ES256 で署名する。
export async function createVapidJwt(endpoint, env) {
  const publicBytes = bytesFromB64url(env.VAPID_PUBLIC_KEY);
  if (publicBytes.length !== 65 || publicBytes[0] !== 4) {
    throw new Error("VAPID_PUBLIC_KEY は非圧縮点（65バイト）で指定してください");
  }
  const jwk = {
    kty: "EC", crv: "P-256",
    x: bytesToB64url(publicBytes.subarray(1, 33)),
    y: bytesToB64url(publicBytes.subarray(33, 65)),
    d: env.VAPID_PRIVATE_KEY,
  };
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const encode = value => bytesToB64url(new TextEncoder().encode(JSON.stringify(value)));
  const input = `${encode({ typ: "JWT", alg: "ES256" })}.${encode({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: env.VAPID_SUBJECT || "mailto:busdoko@example.invalid",
  })}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(input));
  return `${input}.${bytesToB64url(new Uint8Array(signature))}`;
}

// ペイロード暗号化 (RFC 8291, aes128gcm)。戻り値はそのまま POST の body。
export async function encryptPayload(payload, p256dh, auth) {
  const uaPublic = bytesFromB64url(p256dh);
  const authSecret = bytesFromB64url(auth);
  const serverKeys = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const serverPublic = new Uint8Array(await crypto.subtle.exportKey("raw", serverKeys.publicKey));
  const uaKey = await crypto.subtle.importKey(
    "raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "ECDH", public: uaKey }, serverKeys.privateKey, 256));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prkKey = await hmacSha256(authSecret, shared);
  const info = new Uint8Array([...new TextEncoder().encode("WebPush: info\0"), ...uaPublic, ...serverPublic]);
  const ikm = await hmacSha256(prkKey, new Uint8Array([...info, 1]));
  const prk = await hmacSha256(salt, ikm);
  const cek = (await hmacSha256(prk,
    new Uint8Array([...new TextEncoder().encode("Content-Encoding: aes128gcm\0"), 1]))).subarray(0, 16);
  const nonce = (await hmacSha256(prk,
    new Uint8Array([...new TextEncoder().encode("Content-Encoding: nonce\0"), 1]))).subarray(0, 12);
  const aesKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  // 単一レコード前提: 本文 + 区切り 0x02（パディングなし）。
  const plain = new Uint8Array([...new TextEncoder().encode(payload), 2]);
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce }, aesKey, plain));
  const header = new Uint8Array(16 + 4 + 1 + serverPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = serverPublic.length;
  header.set(serverPublic, 21);
  return new Uint8Array([...header, ...cipher]);
}

class ExpiredPushSubscription extends Error {}

export async function sendPush(subscription, payload, env, fetcher = fetch) {
  const jwt = await createVapidJwt(subscription.endpoint, env);
  const body = await encryptPayload(payload, subscription.keys.p256dh, subscription.keys.auth);
  const response = await fetcher(subscription.endpoint, {
    method: "POST",
    headers: {
      "Authorization": `vapid t=${jwt}, k=${env.VAPID_PUBLIC_KEY}`,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      "TTL": "60",
    },
    body,
  });
  if (!response.ok && response.status !== 201) {
    const message = `push サービスが HTTP ${response.status} を返しました`;
    if (response.status === 404 || response.status === 410) throw new ExpiredPushSubscription(message);
    throw new Error(message);
  }
  return response.status;
}

// 通知を出すのは「予測発車まで◯分以内」に入ってから。◯分は購読ごとに
// 5／10／15分から選べる。未指定・不正な値の購読（旧レコードを含む）は
// 既定の10分として扱う。
export const PUSH_LEAD_MINUTES = [5, 10, 15];
export const DEFAULT_PUSH_LEAD_MINUTES = 10;

export function leadMsFor(watch) {
  const minutes = PUSH_LEAD_MINUTES.includes(watch?.leadMinutes)
    ? watch.leadMinutes : DEFAULT_PUSH_LEAD_MINUTES;
  return minutes * 60 * 1000;
}

// RT の便は識別番号が日をまたいで同じで、スナップショットに載るのは
// 運行中の（＝今日の）便だけ。登録した発車日と違う日の便の実時刻を
// 当てると約24時間ずれた予測になり、通知が1日早く届いたり、まだ
// 先の予約が「発車済み」と誤判定されて消えたりする。予測が予定と
// 3時間以上ずれる場合は、その発車の RT ではないとみなして使わない。
const RT_PREDICTION_WINDOW_MS = 3 * 3600 * 1000;

// 予測を使い続ける上限（ミリ秒）。画面の RT_PREDICTION_TTL（180秒）と
// 同じ物差し。その便の予測自体の更新時刻（trip.delayAt）からこれを
// 過ぎていたら、古い遅れは捨てて時刻表の予定で判定する。配信が止まって
// 最後の予測（例: 20分遅れ）が残り続けると、実際は定刻で出る便の通知が
// 予測に引きずられて遅れてしまう（レビュー第4弾・中4）。
// 鮮度は遅れ予測自体の時刻（delayAt）で測る。車両位置の時刻で埋まった
// feedAt では測らない：時刻の無い古い遅れが、車両位置の新しさで新鮮に
// 見えてしまう（レビュー第5弾・高1）。予測を持つのに delayAt が無い便は、
// 時刻を確かめられないので予測を使わない（定刻に倒す）。
const RT_PREDICTION_TTL_MS = 180 * 1000;

function tripHasPrediction(trip) {
  return trip.delay != null
    || (trip.stops && Object.keys(trip.stops).length > 0)
    || (trip.sequence && Object.keys(trip.sequence).length > 0);
}

function predictionFresh(trip, nowMs) {
  if (Number.isFinite(trip.delayAt)) {
    return nowMs - trip.delayAt * 1000 <= RT_PREDICTION_TTL_MS;
  }
  return !tripHasPrediction(trip);
}

// 予測の運行日（YYYYMMDD）と、通知する発車の運行日が一致するか。
// 便番号は日をまたいで同じで、画面は便の日付と照合しているが、通知は
// 便番号と新しさだけで予測を選んでいたため、別日の遅れ（実時刻なし）
// でも登録便の発車がずれた（レビュー第5弾・中6）。運行日は登録時に
// 記録した rtDate を正とし、無い場合は発車エポックから復元する
// （深夜便は暦日が翌日でも運行日は前日のままなので、0〜4時台の発車は
// 前日も候補に入れる）。
function jstDateKey(ms) {
  const d = new Date(ms + 9 * 3600 * 1000);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`
    + `${String(d.getUTCDate()).padStart(2, "0")}`;
}

// 日本時間のその日の開始（エポックミリ秒）。
function jstDayStartMs(ms) {
  const DAY_MS = 24 * 3600 * 1000;
  return Math.floor((ms + 9 * 3600 * 1000) / DAY_MS) * DAY_MS - 9 * 3600 * 1000;
}

function predictionDateMatches(watch, trip) {
  if (!trip.date) return true;
  const allowed = new Set([jstDateKey(watch.departAt)]);
  const hour = new Date(watch.departAt + 9 * 3600 * 1000).getUTCHours();
  if (hour < 4) allowed.add(jstDateKey(watch.departAt - 24 * 3600 * 1000));
  if (typeof watch.rtDate === "string") allowed.add(watch.rtDate);
  return allowed.has(trip.date);
}

// 購読（watch）の予測発車時刻（ミリ秒）。RtStore のスナップショットに
// 対象便があれば、停留所イベントの実時刻 → イベント／便の遅れを
// 予定に足した時刻、の順で推定し、無ければ時刻表の予定どおり。
// rtTrips は RtStore の trips（キー "slug:tripId"）そのもの。
export function predictDepartureMs(watch, rtTrips, nowMs = Date.now()) {
  let ms = watch.departAt;
  const trip = watch.rtTrip && rtTrips ? rtTrips[watch.rtTrip] : undefined;
  if (trip && predictionFresh(trip, nowMs) && predictionDateMatches(watch, trip)) {
    const bySeq = watch.rtSeq != null ? trip.sequence?.[watch.rtSeq] : undefined;
    const byStop = trip.stops?.[watch.rtStopId];
    const event = bySeq && (!bySeq.stopId || bySeq.stopId === watch.rtStopId)
      ? bySeq : (watch.rtSeq == null || byStop?.seq == null || byStop.seq === watch.rtSeq)
        ? byStop : undefined;
    const reported = event?.dep ?? event?.arr;
    if (reported != null) ms = reported * 1000;
    else {
      const delay = event?.delay ?? trip.delay;
      if (delay != null) ms = watch.departAt + delay * 1000;
    }
    // 別日の便の実時刻だった場合は予定どおりに倒す（上のコメント参照）。
    if (Math.abs(ms - watch.departAt) > RT_PREDICTION_WINDOW_MS) ms = watch.departAt;
  }
  return ms;
}

// 1件の購読について、この分の Cron でどうするか。
// "send" = 今送る / "keep" = まだ（または送信済みで）残す /
// "drop" = 発車を過ぎた・形式が古いので掃除する。
export function decideWatch(watch, rtTrips, nowMs) {
  if (!Number.isFinite(watch?.departAt)) return "drop";
  const predicted = predictDepartureMs(watch, rtTrips, nowMs);
  if (nowMs > predicted) return "drop";
  if (watch.sentAt) return "keep";
  return predicted - nowMs <= leadMsFor(watch) ? "send" : "keep";
}

// 毎日購読の先頭エポックに対する予測発車時刻。別日の便の RT を
// 当てない仕組みは predictDepartureMs 側に入っているが、先頭の
// エポックでも同じ窓で二重に確認する。
export function predictDailyMs(watch, rtTrips, nowMs = Date.now()) {
  const head = watch.upcoming?.[0];
  if (!Number.isFinite(head)) return NaN;
  // rtDate は登録時点の先頭発車の運行日。先頭が進んだ先の発車には
  // 当てない（運行日は各発車のエポックから復元して照合する）。
  const predicted = predictDepartureMs({ ...watch, departAt: head, rtDate: undefined }, rtTrips, nowMs);
  return Math.abs(predicted - head) <= RT_PREDICTION_WINDOW_MS ? predicted : head;
}

// 毎日購読の先頭を「まだ発車していない最初のエポック」まで進める。
// 進めたら送信済み印は落とす（次の発車は未送信として扱う）。
// リストが尽きたら休眠: departAt / sentAt を外し、記録自体は残す。
// 戻り値は { state: "active" | "dormant", changed }。
export function advanceDailyWatch(watch, rtTrips, nowMs) {
  if (!Array.isArray(watch.upcoming)) watch.upcoming = [];
  let changed = false;
  while (watch.upcoming.length && nowMs > predictDailyMs(watch, rtTrips, nowMs)) {
    watch.upcoming.shift();
    changed = true;
  }
  if (!watch.upcoming.length) {
    if (watch.departAt !== undefined || watch.sentAt !== undefined) changed = true;
    delete watch.departAt;
    delete watch.sentAt;
    return { state: "dormant", changed };
  }
  if (watch.departAt !== watch.upcoming[0]) changed = true;
  watch.departAt = watch.upcoming[0];
  if (changed) delete watch.sentAt;
  return { state: "active", changed };
}

function pushPayloadFor(watch, rtTrips, nowMs) {
  const predicted = watch.kind === "daily"
    ? predictDailyMs(watch, rtTrips, nowMs) : predictDepartureMs(watch, rtTrips, nowMs);
  const minutes = Math.max(1, Math.round((predicted - nowMs) / 60000));
  const params = new URLSearchParams(watch.id ? { stop: watch.id } : { name: watch.name ?? "" });
  return {
    title: "Kumamoto BusDoko",
    body: `${watch.name ?? "バス停"} ${watch.label ?? "バス"} あと約${minutes}分で発車します`,
    url: `/?${params}`,
  };
}

// 購読の保存先。RtStore とは別クラスにしてある（役割も更新頻度も違う）。
// 1 endpoint = 1 レコード（キー s:<endpoint の SHA-256>）で、その中に
// 通知対象のバス停（stop: { name?, id?, departAt?, label?, rtTrip?,
// rtStopId?, rtSeq?, rtDate?, leadMinutes?, sentAt?, kind?, upcoming? }）の配列を持つ。
// kind: "daily" のものは upcoming（発車エポックの配列）を持ち、
// 先頭が次の対象になる。リストが尽きたものは休眠として残る。
export class PushStore {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    // 登録の当日判定に使う時計（テストで差し替えられるよう独立させる）。
    this.now = () => Date.now();
  }

  async keyFor(endpoint) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
    return "s:" + [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
  }

  // 送信中に登録が更新されていれば、古い送信の404/410では削除しない。
  async deleteIfUnchanged(key, snapshot) {
    const fresh = await this.state.storage.get(key);
    if (JSON.stringify(fresh) !== snapshot) return false;
    await this.state.storage.delete(key);
    return true;
  }

  async subscribe(body, nowMs = Date.now()) {
    const subscription = body?.subscription;
    const stop = body?.stop;
    const endpoint = subscription?.endpoint;
    const keys = subscription?.keys;
    if (typeof endpoint !== "string" || !endpoint.startsWith("https://")
      || typeof keys?.p256dh !== "string" || typeof keys?.auth !== "string"
      || !stop || (typeof stop.name !== "string" && typeof stop.id !== "string")) {
      return Response.json({ error: "購読の形式が不正です" }, { status: 400 });
    }
    const key = await this.keyFor(endpoint);
    const record = await this.state.storage.get(key)
      ?? { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, stops: [] };
    const registered = testSent => Response.json({
      ok: true, testSent, stops: record.stops.length,
      retainedStops: record.stops.map(({ name, id }) => ({ name: name ?? null, id: id ?? null })),
    });
    const requestId = stop.kind !== "daily" && typeof body.requestId === "string"
      && body.requestId.length <= 128 ? body.requestId : null;
    if (requestId && (record.stops.some(s => s.requestId === requestId)
      || record.replacedIds?.includes(requestId))) return registered(false);
    record.keys = { p256dh: keys.p256dh, auth: keys.auth };
    // ワンショット購読: バス停が同じ再登録は「次のバス」の付け替え
    // （古い対象は捨てる）。行き先ラベルや RT 照合キーは任意で、
    // 形が合うものだけ長さを区切って取り込む。
    const entry = { name: stop.name ?? undefined, id: stop.id ?? undefined };
    if (requestId) entry.requestId = requestId;
    if (stop.kind === "daily") {
      // 毎日購読: 今後7日分の発車エポック（ミリ秒）を先頭から消費する。
      // 形が合うものだけ昇順・重複なし・最大7件に整えて取り込み、
      // 先頭を次の対象（departAt）にする。空なら登録自体を拒む。
      const upcoming = [...new Set(
        (Array.isArray(stop.upcoming) ? stop.upcoming : [])
          .filter(ms => Number.isFinite(ms) && ms > 0),
      )].sort((a, b) => a - b).slice(0, 7);
      if (!upcoming.length) {
        return Response.json({ error: "毎日の発車リストが空です" }, { status: 400 });
      }
      entry.kind = "daily";
      entry.upcoming = upcoming;
      entry.departAt = upcoming[0];
    } else if (Number.isFinite(stop.departAt)) {
      // 「今日だけ」は日本時間の当日に発車する便だけを受ける。翌日の
      // 便を1回限りとして保存すると、画面の「今日のバスだけお知らせ中」
      // という表示と実態が食い違う（レビュー第5弾・中5）。
      if (jstDayStartMs(stop.departAt) > jstDayStartMs(nowMs)) {
        return Response.json({ error: "今日だけの通知は当日の便だけ登録できます" }, { status: 400 });
      }
      entry.departAt = stop.departAt;
    }
    if (typeof stop.label === "string" && stop.label) entry.label = stop.label.slice(0, 100);
    if (typeof stop.rtTrip === "string" && stop.rtTrip) entry.rtTrip = stop.rtTrip.slice(0, 200);
    if (typeof stop.rtStopId === "string" && stop.rtStopId) entry.rtStopId = stop.rtStopId.slice(0, 100);
    if (Number.isFinite(stop.rtSeq)) entry.rtSeq = stop.rtSeq;
    // 通知する発車の運行日（YYYYMMDD）。予測の運行日照合に使う
    // （レビュー第5弾・中6）。
    if (typeof stop.rtDate === "string" && /^\d{8}$/.test(stop.rtDate)) entry.rtDate = stop.rtDate;
    if (PUSH_LEAD_MINUTES.includes(stop.leadMinutes)) entry.leadMinutes = stop.leadMinutes;
    const label = JSON.stringify({ name: entry.name ?? null, id: entry.id ?? null });
    // 同じバス停の再登録で、先頭の発車が置き換え前と同じなら通知済みの
    // 印を引き継ぐ。画面は今後の予定が変わると（翌日以降の補充など）
    // 登録を送り直すため、引き継がないと送信済みの当日の発車が新しい
    // 登録として扱われ、同じ便の通知が二度届く（レビュー第4弾・中3）。
    const replaced = (record.stops ?? []).find(
      s => JSON.stringify({ name: s.name ?? null, id: s.id ?? null }) === label);
    if (replaced?.sentAt && Number.isFinite(entry.departAt)
      && replaced.departAt === entry.departAt) {
      entry.sentAt = replaced.sentAt;
    }
    record.stops = (record.stops ?? []).filter(
      s => JSON.stringify({ name: s.name ?? null, id: s.id ?? null }) !== label);
    record.stops.push(entry);
    // 同じ停留所の付け替え後に古い再送が届いても戻さない。履歴は購読ごとに直近20件まで。
    if (replaced?.requestId) record.replacedIds = [...(record.replacedIds ?? []), replaced.requestId].slice(-20);
    if (record.stops.length > 20) record.stops = record.stops.slice(-20);
    record.updatedAt = Date.now();
    await this.state.storage.put(key, record);
    // 登録できた確認として1通だけ送る。鍵未設定なら送らず、その旨を返す。
    // 再充填（silent: true）はアプリ起動のたびに起こりうるので送らない。
    let testSent = false;
    if (pushConfigured(this.env) && body.silent !== true) {
      const snapshot = JSON.stringify(record);
      try {
        await sendPush(record, JSON.stringify({
          title: "Kumamoto BusDoko",
          body: "通知を登録しました。対象のバスが近づいたらお知らせします。",
        }), this.env);
        testSent = true;
      } catch (error) {
        if (error instanceof ExpiredPushSubscription) {
          await this.deleteIfUnchanged(key, snapshot);
          return Response.json({ ok: false, testSent: false, stops: 0, retainedStops: [] }, { status: 410 });
        }
        // 一時的な送信失敗なら登録を残す。
      }
    }
    return registered(testSent);
  }

  async unsubscribe(body) {
    const endpoint = body?.endpoint;
    if (typeof endpoint !== "string") {
      return Response.json({ error: "endpoint が必要です" }, { status: 400 });
    }
    const key = await this.keyFor(endpoint);
    const record = await this.state.storage.get(key);
    if (!record) return Response.json({ ok: true, stops: 0 });
    if (body.stop) {
      const label = JSON.stringify({ name: body.stop.name ?? null, id: body.stop.id ?? null });
      record.stops = record.stops.filter(
        s => JSON.stringify({ name: s.name ?? null, id: s.id ?? null }) !== label);
    } else {
      record.stops = [];
    }
    if (!record.stops.length) await this.state.storage.delete(key);
    else await this.state.storage.put(key, record);
    return Response.json({ ok: true, stops: record.stops.length });
  }

  // Cron（毎分）からの定期送信。未送信の購読を走査し、予測発車まで
  // 購読ごとの leadMinutes（既定10分）以内に入ったものへ1通送って
  // 送信済みにし、発車を過ぎた購読は掃除する。毎日購読だけは掃除せず、
  // 先頭を次の発車へ進める（リストが尽きたら休眠として残す）。
  // VAPID 鍵が未設定の環境では送信をスキップして落ちない。
  async runNotifications(now = Date.now()) {
    const result = { sent: 0, dropped: 0, skipped: false };
    if (!pushConfigured(this.env)) {
      result.skipped = true;
      return result;
    }
    let rtTrips = null;
    try {
      const stub = this.env.RT_STORE?.get(this.env.RT_STORE.idFromName("global"));
      if (stub) {
        const response = await stub.fetch(new Request("https://rt.internal/api/rt"));
        if (response.ok) rtTrips = (await response.json()).trips ?? null;
      }
    } catch { rtTrips = null; } // RT が取れなければ時刻表の予定で判定する
    const entries = await this.state.storage.list({ prefix: "s:" });
    const watchLabel = watch => JSON.stringify({ name: watch.name ?? null, id: watch.id ?? null });
    for (const [key, record] of entries) {
      // 走査開始時点の便の姿。書き戻しの直前に再読込した記録と
      // 見比べ、走査中に変わっていない便だけを処理結果で差し替える
      // （監査ラウンド7・A5）。
      const snapshot = JSON.stringify(record);
      const originalJson = new Map((record.stops ?? []).map(
        watch => [watchLabel(watch), JSON.stringify(watch)]));
      let changed = false;
      let dead = false;
      const kept = [];
      for (const watch of record.stops ?? []) {
        if (watch.kind === "daily") {
          // 毎日購読: 過ぎた発車を落として先頭を進める。リストが
          // 尽きたら休眠（送らず、記録は残す。クライアントが次に
          // アプリを開いた時に再充填する）。先頭が購読ごとの
          // leadMinutes（既定10分）以内に入ったら、その発車について
          // 1通だけ送る。
          const { state, changed: advanced } = advanceDailyWatch(watch, rtTrips, now);
          if (advanced) changed = true;
          if (state === "active" && !watch.sentAt
            && predictDailyMs(watch, rtTrips, now) - now <= leadMsFor(watch)) {
            try {
              await sendPush(record, JSON.stringify(pushPayloadFor(watch, rtTrips, now)), this.env);
              watch.sentAt = now;
              result.sent++;
              changed = true;
            } catch (error) {
              if (error instanceof ExpiredPushSubscription) { dead = true; break; }
            }
          }
          kept.push(watch);
          continue;
        }
        const decision = decideWatch(watch, rtTrips, now);
        if (decision === "drop") {
          result.dropped++;
          changed = true;
          continue;
        }
        if (decision === "send") {
          changed = true;
          try {
            await sendPush(record, JSON.stringify(pushPayloadFor(watch, rtTrips, now)), this.env);
            watch.sentAt = now;
            result.sent++;
          } catch (error) {
            // 購読そのものが消えている（404/410）なら記録ごと捨てる。
            // 一時的な失敗は未送信のまま残し、次の分に再試行する。
            if (error instanceof ExpiredPushSubscription) { dead = true; break; }
          }
        }
        kept.push(watch);
      }
      if (dead) {
        if (await this.deleteIfUnchanged(key, snapshot)) result.dropped++;
      } else if (changed || !kept.length) {
        // 書き戻し直前に再読込し、走査中に届いた解除・追加を古い
        // 走査結果で上書きしない（監査ラウンド7・A5）。再読込した
        // 記録で「走査時点の姿のまま」残っている便だけを処理結果
        // （送信済みの印・毎日の前進・掃除）に差し替え、走査中に
        // 変わった便と新規の便はそのまま残す。記録自体が消えて
        // いたら、解除済みの購読を復活させない。
        const fresh = await this.state.storage.get(key);
        if (fresh) {
          const keptByLabel = new Map(kept.map(watch => [watchLabel(watch), watch]));
          const merged = [];
          for (const stop of fresh.stops ?? []) {
            const label = watchLabel(stop);
            if (originalJson.get(label) !== JSON.stringify(stop)) {
              merged.push(stop);
              continue;
            }
            const done = keptByLabel.get(label);
            if (done) merged.push(done);
            // 処理で落とした便（done が無い）はそのまま落とす。
          }
          if (!merged.length) {
            await this.state.storage.delete(key);
          } else {
            fresh.stops = merged;
            await this.state.storage.put(key, fresh);
          }
        }
      }
    }
    return result;
  }

  async fetch(request) {
    const pathname = new URL(request.url).pathname;
    if (pathname === "/api/push/run") {
      // Worker の scheduled ハンドラだけが叩く内部経路（外向きの
      // ルーティングには無いので、通常のリクエストは届かない）。
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      return Response.json(await this.runNotifications());
    }
    if (pathname !== "/api/push/subscribe") {
      return Response.json({ error: "not found" }, { status: 404 });
    }
    let body;
    try { body = await request.json(); } catch {
      return Response.json({ error: "JSON が不正です" }, { status: 400 });
    }
    if (request.method === "POST") return this.subscribe(body, this.now());
    if (request.method === "DELETE") return this.unsubscribe(body);
    return new Response(null, { status: 405, headers: { Allow: "POST, DELETE" } });
  }
}

// --- 番号で渡す（行き先の受け渡し） ---
// iPhone では Safari とホーム画面アプリで保存場所が別々のため、
// リンク方式ではホーム画面に配置済みのアプリへ行き先を取り込め
// ない。そこで、家族が用意する画面で行き先ペイロード（#d= リンク
// と同じ中身）を Worker に一時的に預け、4桁の番号だけを口頭や
// LINE で伝える方式を足す。受け取る側は かんたんモードのホームで
// 番号を入れると、その端末に保存される。
// 行き先は受け取り後に消し、便は期限まで何度でも開ける。
// - 受け取れる期限：行き先は10分、便は指定時刻まで（最長4時間）。
// - 期限切れを案内できる期間：期限からさらに10分
//   （HANDOFF_EXPIRED_NOTICE_MS）。この間は、材料が掃除で消えて
//   いても「期限切れ（410）」と案内する（墓標 x: が担う）。
// - 内容を消す期限：材料（c:）、墓標（x:）、使用済みの控え（u:）は、
//   それぞれの expiresAt に達したらアラームの掃除で消す。
export const HANDOFF_TTL_MS = 10 * 60 * 1000;
export const HANDOFF_EXPIRED_NOTICE_MS = 10 * 60 * 1000;
export const HANDOFF_ATTEMPT_LIMIT = 20;
const HANDOFF_ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const HANDOFF_MAX_PAYLOAD_BYTES = 4096;

const HANDOFF_EXPIRING_PREFIXES = ["c:", "u:", "x:"];

export class HandoffStore {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  // 試行回数の歯止め（接続元 IP ごと・種別ごと）。窓（10分）の中の
  // 試行を数え、上限を超えたら false を返す。番号の総当たりと、
  // 発行の濫用（保存場所の占有）の両方に使う。
  async attemptAllowed(request, kind) {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const key = `${kind === "create" ? "rc" : "ra"}:${ip}`;
    const now = Date.now();
    let record = await this.state.storage.get(key);
    if (!record || now - record.start >= HANDOFF_ATTEMPT_WINDOW_MS) {
      record = { start: now, count: 0 };
    }
    record.count++;
    await this.state.storage.put(key, record);
    return record.count <= HANDOFF_ATTEMPT_LIMIT;
  }

  // 発行時とアラームで、期限を過ぎた材料・控え・墓標を掃除する。
  async sweepExpired(now) {
    const dead = [];
    for (const prefix of HANDOFF_EXPIRING_PREFIXES) {
      const entries = await this.state.storage.list({ prefix });
      for (const [key, record] of entries) {
        if (!record || typeof record.expiresAt !== "number" || record.expiresAt <= now) dead.push(key);
      }
    }
    for (let i = 0; i < dead.length; i += 128) {
      await this.state.storage.delete(dead.slice(i, i + 128));
    }
  }

  async scheduleExpiryAlarm() {
    const storage = this.state.storage;
    let earliest = Infinity;
    for (const prefix of HANDOFF_EXPIRING_PREFIXES) {
      const entries = await storage.list({ prefix });
      for (const record of entries.values()) {
        if (Number.isFinite(record?.expiresAt)) earliest = Math.min(earliest, record.expiresAt);
      }
    }
    const scheduled = await storage.getAlarm();
    if (earliest === Infinity) {
      if (scheduled !== null) await storage.deleteAlarm();
    } else if (scheduled === null || earliest < scheduled) {
      await storage.setAlarm(earliest);
    }
  }

  async alarm() {
    await this.sweepExpired(Date.now());
    await this.scheduleExpiryAlarm();
  }

  async create(request) {
    let body;
    try { body = await request.json(); } catch {
      return Response.json({ error: "bad_request" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
    const payload = body?.payload ?? body;
    // 便の照合はリンクと同じく受け取り側で行う。
    const pickup = payload?.kind === "pickup";
    const dests = payload?.dests;
    const valid = payload?.v === 1 && (pickup
      ? ["stop", "day", "alight"].every(key => typeof payload[key] === "string" && payload[key].length)
        && ["bus", "time", "alightTime"].every(key => Number.isSafeInteger(payload[key]))
        && ["route", "head"].every(key => Number.isSafeInteger(payload[key])
          || (typeof payload[key] === "string" && payload[key].length))
        && Number.isSafeInteger(body.expiresAt) && body.expiresAt > Date.now()
      : payload.kind === undefined && Array.isArray(dests) && dests.length >= 1 && dests.length <= 3);
    const text = valid ? JSON.stringify(payload) : "";
    if (!valid || new TextEncoder().encode(text).length > HANDOFF_MAX_PAYLOAD_BYTES) {
      return Response.json({ error: "bad_payload" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
    if (!await this.attemptAllowed(request, "create")) {
      return Response.json({ error: "limited" }, { status: 429, headers: { "Cache-Control": "no-store" } });
    }
    const now = Date.now();
    await this.sweepExpired(now);
    // 4桁の番号。未使用（または期限切れ）の番号が引けるまで数回試す。
    // 受け取り済みの控え（u:）が生きている番号も、誤って「使用済み」
    // と案内しないよう避ける。期限切れの墓標（x:）が生きている番号も
    // 避ける（古い番号の「期限切れ」案内と新しい番号が食い違うため）。
    let code = null;
    for (let i = 0; i < 10 && !code; i++) {
      const candidate = String(crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, "0");
      const existing = await this.state.storage.get(`c:${candidate}`);
      if (existing && existing.expiresAt > now) continue;
      const used = await this.state.storage.get(`u:${candidate}`);
      if (used && used.expiresAt > now) continue;
      const tomb = await this.state.storage.get(`x:${candidate}`);
      if (!tomb || tomb.expiresAt <= now) code = candidate;
    }
    if (!code) {
      return Response.json({ error: "busy" }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    const expiresAt = pickup ? Math.min(body.expiresAt, now + 4 * 60 * 60 * 1000) : now + HANDOFF_TTL_MS;
    // 材料の expiresAt は受け取り可否の判定とアラームの掃除に使う。
    await this.state.storage.put(`c:${code}`, { payload: text, expiresAt });
    // 期限切れの墓標：材料が消えた後も、案内期間の間は「期限切れ」と
    // 返せるようにする（中身は持たない）。
    const noticeUntil = expiresAt + HANDOFF_EXPIRED_NOTICE_MS;
    await this.state.storage.put(`x:${code}`, { expiresAt: noticeUntil });
    return Response.json({ code, expiresAt }, { headers: { "Cache-Control": "no-store" } });
  }

  async claimOrRevoke(request, revoke) {
    let body;
    try { body = await request.json(); } catch {
      return Response.json({ error: "bad_request" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
    const raw = body?.code;
    const code = revoke ? (typeof raw === "string" ? raw : "") : String(raw ?? "").replace(/\D/g, "");
    if (!/^\d{4}$/.test(code)) {
      return Response.json({ error: "bad_code" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
    // 総当たりへの歯止め：成否にかかわらず受け取りの試行を数える。
    if (!await this.attemptAllowed(request, "claim")) {
      return Response.json({ error: "limited" }, { status: 429, headers: { "Cache-Control": "no-store" } });
    }
    if (revoke) {
      await this.state.storage.delete([`c:${code}`, `x:${code}`, `u:${code}`]);
      return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
    }
    // 受け取り済みの番号は「番号違い」と区別して返す（控えは元の
    // 期限まで残す）。控えが期限切れなら消して通常の判定に進む。
    const usedKey = `u:${code}`;
    const used = await this.state.storage.get(usedKey);
    if (used) {
      if (typeof used.expiresAt === "number" && used.expiresAt > Date.now()) {
        return Response.json({ error: "used" }, { status: 409, headers: { "Cache-Control": "no-store" } });
      }
      await this.state.storage.delete(usedKey);
    }
    const key = `c:${code}`;
    const tombKey = `x:${code}`;
    const record = await this.state.storage.get(key);
    if (!record) {
      // 材料が既に消えている場合でも、墓標が生きていれば「期限
      // 切れ」と案内する（アラームなどの掃除で材料だけ先に
      // 消えていても、案内が「番号違い」に化けないようにするため）。
      const tomb = await this.state.storage.get(tombKey);
      if (tomb && typeof tomb.expiresAt === "number" && tomb.expiresAt > Date.now()) {
        return Response.json({ error: "expired" }, { status: 410, headers: { "Cache-Control": "no-store" } });
      }
      if (tomb) await this.state.storage.delete(tombKey);
      return Response.json({ error: "not_found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    if (typeof record.expiresAt !== "number" || record.expiresAt <= Date.now()) {
      // 期限切れは「無かった」と区別して返し、その場で消す（画面が
      // 「期限が切れています」と案内できるようにするため）。墓標が
      // 無い古い材料では、ここで墓標も用意して案内期間を揃える。
      await this.state.storage.delete(key);
      const tomb = await this.state.storage.get(tombKey);
      if (!tomb) {
        const base = typeof record.expiresAt === "number" ? record.expiresAt : Date.now();
        const noticeUntil = base + HANDOFF_EXPIRED_NOTICE_MS;
        await this.state.storage.put(tombKey, { expiresAt: noticeUntil });
      }
      return Response.json({ error: "expired" }, { status: 410, headers: { "Cache-Control": "no-store" } });
    }
    let payload = null;
    try { payload = JSON.parse(record.payload); } catch { /* 壊れた材料は error として返す */ }
    if (!payload) {
      return Response.json({ error: "bad_payload" }, { status: 500, headers: { "Cache-Control": "no-store" } });
    }
    if (payload.kind !== "pickup") {
      // 待つココに誤入力しても、かんたんモードで使えるように残す。
      if (body.expect === "pickup") {
        return Response.json({ error: "kind_mismatch" }, { status: 422, headers: { "Cache-Control": "no-store" } });
      }
      // 行き先だけは1回限り。元の期限まで使用済みの控えを残す。
      await this.state.storage.delete(key);
      await this.state.storage.delete(tombKey);
      await this.state.storage.put(usedKey, { expiresAt: record.expiresAt });
    }
    return Response.json({ payload }, { headers: { "Cache-Control": "no-store" } });
  }

  async fetch(request) {
    const pathname = new URL(request.url).pathname;
    if (pathname !== "/api/handoff" && pathname !== "/api/handoff/claim" && pathname !== "/api/handoff/revoke") {
      return Response.json({ error: "not found" }, { status: 404 });
    }
    if (request.method !== "POST") {
      return new Response(null, { status: 405, headers: { Allow: "POST" } });
    }
    try {
      if (pathname === "/api/handoff") return await this.create(request);
      return await this.claimOrRevoke(request, pathname === "/api/handoff/revoke");
    } finally {
      await this.scheduleExpiryAlarm();
    }
  }
}

// /api/rt の条件付き取得（ETag / 304）用に、応答本文から検証子を作る。
// 本文がそのまま材料なので、?trips= などの絞り条件が違えば本文が違い、
// ETag も自然に変わる。本文が一致すれば ETag も一致する。
function etagFor(text) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `"${(h2 >>> 0).toString(16).padStart(8, "0")}${(h1 >>> 0).toString(16).padStart(8, "0")}"`;
}

function etagMatches(header, etag) {
  if (!header) return false;
  return header.split(",").some(part => {
    const value = part.trim().replace(/^W\//, "");
    return value === "*" || value === etag;
  });
}

// Clients only need realtime data for the trips on screen. Filtering here
// keeps each 30-second poll small: no filter = everything (legacy),
// ?alerts=1 = alerts only, ?trips=id,id = just those trips plus alerts.
function sankoBaseId(id) {
  return /^sankobus:.+_\d{8}$/.test(id) ? id.slice(0, -9) : null;
}

function uniqueSankoIds(ids) {
  const unique = new Map();
  for (const id of new Set(ids)) {
    const base = sankoBaseId(id);
    if (base !== null) unique.set(base, unique.has(base) ? null : id);
  }
  return unique;
}

async function filterData(data, url, loadSankoTimetable) {
  if (url.searchParams.has("alerts")) {
    return { trips: {}, alerts: data.alerts, generatedAt: data.generatedAt, feedAt: data.feedAt ?? null };
  }
  const wanted = url.searchParams.get("trips");
  if (!wanted) return data;
  // public/js/realtime.js の refreshRealtime の batchSize と同じ上限。
  const keys = new Set(wanted.split(",").filter(Boolean).slice(0, 300));
  if (!keys.size) return data;
  const trips = {};
  let timetableIds;
  let liveIds;
  for (const key of keys) {
    if (Object.hasOwn(data.trips, key)) {
      trips[key] = data.trips[key];
      continue;
    }
    const base = sankoBaseId(key);
    if (base === null) continue;
    if (timetableIds === undefined) timetableIds = await loadSankoTimetable();
    // 時刻表と実時間情報の両方で候補が一つに絞れる時だけ、
    // 画面が要求した番号で返す。保存済みの便番号はそのまま使う。
    if (timetableIds?.get(base) !== key) continue;
    liveIds ??= uniqueSankoIds(Object.keys(data.trips));
    const id = liveIds.get(base);
    if (id) trips[key] = data.trips[id];
  }
  return { trips, alerts: data.alerts, generatedAt: data.generatedAt, feedAt: data.feedAt ?? null };
}

// ===== 休日当番医（熊本市） =====
// 熊本市医師会の当番医ページ（本日の休日当番医）と、熊本県歯科医師会の
// 休日当番医ページ（当月分）を取得して読み解き、当番医を返す。今日が
// 当番日でない時は、医師会の予定ページから直近の当番日分を返し、
// 前の晩から明日の当番を確認できるようにする（date が対象日）。
// 県の救急医療情報システムはリンクに県の承諾が要るため使わない。
// 当番は日替わりだが日中は変わらないため、応答は Cache API に数時間
// 入れて元サイトへのアクセスを控えめにする。取得や解析が失敗しても
// この経路だけがエラーを返し、アプリ全体は壊れない。
const dutyMedicalUrl = "https://kumamoto-city-medical.com/on_duty.php";
const dutyScheduleUrl = "https://kumamoto-city-medical.com/schedule.php";
const dutyDentalUrl = "https://www.kuma8020.com/touban/";
const dutyCacheTtlSeconds = 3 * 3600;
// キャッシュキーの版。応答の作りを変えたら上げて、古い作りの応答を
// 二度と引かないようにする（2026-12-06: 電話の付け方を直す #284 の
// 前に作られた電話なし応答が、日付だけのキーで残り続けて本番の
// 一部拠点で配信され続けた）。
const dutyCacheVersion = 2;
// 劣化応答（医科が取れているのに電話が1件も無い）用の短い TTL。
// 劣化応答は Cache API に入れず、この短さで返して取り直しを促す。
const dutyDegradedTtlSeconds = 300;
const dutyFetchHeaders = { "User-Agent": "BusDoko/1.0 (+https://norukuma.com)" };

function dutyCellText(html) {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/[\s　]+/g, " ")
    .trim();
}

function dutyRowCells(rowHtml) {
  return [...rowHtml.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)]
    .map(match => dutyCellText(match[1]));
}

// 医師会ページの区ごとの表を読み解く。同じ表が PC 用とモバイル用で
// 2回出るため、施設名＋住所で重複を落とす。列は No／施設名／科目／
// 診療時間／住所（本日ページは末尾に待ち時間が付くことがある）。
// 診療時間の形をしていない行（見出し行など）は捨てる。構造が変わって
// 表が読めなければ空を返す。
export function parseMedicalDutyHtml(html) {
  const entries = [];
  const seen = new Set();
  const wards = [...html.matchAll(/■\s*([^■<]+?)\s*■/g)];
  for (let i = 0; i < wards.length; i++) {
    const ward = wards[i][1].trim();
    const segment = html.slice(wards[i].index, wards[i + 1]?.index ?? html.length);
    for (const row of segment.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
      const cells = dutyRowCells(row[1]);
      if (cells.length < 5) continue;
      const [, name, subject, hours, address] = cells;
      if (!name || !/^\d{1,2}:\d{2}/.test(hours)) continue;
      const key = `${name}:${address}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // 施設名のリンク先（詳細ページ）の番号も拾う。電話番号と
      // お知らせは詳細ページにしか載っていないため、取得時に使う。
      // 詳細ページのファイル名は経路で違う（本日ページは detail.php、
      // 予定ページは detail2.php）ため、リンク先のファイル名も一緒に
      // 拾い、取得時にそのまま使う。
      const detailLink = row[1].match(/(detail2?\.php)\?serialNo=(\d+)/);
      const serial = detailLink?.[2];
      entries.push({
        ward, name, subject, hours, address,
        ...(serial ? { serial, detailPage: detailLink[1] } : {}),
      });
    }
  }
  return entries;
}

// 医科の詳細ページ（detail.php / detail2.php、表組みは同じ）から
// 電話番号と「施設から受診者へのお知らせ」を読み解く。お知らせ末尾の「ホームページはこちら」は
// リンク文字なので落とし、長すぎる文は丸める。
export function parseMedicalDetailHtml(html) {
  const phoneText = dutyCellText(
    html.match(/電話番号<\/th>[\s\S]*?<td[^>]*>([\s\S]*?)<\/td>/)?.[1] ?? "");
  const phone = /^0\d{1,4}-\d{1,4}-\d{4}$/.test(phoneText) ? phoneText : "";
  let notice = dutyCellText(
    html.match(/施設から受診者へのお知らせ<\/th>[\s\S]*?<td[^>]*>([\s\S]*?)<\/td>/)?.[1] ?? "");
  notice = notice.replace(/\s*ホームページはこちら\s*$/, "").trim();
  // 「お知らせはありません」「default_info」は元データの空欄表現
  // （実データで確認）。案内として意味が無いので、お知らせなしにする。
  if (notice === "施設からのお知らせはありません。" || notice === "default_info") notice = "";
  if (notice.length > 200) notice = `${notice.slice(0, 200)}…`;
  return { phone, notice };
}

// 医師会の予定ページ（schedule.php）。日付を選ぶセレクトの先頭
// （selected）の日が、表に出ている直近の当番日。日付はラベルの
// 「2026/12/06」から読み、表は本日ページと同じ parseMedicalDutyHtml
// で読み解く。セレクトが読めなければ date は null にする。
export function parseMedicalScheduleHtml(html) {
  const select = html.match(/<select[^>]*name="search_date"[^>]*>([\s\S]*?)<\/select>/)?.[1] ?? "";
  const options = [...select.matchAll(/<option([^>]*)>([\s\S]*?)<\/option>/g)];
  const chosen = options.find(option => /\bselected\b/.test(option[1])) ?? options[0];
  const dateMatch = chosen ? dutyCellText(chosen[2]).match(/(\d{4})\/(\d{1,2})\/(\d{1,2})/) : null;
  if (!dateMatch) return { date: null, entries: [] };
  const date = `${dateMatch[1]}-${dateMatch[2].padStart(2, "0")}-${dateMatch[3].padStart(2, "0")}`;
  return { date, entries: parseMedicalDutyHtml(html) };
}

const dutySiteBase = "https://kumamoto-city-medical.com/";

// 詳細ページ1件の取得。詳細ページのファイル名は一覧側のリンクに
// 合わせる（本日ページ経由は detail.php、予定ページ経由は
// detail2.php）。失敗しても当番そのものは返すため、取れない
// 施設は null にして呼び出し側で電話・お知らせなしとして扱う。
export async function fetchMedicalDetail(fetcher, serial, detailPage = "detail2.php") {
  try {
    const page = detailPage === "detail.php" ? "detail.php" : "detail2.php";
    const response = await fetcher(
      `${dutySiteBase}${page}?serialNo=${encodeURIComponent(serial)}`,
      { headers: dutyFetchHeaders });
    if (!response?.ok) return null;
    return parseMedicalDetailHtml(await response.text());
  } catch {
    return null;
  }
}

// 歯科医師会ページは月単位の表で、日付の見出し行ごとに各地の当番医が
// 並ぶ。熊本市の行だけを、指定した日付（YYYY-MM-DD）の分返す。
// 診療時間は「10時〜16時」の形なので「10:00~16:00」に直す。
export function parseDentalDutyHtml(html, dateKey) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const entries = [];
  const sections = [...html.matchAll(/<th[^>]*>(\d{4})年(\d{1,2})月(\d{1,2})日[^<]*<\/th>/g)];
  for (let i = 0; i < sections.length; i++) {
    const [, y, m, d] = sections[i];
    if (Number(y) !== year || Number(m) !== month || Number(d) !== day) continue;
    const segment = html.slice(sections[i].index, sections[i + 1]?.index ?? html.length);
    for (const row of segment.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
      const cells = dutyRowCells(row[1]);
      if (cells.length < 5 || cells[0] !== "熊本市") continue;
      const [, name, address, phone, hours] = cells;
      if (!name) continue;
      entries.push({
        name, subject: "歯科", address, phone,
        hours: hours.replace(/(\d{1,2})時/g, "$1:00").replace(/[～〜]/g, "~"),
      });
    }
  }
  return entries;
}

// 住所→座標は国土地理院の住所検索を使う。当番医の小さな診療所は
// 同梱の施設データ（OSM 由来）にほぼ載っていないため、名前照合だけ
// では行き方へつながらない。取れない住所は座標なしで返し、画面側は
// 住所だけの一覧表示にする。結果は当番データごと Cache API に入る
// ため、問い合わせはキャッシュが切れた時だけに限られる。
const dutyGeocodeUrl = "https://msearch.gsi.go.jp/address-search/AddressSearch?q=";

export async function geocodeDutyAddress(fetcher, address) {
  try {
    const response = await fetcher(dutyGeocodeUrl + encodeURIComponent(address),
      { headers: dutyFetchHeaders });
    if (!response?.ok) return null;
    const results = await response.json();
    if (!Array.isArray(results)) return null;
    const normalize = value => value.normalize("NFKC").replace(/\s+/g, "");
    const target = normalize(address);
    const match = results.find(item => typeof item?.properties?.title === "string"
      && normalize(item.properties.title) === target);
    const coordinates = (match ?? results[0])?.geometry?.coordinates;
    if (!Array.isArray(coordinates)) return null;
    const [lon, lat] = coordinates;
    return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
  } catch {
    return null;
  }
}

// ===== 当番医の施設の記憶 =====
// 一度当番になった施設の名前・住所・電話・座標を RtStore に覚え、
// 次に同じ施設が当番になった時は記憶から電話・座標を補い、詳細
// ページの取得と住所検索を省く。元サイトの作りが変わって電話が
// 落ちる事故（2026-12-06 朝、当日ページと予定ページで詳細ページの
// ファイル名が違い、当日分だけ電話が付かなかった）への耐性にもなる。
// 記憶の読み書きは memory 引数（{ load, save }）越しで、記憶が
// 壊れていても従来の取得に倒れて応答全体は落とさない。
// 覚えるのは電話か座標が取れた施設だけ（補えるものの無い施設を
// 覚えても意味が無い）。キーは施設名。
export function dutyFacilityRecord(entry) {
  if (!entry?.name || !entry?.address) return null;
  const record = { name: entry.name, address: entry.address };
  if (entry.phone) record.phone = entry.phone;
  if (Number.isFinite(entry.lat) && Number.isFinite(entry.lon)) {
    record.lat = entry.lat;
    record.lon = entry.lon;
  }
  return record.phone || record.lat !== undefined ? record : null;
}

// 覚えている内容と新しく取得した内容の差分判定。名前・住所・電話・
// 座標のどれか1つでも違えば「変わった」とし、呼び出し側は新しい方で
// 上書きする。欠けている項目は、両方とも欠けていれば同じとみなす。
export function dutyFacilityChanged(remembered, current) {
  if (!remembered || !current) return true;
  for (const field of ["name", "address", "phone", "lat", "lon"]) {
    const a = remembered[field] ?? null;
    const b = current[field] ?? null;
    if (a !== b) return true;
  }
  return false;
}

// 当番医を集める。今日が当番日なら本日ページの分を、そうでなければ
// 予定ページの直近の当番日分を返し、返す date はその対象日になる。
// 医科が取れなければ例外（呼び出し側がエラー応答にする）。歯科は
// 失敗しても医科だけで返し、dentalOk で知らせる。
// 日付は既存の jstDateKey（YYYYMMDD）を YYYY-MM-DD に直して使う。
// memory（任意）は施設の記憶で、住所が一致する施設には電話・座標を
// 先に補う。電話が記憶で補えた医科の施設は詳細ページを取りに行か
// ない（その分お知らせは付かない）。組み立て終わった施設は、
// 新しい施設か内容が変わった分だけ記憶へ書き戻す。
export async function fetchDutyDoctors(fetcher = fetch, nowMs = Date.now(), memory = null) {
  const compact = jstDateKey(nowMs);
  const today = `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`;
  const medicalResponse = await fetcher(dutyMedicalUrl, { headers: dutyFetchHeaders });
  if (!medicalResponse?.ok) throw new Error("当番医ページを取得できませんでした");
  let date = today;
  let medical = parseMedicalDutyHtml(await medicalResponse.text());
  if (!medical.length) {
    // 本日ページに表が無い日は当番日ではない。予定ページから直近の
    // 当番日分を取る（今日より前の日付しか読めなければ使わない）。
    const scheduleResponse = await fetcher(dutyScheduleUrl, { headers: dutyFetchHeaders });
    if (!scheduleResponse?.ok) throw new Error("当番医の予定ページを取得できませんでした");
    const schedule = parseMedicalScheduleHtml(await scheduleResponse.text());
    if (schedule.date && schedule.date >= today && schedule.entries.length) {
      date = schedule.date;
      medical = schedule.entries;
    }
  }
  let dental = [];
  let dentalOk = false;
  try {
    const dentalResponse = await fetcher(dutyDentalUrl, { headers: dutyFetchHeaders });
    if (dentalResponse?.ok) {
      dental = parseDentalDutyHtml(await dentalResponse.text(), date);
      dentalOk = true;
    }
  } catch { /* 歯科だけ失敗しても医科は返す */ }
  const entries = [...medical, ...dental];
  // 施設の記憶を読む。読み取りが失敗しても従来の取得だけで
  // 組み立てる（記憶は補助であって前提にしない）。
  let remembered = new Map();
  if (memory) {
    try { remembered = (await memory.load()) ?? new Map(); } catch { remembered = new Map(); }
  }
  // 住所が一致する施設には、記憶から電話・座標を先に補う。住所が
  // 変わっている施設は引っ越した可能性があるため補わず、詳細取得と
  // 住所検索で取り直して新しい内容で上書きする。
  for (const entry of entries) {
    const known = remembered.get(entry.name);
    if (!known || known.address !== entry.address) continue;
    if (!entry.phone && known.phone) entry.phone = known.phone;
    if (Number.isFinite(known.lat) && Number.isFinite(known.lon)) {
      entry.lat = known.lat;
      entry.lon = known.lon;
    }
  }
  const points = await Promise.all(entries.map(entry =>
    Number.isFinite(entry.lat) && Number.isFinite(entry.lon)
      ? null
      : geocodeDutyAddress(fetcher, entry.address)));
  entries.forEach((entry, index) => {
    if (points[index]) Object.assign(entry, points[index]);
  });
  // 医科の電話番号とお知らせは詳細ページから取る（1日14件ほど。
  // 応答ごと Cache API に入るため、元サイトへの負荷は小さい）。
  // ただし電話が記憶で補えた施設は詳細を取りに行かない（その分、
  // お知らせは付かない）。詳細の番号（serial）とリンク先
  // （detailPage）は取得専用なので、返すデータには残さない。
  const details = await Promise.all(medical.map(entry =>
    entry.serial && !entry.phone ? fetchMedicalDetail(fetcher, entry.serial, entry.detailPage) : null));
  medical.forEach((entry, index) => {
    delete entry.serial;
    delete entry.detailPage;
    const detail = details[index];
    if (!detail) return;
    if (detail.phone) entry.phone = detail.phone;
    if (detail.notice) entry.notice = detail.notice;
  });
  // 組み立て終わった施設を記憶へ書き戻す。書くのは、新しい施設か、
  // 覚えている内容と名前・住所・電話・座標のどれか1つでも違う施設
  // だけ（dutyFacilityChanged で全項目を比べる）。書き込みの失敗で
  // 応答は落とさない。
  if (memory) {
    const changed = [];
    for (const entry of entries) {
      const record = dutyFacilityRecord(entry);
      if (record && dutyFacilityChanged(remembered.get(entry.name), record)) changed.push(record);
    }
    if (changed.length) {
      try { await memory.save(changed); } catch { /* 覚えられなくても応答は返す */ }
    }
  }
  return { date, fetchedAt: nowMs, medical, dental, dentalOk };
}

// 医科が取れているのに電話が1件も無い応答は劣化応答。詳細ページの
// 取得が軒並みこけた時にできて、これを長い TTL でキャッシュすると
// 電話なしのまま配信され続ける（2026-12-06 に実際に起きた）。
export function dutyMedicalPhonesMissing(payload) {
  return payload.medical.length > 0 && !payload.medical.some(entry => entry.phone);
}

// 施設の記憶の読み書きを RtStore の内部エンドポイントへつなぐ。
// バインディングが無い・DO が失敗する時は例外にし、呼び出し側
// （fetchDutyDoctors）が従来の取得に倒れる。
function dutyMemory(env) {
  const stub = env?.RT_STORE?.get(env.RT_STORE.idFromName("global"));
  if (!stub) return null;
  const endpoint = "https://rt.internal/internal/duty-memory";
  return {
    async load() {
      const response = await stub.fetch(endpoint);
      if (!response.ok) throw new Error("当番医の施設の記憶を読めませんでした");
      const json = await response.json();
      return new Map(Object.entries(json.facilities ?? {}));
    },
    async save(records) {
      const response = await stub.fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ records }),
      });
      if (!response.ok) throw new Error("当番医の施設の記憶を書けませんでした");
    },
  };
}

async function dutyResponse(env) {
  // キャッシュキーは版＋JST の日付で分ける。日付が変わったら新しい
  // 対象日を取り直し、深夜をまたいで前日の対象日を出し続けない。
  const cacheKey = new Request(`https://duty.internal/api/duty/v${dutyCacheVersion}/${jstDateKey(Date.now())}`);
  const cache = typeof caches !== "undefined" ? caches.default : null;
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }
  let payload;
  try {
    payload = await fetchDutyDoctors(fetch, Date.now(), dutyMemory(env));
  } catch {
    return Response.json(
      { error: "当番医情報を取得できませんでした" },
      { status: 502, headers: { "Cache-Control": "no-store" } });
  }
  const degraded = dutyMedicalPhonesMissing(payload);
  const response = Response.json(payload, {
    headers: { "Cache-Control": `public, max-age=${degraded ? dutyDegradedTtlSeconds : dutyCacheTtlSeconds}` },
  });
  if (cache && !degraded) await cache.put(cacheKey, response.clone());
  return response;
}

// ===== 防災（気象庁の警報・注意報、熊本市） =====
// 設計書：~/workspace/your_files/busdoko-bousai/design.md。
// 取得元は気象庁ホームページが自身で使っている公開JSON（r8＝現在
// 状態、熊本県 430000）。発表ごとのファイル
// （warning/data/warning/430000.json）は新しい発表が無い期間は古い
// 発表が残ることがあるため使わず、r8 だけを正とする。
// r8 は現象のまとまりごとの最新電文が並ぶ形なので、熊本市
// （二次細分区域 4310000）の kinds をコード単位で集め、同じコードは
// 発表時刻が一番新しい電文を正とする。状態が「発表」「継続」の
// ものだけが有効（「解除」は出さない）。
const bousaiWarningUrl = "https://www.jma.go.jp/bosai/warning/data/r8/430000.json";
const bousaiAreaCode = "4310000";
// 当番医（3時間）と違い、防災は分単位で古くなる。目安5分。
const bousaiCacheTtlSeconds = 300;

// 警報コード→気象庁の正式名称と深刻さ。名称は言い換えずそのまま
// 出す（設計書5章）。special は特別警報と土砂災害危険警報
// （警戒レベル4・5相当）で、帯では紫〜濃赤の一段目立つ扱いにする。
const bousaiWarningKinds = {
  "01": { name: "暴風雪警報", level: "warning" },
  "02": { name: "大雪警報", level: "warning" },
  "03": { name: "大雨警報", level: "warning" },
  "04": { name: "洪水警報", level: "warning" },
  "05": { name: "暴風警報", level: "warning" },
  "07": { name: "波浪警報", level: "warning" },
  "08": { name: "高潮警報", level: "warning" },
  "10": { name: "大雨注意報", level: "advisory" },
  "12": { name: "大雪注意報", level: "advisory" },
  "13": { name: "風雪注意報", level: "advisory" },
  "14": { name: "雷注意報", level: "advisory" },
  "15": { name: "強風注意報", level: "advisory" },
  "16": { name: "波浪注意報", level: "advisory" },
  "17": { name: "融雪注意報", level: "advisory" },
  "18": { name: "洪水注意報", level: "advisory" },
  "19": { name: "高潮注意報", level: "advisory" },
  "20": { name: "濃霧注意報", level: "advisory" },
  "21": { name: "乾燥注意報", level: "advisory" },
  "22": { name: "なだれ注意報", level: "advisory" },
  "23": { name: "低温注意報", level: "advisory" },
  "24": { name: "霜注意報", level: "advisory" },
  "25": { name: "着氷注意報", level: "advisory" },
  "26": { name: "着雪注意報", level: "advisory" },
  "29": { name: "土砂災害注意報", level: "advisory" },
  "32": { name: "暴風特別警報", level: "special" },
  "33": { name: "大雨特別警報", level: "special" },
  "34": { name: "暴風雪特別警報", level: "special" },
  "35": { name: "大雪特別警報", level: "special" },
  "36": { name: "波浪特別警報", level: "special" },
  "37": { name: "高潮特別警報", level: "special" },
  "49": { name: "土砂災害危険警報", level: "special" },
};
const bousaiLevelRank = { special: 3, warning: 2, advisory: 1 };

// r8 の電文一覧から、対象エリアにいま出ている警報・注意報を
// 深刻さ順（同順位は発表時刻の新しい順）に並べて返す。
export function parseBousaiWarnings(reports, areaCode = bousaiAreaCode) {
  if (!Array.isArray(reports)) return [];
  const byCode = new Map();
  for (const report of reports) {
    const items = report?.warning?.class20Items;
    if (!Array.isArray(items)) continue;
    const area = items.find(item => item?.areaCode === areaCode);
    if (!area || !Array.isArray(area.kinds)) continue;
    for (const kind of area.kinds) {
      if (!kind?.code) continue;
      const prev = byCode.get(kind.code);
      const prevTime = prev ? Date.parse(prev.reportDatetime) : NaN;
      const thisTime = Date.parse(report.reportDatetime);
      if (prev && Number.isFinite(prevTime) && Number.isFinite(thisTime) && prevTime > thisTime) continue;
      byCode.set(kind.code, {
        code: kind.code,
        status: kind.status,
        reportDatetime: report.reportDatetime ?? null,
        headlineText: report.headlineText ?? "",
        office: report.publishingOffice ?? "",
      });
    }
  }
  return [...byCode.values()]
    .filter(warning => warning.status === "発表" || warning.status === "継続")
    .map(warning => {
      // 表に無いコードは名前を捏造せず、一般名＋注意報扱いで残す
      // （出ている事実自体は落とさない）。
      const kind = bousaiWarningKinds[warning.code] ?? { name: "警報・注意報", level: "advisory" };
      return {
        code: warning.code,
        name: kind.name,
        level: kind.level,
        status: warning.status,
        reportDatetime: warning.reportDatetime,
        headlineText: warning.headlineText,
        office: warning.office,
      };
    })
    .sort((a, b) =>
      bousaiLevelRank[b.level] - bousaiLevelRank[a.level]
      || (Date.parse(b.reportDatetime) || 0) - (Date.parse(a.reportDatetime) || 0));
}

export async function fetchBousaiWarnings(fetcher = fetch, nowMs = Date.now()) {
  const response = await fetcher(bousaiWarningUrl, { headers: dutyFetchHeaders });
  if (!response?.ok) throw new Error("気象庁の警報・注意報を取得できませんでした");
  const reports = await response.json();
  return { fetchedAt: nowMs, areaCode: bousaiAreaCode, warnings: parseBousaiWarnings(reports) };
}

async function bousaiResponse() {
  const cacheKey = new Request("https://bousai.internal/api/bousai/v1");
  const cache = typeof caches !== "undefined" ? caches.default : null;
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }
  let payload;
  try {
    payload = await fetchBousaiWarnings(fetch, Date.now());
  } catch {
    // 失敗時はエラー表示にせず「帯なし」を返す（設計書4章：失敗＝
    // 沈黙）。「発表されていません」と偽る表示もしないので、返す
    // のは単なる空の一覧。失敗応答はキャッシュしない。
    return Response.json(
      { fetchedAt: Date.now(), areaCode: bousaiAreaCode, warnings: [] },
      { headers: { "Cache-Control": "no-store" } });
  }
  const response = Response.json(payload, {
    headers: { "Cache-Control": `public, max-age=${bousaiCacheTtlSeconds}` },
  });
  if (cache) await cache.put(cacheKey, response.clone());
  return response;
}

// ===== 今日の天気（気象庁・熊本地方） =====
const weatherForecastUrl = "https://www.jma.go.jp/bosai/forecast/data/forecast/430000.json";
const weatherCacheTtlSeconds = 1800;

export function parseWeatherForecast(forecast, nowMs) {
  const report = Array.isArray(forecast) ? forecast[0] : null;
  const series = report?.timeSeries?.[0];
  if (!Array.isArray(report?.timeSeries) || !Array.isArray(series?.timeDefines)
    || !Array.isArray(series.areas) || !Number.isFinite(nowMs)) return null;

  const area = series.areas.find(entry => entry?.area?.code === "430010");
  const codes = area?.weatherCodes;
  if (!Array.isArray(codes) || codes.length !== series.timeDefines.length) return null;

  const times = series.timeDefines.map(time => typeof time === "string" ? Date.parse(time) : NaN);
  if (!times.every(Number.isFinite)) return null;
  const today = jstDateKey(nowMs);
  const index = times.findIndex(time => jstDateKey(time) === today);
  const weatherCode = codes[index];
  const { reportDatetime, publishingOffice: office } = report;
  if (typeof weatherCode !== "string" || !/^\d{3}$/.test(weatherCode)
    || typeof reportDatetime !== "string" || !Number.isFinite(Date.parse(reportDatetime))
    || typeof office !== "string" || !office.trim()) return null;

  const date = `${today.slice(0, 4)}-${today.slice(4, 6)}-${today.slice(6, 8)}`;
  const tomorrow = jstDateKey(nowMs + 86400000);
  const nextCode = codes[times.findIndex(time => jstDateKey(time) === tomorrow)];
  const tomorrowCode = typeof nextCode === "string" && /^\d{3}$/.test(nextCode) ? nextCode : null;
  const pop = maxDailyPop(report.timeSeries[1], today);
  return { date, weatherCode, tomorrowCode, pop, reportDatetime, office };
}

function maxDailyPop(series, today) {
  if (!Array.isArray(series?.areas) || !Array.isArray(series.timeDefines)) return null;
  const pops = series.areas.find(entry => entry?.area?.code === "430010")?.pops;
  if (!Array.isArray(pops) || pops.length !== series.timeDefines.length) return null;

  let max = null;
  for (const [i, value] of pops.entries()) {
    if (typeof value !== "string" || !/^\d+$/.test(value) || Number(value) > 100) continue;
    const time = series.timeDefines[i];
    const ms = typeof time === "string" ? Date.parse(time) : NaN;
    if (Number.isFinite(ms) && jstDateKey(ms) === today) max = Math.max(max ?? 0, Number(value));
  }
  return max;
}

async function fetchWeatherForecast(fetcher, nowMs) {
  const response = await fetcher(weatherForecastUrl, { headers: dutyFetchHeaders });
  if (!response?.ok) throw new Error("気象庁の天気予報を取得できませんでした");
  const forecast = parseWeatherForecast(await response.json(), nowMs);
  return forecast ? { ...forecast, fetchedAt: nowMs } : null;
}

async function weatherResponse() {
  const nowMs = Date.now();
  const cacheKey = new Request(`https://weather.internal/api/weather/v2/${jstDateKey(nowMs)}`);
  const cache = typeof caches !== "undefined" ? caches.default : null;
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }
  let payload;
  try {
    payload = await fetchWeatherForecast(fetch, nowMs);
  } catch {
    // 取得や JSON の読み取りに失敗したら行を隠す。
  }
  if (!payload) {
    return Response.json({ weatherCode: null }, { headers: { "Cache-Control": "no-store" } });
  }
  const response = Response.json(payload, {
    headers: { "Cache-Control": `public, max-age=${weatherCacheTtlSeconds}` },
  });
  if (cache) await cache.put(cacheKey, response.clone());
  return response;
}

// ===== 避難所（熊本県防災ポータル「防災情報くまもと」） =====
// 本筋は「その災害で実際に開設された避難所」。熊本市自身が開設
// 状況の確認先として案内している県ポータルが、自サイトの表示用に
// 公開している静的JSON（/data/shelter/shelter.json、全県分）を
// Worker で取得し、熊本市分だけに絞り、開設判定まで済ませて返す。
// 開設の有無は shelterStartTimestamp / shelterEndTimestamp
// （日本時間の "YYYY-MM-DD HH:mm:ss"、終了が空＝開設中）で判定
// する。開設中が1件も無い時は、同じデータに含まれる指定避難所・
// 指定緊急避難場所の一覧を返すが、画面側では「指定」と明示して
// 開設中と誤認させない（開設状況は県ポータルで確認する案内つき）。
// 市ポータル（Salesforce）の開設一覧はJSリモーティング経由で
// しか取れず、公開フィードは無いため使わない。
const shelterDataUrl = "https://portal.bousai.pref.kumamoto.jp/data/shelter/shelter.json";
const shelterCityName = "熊本市";
const shelterPortalUrl = "https://portal.bousai.pref.kumamoto.jp/sp.html?p=evacuation%2Fshelter&municipalityCd=431001";
// 開設状況は災害中に分単位で変わる。防災の帯と同じ目安5分。
const shelterCacheVersion = 1;
const shelterCacheTtlSeconds = 300;
// 混雑状況コード→県ポータルの表示名（1=平常 2=やや混雑 3=混雑
// 9=不明）。不明（9）と欠損は出さない。
const shelterCrowdedLabels = { 1: "平常", 2: "やや混雑", 3: "混雑" };
// 災害種別フラグ→表示名（県ポータルの項目名に合わせる）。
const shelterHazardFlags = [
  ["floodShFlg", "洪水"],
  ["sedimentDisasterShFlg", "土砂災害"],
  ["stormSurgeShFlg", "高潮"],
  ["earthquakeShFlg", "地震"],
  ["tsunamiShFlg", "津波"],
  ["landsideWaterShFlg", "内水氾濫"],
];

// 県ポータルの時刻（日本時間・タイムゾーン表記なし）をミリ秒に
// する。読めない時は null。
function shelterParseJst(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Date.parse(`${value.trim().replace(" ", "T")}+09:00`);
  return Number.isFinite(parsed) ? parsed : null;
}

// 重複判定のキー。同じ施設が複数行あっても1件にまとめるための
// 正規化（空白と括弧・ヶ/ケのゆれを寄せる）。
function shelterFacilityKey(name, address) {
  const normalize = text => String(text ?? "")
    .replace(/[　\s]/g, "")
    .replace(/ヶ/g, "ケ")
    .replace(/（/g, "(")
    .replace(/）/g, ")");
  return `${normalize(name)}|${normalize(address)}`;
}

// 県ポータルの全県データから熊本市分を抜き、重複を1件にまとめて
// （種別などの情報は落とさず合成する）、開設中の一覧と指定
// 避難所・指定緊急避難場所の一覧を作る。
export function parsePrefShelters(payload, nowMs = Date.now()) {
  const items = Array.isArray(payload?.items) ? payload.items : [];
  const byKey = new Map();
  for (const item of items) {
    if (!item || item.municipalityName !== shelterCityName) continue;
    // 県ポータルが公開対象にしていない施設は出さない。
    if (item.publicFlg !== "1" || item.availableFlg !== "1") continue;
    const name = String(item.name ?? "").trim();
    const address = String(item.address ?? "").trim();
    const lat = Number(item.latitude);
    const lon = Number(item.longitude);
    if (!name || !address || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const hazards = shelterHazardFlags
      .filter(([flag]) => item[flag] === "1")
      .map(([, label]) => label);
    const startedAt = shelterParseJst(item.shelterStartTimestamp);
    const endedAt = shelterParseJst(item.shelterEndTimestamp);
    const open = startedAt !== null && startedAt <= nowMs && (endedAt === null || endedAt > nowMs);
    const crowded = open ? (shelterCrowdedLabels[item.crowdedStatus] ?? null) : null;
    const key = shelterFacilityKey(name, address);
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, {
        name,
        address,
        lat: Math.round(lat * 1e5) / 1e5,
        lon: Math.round(lon * 1e5) / 1e5,
        designated: item.designatedEvacShFlg === "1",
        emergency: item.edesignatedEvacShFlg === "1",
        hazards,
        open,
        startedAt: open ? startedAt : null,
        crowded,
      });
      continue;
    }
    // 重複行の合成：指定の種別・災害種別は落とさず寄せ、開設は
    // どちらか開いていれば開設中（開始は早い方）、混雑は分かる
    // 方を残す。
    prev.designated = prev.designated || item.designatedEvacShFlg === "1";
    prev.emergency = prev.emergency || item.edesignatedEvacShFlg === "1";
    prev.hazards = [...new Set([...prev.hazards, ...hazards])];
    if (open) {
      prev.startedAt = prev.open ? Math.min(prev.startedAt, startedAt) : startedAt;
      prev.open = true;
      prev.crowded = prev.crowded ?? crowded;
    }
  }
  const facilities = [...byKey.values()];
  return {
    open: facilities
      .filter(facility => facility.open)
      .map(({ name, address, lat, lon, startedAt, crowded }) =>
        ({ name, address, lat, lon, startedAt, crowded })),
    shelters: facilities
      .filter(facility => facility.designated || facility.emergency)
      .map(({ name, address, lat, lon, designated, emergency, hazards }) =>
        ({ name, address, lat, lon, designated, emergency, hazards })),
  };
}

export async function fetchShelters(fetcher = fetch, nowMs = Date.now()) {
  const response = await fetcher(shelterDataUrl, { headers: dutyFetchHeaders });
  if (!response?.ok) throw new Error("県ポータルの避難所データを取得できませんでした");
  const payload = await response.json();
  return { fetchedAt: nowMs, portalUrl: shelterPortalUrl, ...parsePrefShelters(payload, nowMs) };
}

async function sheltersResponse() {
  const cacheKey = new Request(`https://shelters.internal/api/shelters/v${shelterCacheVersion}`);
  const cache = typeof caches !== "undefined" ? caches.default : null;
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }
  let payload;
  try {
    payload = await fetchShelters(fetch, Date.now());
  } catch {
    // 失敗時は「開設なし」と偽らず、データ自体が無いことを返す
    // （fetchedAt が null の間、画面側は入口を出さない）。
    return Response.json(
      { fetchedAt: null, portalUrl: shelterPortalUrl, open: [], shelters: [] },
      { headers: { "Cache-Control": "no-store" } });
  }
  const response = Response.json(payload, {
    headers: { "Cache-Control": `public, max-age=${shelterCacheTtlSeconds}` },
  });
  if (cache) await cache.put(cacheKey, response.clone());
  return response;
}

// バス停の座標は10分、遅れの集計結果は60秒、車両位置は30秒、Worker 内で使い回す。
let delayMapStopsCache = { at: 0, stops: null };
const delayMapResultCache = { ttl: 60, body: null };
const radarResultCache = { ttl: 30, body: null };
const delayMapStopsTtlMs = 10 * 60 * 1000;

let radarTripsCache;
async function radarTrips(env, requestUrl) {
  if (radarTripsCache && Date.now() - radarTripsCache.at < delayMapStopsTtlMs) return radarTripsCache.data;
  try {
    const asset = await env.ASSETS.fetch(new Request(new URL("/trips-lite.json", requestUrl.origin)));
    if (!asset.ok) return null;
    const data = await asset.json();
    radarTripsCache = { at: Date.now(), data };
    return data;
  } catch {
    return null; // 行き先が取得できなくても位置は表示する。
  }
}

async function delayMapStops(env, requestUrl) {
  const nowMs = Date.now();
  if (delayMapStopsCache.stops && nowMs - delayMapStopsCache.at < delayMapStopsTtlMs) {
    return delayMapStopsCache.stops;
  }
  const [lite, { geo }] = await Promise.all(["/stops-lite.json", "/stops-geo.json"].map(async path => {
    const asset = await env.ASSETS.fetch(new Request(new URL(path, requestUrl.origin)));
    if (!asset.ok) throw new Error("遅れマップのデータを取得できませんでした");
    return asset.json();
  }));
  // build-lite.mjs は停留所と座標を同じ順序で出力する。
  if (!Array.isArray(lite.stops) || !lite.stops.length ||
      !Array.isArray(geo) || geo.length !== lite.stops.length) {
    throw new Error("遅れマップのデータが不正です");
  }
  const stops = lite.stops.map((stop, i) => {
    const point = geo[i];
    if (!stop?.id || !Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) {
      throw new Error("遅れマップのデータが不正です");
    }
    return { id: stop.id, lat: point[0], lon: point[1] };
  });
  delayMapStopsCache = { at: nowMs, stops };
  return stops;
}

export async function scoreForecastDate(env, targetDate) {
  const store = env.DELAY_RECORD_STORE.get(env.DELAY_RECORD_STORE.idFromName("global"));
  for (const slot of FORECAST_SLOTS) {
    const query = new URLSearchParams({ date: targetDate, slot });
    const response = await store.fetch(new Request(`https://records.internal/forecast-check?${query}`));
    if (!response.ok) throw new Error(`forecast-check: HTTP ${response.status}`);
    const { basedOnDays, forecastStops, actualStops } = await response.json();
    if (basedOnDays < 2) continue;
    const stops = await delayMapStops(env, new URL("https://norukuma.com/delay-map"));
    const forecast = aggregateForecast(forecastStops, stops).areas;
    const actual = aggregateForecast(actualStops, stops, { minDays: 1, minCount: 5 }).areas;
    const scores = [];
    for (const { name, grade: forecastGrade } of forecast) {
      const actualGrade = actual.find(area => area.name === name)?.grade;
      if (forecastGrade && actualGrade) {
        scores.push({ area: name, forecastGrade, actualGrade, hit: forecastGrade === actualGrade });
      }
    }
    if (!scores.length) continue;
    const result = await store.fetch(new Request("https://records.internal/forecast-score-record", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date: targetDate, slot, scores }),
    }));
    if (!result.ok) throw new Error(`forecast-score-record: HTTP ${result.status}`);
  }
}

async function currentFeed(env) {
  if (!env.DELAY_RECORD_STORE) return { feedStatus: "ok" };
  try {
    const store = env.DELAY_RECORD_STORE.get(env.DELAY_RECORD_STORE.idFromName("global"));
    const response = await store.fetch(new Request("https://records.internal/feed"));
    if (!response.ok) throw new Error(`feed status HTTP ${response.status}`);
    return await response.json();
  } catch (error) {
    console.error(error);
    return {};
  }
}

async function delayMapResponse(env, requestUrl) {
  try {
    if (requestUrl.pathname === "/api/delay-map/forecast-score") {
      const store = env.DELAY_RECORD_STORE.get(env.DELAY_RECORD_STORE.idFromName("global"));
      const response = await store.fetch(new Request("https://records.internal/forecast-score-summary"));
      if (!response.ok) throw new Error("採点結果を取得できませんでした");
      const summary = await response.json();
      if (!Number.isInteger(summary.total) || !Number.isInteger(summary.hits)) {
        throw new Error("採点結果が不正です");
      }
      return Response.json(summary);
    }
    if (requestUrl.pathname === "/api/delay-map/forecast") {
      const slot = requestUrl.searchParams.get("slot");
      if (!FORECAST_SLOTS.includes(slot)) {
        return Response.json({ error: "時間帯を指定してください" }, { status: 400 });
      }
      const store = env.DELAY_RECORD_STORE.get(env.DELAY_RECORD_STORE.idFromName("global"));
      const response = await store.fetch(new Request(`https://records.internal/forecast?slot=${slot}`));
      if (!response.ok) throw new Error("遅れの記録を取得できませんでした");
      const { targetDate, weekday, stops, basedOnDays } = await response.json();
      if (!Number.isInteger(basedOnDays) || !Array.isArray(stops)) throw new Error("遅れの記録が不正です");
      const forecast = basedOnDays < 2 ? { cells: [], areas: [] }
        : aggregateForecast(stops, await delayMapStops(env, requestUrl));
      return Response.json({ targetDate, weekday, slot, ...forecast, basedOnDays });
    }
    if (requestUrl.pathname === "/api/delay-map/usual") {
      const band = requestUrl.searchParams.get("band");
      if (!Object.hasOwn(USUAL_BANDS, band)) {
        return Response.json({ error: "時間帯を指定してください" }, { status: 400 });
      }
      const store = env.DELAY_RECORD_STORE.get(env.DELAY_RECORD_STORE.idFromName("global"));
      const response = await store.fetch(new Request(`https://records.internal/usual?band=${band}&days=${USUAL_DAYS}`));
      if (!response.ok) throw new Error("遅れの記録を取得できませんでした");
      const { stops: rows, daysRecorded } = await response.json();
      if (!Array.isArray(rows) || rows.some(row => !row.stopId || !Number.isInteger(row.days)
          || !Number.isFinite(row.avgMaxSec) || !Number.isFinite(row.peakMaxSec))) {
        throw new Error("遅れの記録が不正です");
      }
      const cells = aggregateUsualCells(rows, await delayMapStops(env, requestUrl));
      return Response.json({ mode: "usual", band, days: USUAL_DAYS, daysRecorded, generatedAt: Date.now(), cells },
        { headers: { "Cache-Control": "public, max-age=300" } });
    }
    // Cloudflare のエッジキャッシュ（データセンター単位で共有）。
    // Worker のモジュール変数は実行場所ごとに分かれるため、こちらが
    // 本命。テスト環境（Node）には caches が無いので、その時は飛ばす。
    const edgeCache = typeof caches !== "undefined" ? caches.default : null;
    const cacheKey = edgeCache ? new Request(new URL(requestUrl.pathname, requestUrl.origin)) : null;
    if (edgeCache) {
      const hit = await edgeCache.match(cacheKey);
      if (hit) return hit;
    }
    const radar = requestUrl.pathname === "/api/radar";
    const memo = radar ? radarResultCache : delayMapResultCache;
    const headers = { "Cache-Control": "public, max-age=" + memo.ttl };
    if (memo.body && Date.now() - memo.body.generatedAt < memo.ttl * 1000) {
      return Response.json(memo.body, { headers });
    }
    const stub = env.RT_STORE.get(env.RT_STORE.idFromName("global"));
    const rtPromise = stub.fetch(new Request("https://rt.internal/api/rt"));
    const [rt, lookup, feed] = await Promise.all([
      rtPromise, radar ? radarTrips(env, requestUrl) : delayMapStops(env, requestUrl),
      radar ? null : currentFeed(env),
    ]);
    if (!rt.ok) throw new Error("遅れマップのデータを取得できませんでした");
    const stale = rt.headers.get("X-RT-Stale") === "1";
    const { trips, feedAt, generatedAt: snapshotAt } = await rt.json();
    if (!trips || typeof trips !== "object" || Array.isArray(trips)) {
      throw new Error("遅れマップのデータが不正です");
    }
    const now = Date.now();
    // RT は秒、地図はミリ秒。鮮度と集計窓は更新失敗時も現在時刻で判定する。
    const observedAt = Number.isFinite(feedAt) && feedAt > 0 ? feedAt : snapshotAt;
    if (stale && !(Number.isFinite(observedAt) && observedAt > 0)) throw new Error("観測時刻がありません");
    const generatedAt = stale ? observedAt * 1000 : now;
    const body = radar
      ? { generatedAt, vehicles: radarVehicles(trips, lookup, now / 1000) }
      : { generatedAt, ...feed, cells: aggregateDelayCells(trips, lookup, now / 1000) };
    if (stale) {
      return Response.json({ ...body, stale: true },
        { headers: { "Cache-Control": "no-store", "X-RT-Stale": "1" } });
    }
    memo.body = body;
    const response = Response.json(memo.body, { headers });
    if (edgeCache) await edgeCache.put(cacheKey, response.clone());
    return response;
  } catch {
    return Response.json({ error: "遅れマップのデータを取得できませんでした" },
      { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}

// 動画（.mp4）の静的配信は Range（途中からの部分取得）に対応する。
// env.ASSETS.fetch は Range を解釈せず常に全量を返すため、動画だけ
// Worker 側で範囲を切り出して 206 で返す。解釈できない Range は
// 無視して全量を返す（RFC 9110 で許容される扱い）。
async function videoAssetResponse(env, request) {
  const asset = await env.ASSETS.fetch(new Request(request.url, { method: "GET" }));
  if (!asset.ok) return asset;
  const headers = new Headers(asset.headers);
  headers.set("Accept-Ranges", "bytes");
  if (request.method === "HEAD") {
    return new Response(null, { status: asset.status, headers });
  }
  const rangeHeader = request.headers.get("Range");
  if (!rangeHeader) return new Response(asset.body, { status: asset.status, headers });
  const body = await asset.arrayBuffer();
  const size = body.byteLength;
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match || (match[1] === "" && match[2] === "")) {
    return new Response(body, { status: asset.status, headers });
  }
  let start, end;
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (suffix === 0) {
      headers.set("Content-Range", `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
    if (start >= size || start > end) {
      headers.set("Content-Range", `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
  }
  headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  headers.set("Content-Length", String(end - start + 1));
  return new Response(body.slice(start, end + 1), { status: 206, headers });
}

export default {
  async fetch(request, env) {
    const requestUrl = new URL(request.url);
    if (requestUrl.protocol === "http:" && requestUrl.hostname === "norukuma.com") {
      requestUrl.protocol = "https:";
      requestUrl.port = "";
      return Response.redirect(requestUrl, 301);
    }
    if (requestUrl.pathname === "/mcp") {
      const ip = request.headers.get("CF-Connecting-IP");
      if (env.MCP_RATE_LIMITER && ip) {
        const { success } = await env.MCP_RATE_LIMITER.limit({ key: ip });
        if (!success) return Response.json({ error: "Too many requests" }, { status: 429 });
      }
      return handleMcp(request, env);
    }
    if (requestUrl.pathname === "/.well-known/openai-apps-challenge") {
      return new Response(env.OPENAI_APPS_CHALLENGE || null, {
        status: env.OPENAI_APPS_CHALLENGE ? 200 : 404,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
    if (requestUrl.pathname === "/api/duty") {
      if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
      return dutyResponse(env);
    }
    if (requestUrl.pathname === "/api/bousai") {
      if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
      return bousaiResponse();
    }
    if (requestUrl.pathname === "/api/weather") {
      if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
      return weatherResponse();
    }
    if (requestUrl.pathname === "/api/shelters") {
      if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
      return sheltersResponse();
    }
    if (requestUrl.pathname === "/api/push/key") {
      if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
      const enabled = pushConfigured(env);
      return Response.json(
        { enabled, publicKey: enabled ? env.VAPID_PUBLIC_KEY : null },
        { headers: { "Cache-Control": "no-store" } });
    }
    if (requestUrl.pathname === "/api/push/subscribe") {
      const stub = env.PUSH_STORE.get(env.PUSH_STORE.idFromName("global"));
      return stub.fetch(request);
    }
    if (requestUrl.pathname === "/api/timetable-recovery") {
      if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET", "Cache-Control": "no-store" } });
      // SW を通さず、許可した分割ファイルだけを取り直す。
      const file = requestUrl.searchParams.get("file");
      if (!/^(?:stops-(?:lite|routes|geo)|fares|trip-map|route-map|times-chunks\/times-\d+|trips-chunks\/trips-\d+)\.json$/.test(file)) {
        return new Response(null, { status: 400, headers: { "Cache-Control": "no-store" } });
      }
      const asset = await env.ASSETS.fetch(new Request(new URL("/" + file, requestUrl.origin)));
      if (!asset.ok) return new Response(null, { status: 502, headers: { "Cache-Control": "no-store" } });
      const headers = new Headers(asset.headers);
      headers.set("Cache-Control", "no-store");
      headers.set("Content-Type", "application/json");
      return new Response(asset.body, { status: 200, headers });
    }
    if (requestUrl.pathname === "/api/visit") {
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      const stub = env.RT_STORE.get(env.RT_STORE.idFromName("global"));
      return stub.fetch(request);
    }
    if (requestUrl.pathname === "/api/handoff" || requestUrl.pathname === "/api/handoff/claim" || requestUrl.pathname === "/api/handoff/revoke") {
      // 番号で渡す受け渡し（発行・受け取り・破棄）。接続元 IP の引き継ぎが
      // 要るため、元のリクエストをそのまま DO へ渡す。
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      const stub = env.HANDOFF_STORE.get(env.HANDOFF_STORE.idFromName("global"));
      return stub.fetch(request);
    }
    if (requestUrl.pathname === "/api/radar" || requestUrl.pathname === "/api/delay-map" ||
        requestUrl.pathname === "/api/delay-map/usual" || requestUrl.pathname === "/api/delay-map/forecast" ||
        requestUrl.pathname === "/api/delay-map/forecast-score") {
      if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
      return delayMapResponse(env, requestUrl);
    }
    if (["/api/delay-record", "/api/delay-record/weekly", "/api/delay-record/daily"].includes(requestUrl.pathname)) {
      if (request.method !== "GET") {
        const headers = new Headers({ Allow: "GET" });
        if (requestUrl.pathname.endsWith("/daily")) headers.set("Cache-Control", "no-store");
        return new Response(null, { status: 405, headers });
      }
      const store = env.DELAY_RECORD_STORE.get(env.DELAY_RECORD_STORE.idFromName("global"));
      requestUrl.pathname = requestUrl.pathname.slice("/api/delay-record".length) || (
        requestUrl.searchParams.has("trips") ? "/detail" : "/summary");
      return store.fetch(new Request(requestUrl));
    }
    if (requestUrl.pathname === "/api/predcheck") {
      if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
      const store = env.PREDCHECK_STORE.get(env.PREDCHECK_STORE.idFromName("global"));
      return store.fetch(request);
    }
    if (requestUrl.pathname.endsWith(".mp4")
      && (request.method === "GET" || request.method === "HEAD")) {
      return videoAssetResponse(env, request);
    }
    if (requestUrl.pathname !== "/api/rt" && requestUrl.pathname !== "/api/diag"
      && requestUrl.pathname !== "/api/visits") return env.ASSETS.fetch(request);
    if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
    const stub = env.RT_STORE.get(env.RT_STORE.idFromName("global"));
    return stub.fetch(request);
  },

  // 毎分の Cron: PushStore に未送信の購読を走査させ、購読ごとの通知時刻
  // （発車の5・10・15分前、未指定時は10分前）に達した対象へ通知を送る。
  async scheduled(event, env, ctx) {
    const scheduled = new Date(event.scheduledTime);
    if (scheduled.getUTCMinutes() % 5 === 0) {
      const store = env.PREDCHECK_STORE.get(env.PREDCHECK_STORE.idFromName("global"));
      ctx.waitUntil(store.fetch(new Request("https://predcheck.internal/sample", { method: "POST" })).then(response => {
        if (!response.ok) throw new Error(`predcheck: HTTP ${response.status}`);
      }));
      if (env.DELAY_RECORD_STORE) {
        const records = env.DELAY_RECORD_STORE.get(env.DELAY_RECORD_STORE.idFromName("global"));
        ctx.waitUntil(records.fetch(new Request("https://delay-record.internal/sample", { method: "POST" })).then(response => {
          if (!response.ok) throw new Error(`delay-record: HTTP ${response.status}`);
        }));
        // JST 0:00・0:05・0:10 に前日分だけを採点する。
        if (scheduled.getUTCHours() === 15 && scheduled.getUTCMinutes() <= 10) {
          const yesterday = jstDateKey(event.scheduledTime - 86400000);
          ctx.waitUntil(scoreForecastDate(env, yesterday).catch(error => console.error("forecast-score", error)));
        }
      }
    }
    // 運行情報（RtStore）も毎分温める。静かな時間帯に利用者の
    // 呼び出し（特にプラグインの初回）が取り込み待ちにならない
    // よう、手元の写しを新しい状態に保つ。応答は待たず、失敗は
    // 記録だけに留める（通知の送信を遅らせない）。
    if (env.RT_STORE) {
      const rtStub = env.RT_STORE.get(env.RT_STORE.idFromName("global"));
      ctx.waitUntil(rtStub.fetch(new Request("https://rt.internal/internal/refresh", { method: "POST" }))
        .then(response => { if (!response.ok) throw new Error(`rt-warm: HTTP ${response.status}`); })
        .catch(error => console.error("rt-warm", error)));
    }
    const stub = env.PUSH_STORE.get(env.PUSH_STORE.idFromName("global"));
    await stub.fetch(new Request("https://push.internal/api/push/run", { method: "POST" }));
  },
};
