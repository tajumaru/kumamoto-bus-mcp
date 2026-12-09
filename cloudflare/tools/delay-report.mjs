// Kumamoto BusDoko 遅れ分析レポート。
// 本番 https://norukuma.com/api/rt（現在のスナップショット）と
// 時刻表データ（data.json / trip-map.json）から、「今の遅れ」と
// 「いつもの傾向」を路線・方面ごとに集計した Markdown を1枚出す。
//
// 使い方: node cloudflare/tools/delay-report.mjs > report.md
// 蓄積先: BUSDOKO_SAMPLES_PATH（既定: このスクリプトの隣の data/samples.jsonl）
//
// 設計メモ:
// - 便ごとの遅れサンプルは Worker の tripDelaySample と同じ定義
//   （便全体の delay があればそれ、無ければ停留所ごとの delay の中央値）。
//   中央値は Worker と同じ「ソートして floor(n/2) 番目」（偶数件では上側）。
// - RT 便ID → 静的便の対応は trip-map.json（アプリが使う正規の対応表）だけを使う。
//   対応が取れない便は「対応不明」として件数だけ数え、推測で埋めない。
// - data.json / trip-map.json は毎回本番から取得し、版の一致を確認する。
// - 傾向の判定（観測5日以上・平均3分以上）と保持窓（直近14暦日）は
//   Worker の trends と同じ条件。Actions の実行環境は使い捨てなので、
//   samples.jsonl は actions/cache で引き継ぐ。毎晩走るため失効しにくく、
//   欠落・破損時はゼロから記録を再開し、影響は傾向表示が若返るだけ。
// - 区間分析: 隣り合う停留所ペアごとに「遅れの増え幅」を集計し、
//   どの区間で遅れが育つかを見る。蓄積行には区間サンプル（segs）と
//   その時刻の熊本の雨の印（rain、Open-Meteo の公開JSON）も残す。
// - アプリ本体・本番には一切変更を加えない（読み取りのみ）。

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const BASE_URL = "https://norukuma.com";
const ROOT = dirname(fileURLToPath(import.meta.url));
const SAMPLES_PATH = process.env.BUSDOKO_SAMPLES_PATH ?? join(ROOT, "data", "samples.jsonl");

const AGENCY_NAMES = {
  dentetsu: "熊本電鉄バス",
  kumabus: "熊本バス",
  sankobus: "産交バス",
  toshibus: "熊本都市バス",
};
const AGENCY_ORDER = ["dentetsu", "kumabus", "sankobus", "toshibus"];

// Worker の trends と同じ条件
const TREND_MIN_DAYS = 5;
const TREND_MIN_AVG_SEC = 180;
const TREND_KEEP_DAYS = 14;

const ROUTE_RANK_LIMIT = 15;
const ROUTE_RANK_MIN_TRIPS = 2; // 1便だけの路線はトップ便一覧に任せる
const TOP_TRIPS_LIMIT = 10;
const TREND_RANK_LIMIT = 30;

// 区間分析: 隣り合う停留所ペアの「遅れの増え幅」を集計する。
// 件数が少ない区間はノイズとしてランキングから外す（件数だけ注記する）。
const SEG_MIN_COUNT = 3;
const SEG_RANK_LIMIT = 15;

// 雨の印: その時刻に熊本で雨が降っていたかを公開JSON（Open-Meteo）で機械的に付ける。
// 座標は熊本市中心。判定は current.precipitation > 0 で「雨」。
// 取得できなかった時は raining: null（不明）として正直に残す。
const RAIN_LAT = 32.803;
const RAIN_LON = 130.708;
const RAIN_URL = `https://api.open-meteo.com/v1/forecast?latitude=${RAIN_LAT}&longitude=${RAIN_LON}` +
  `&current=precipitation,weather_code&timezone=Asia%2FTokyo`;

// ---------- 基本ユーティリティ ----------

// JST の日付キー（"YYYYMMDD"）。Worker の trendDateKey と同じ。
function trendDateKey(epochSec) {
  return new Date((epochSec + 9 * 3600) * 1000).toISOString().slice(0, 10).replaceAll("-", "");
}

function dateKeyBefore(dateKey, days) {
  const base = Date.UTC(
    Number(dateKey.slice(0, 4)), Number(dateKey.slice(4, 6)) - 1, Number(dateKey.slice(6, 8)));
  const d = new Date(base - days * 86400000);
  const pad = (v) => String(v).padStart(2, "0");
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}

// 中央値: Worker と同じ定義（ソートして floor(n/2) 番目）。
export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function mean(values) {
  if (!values.length) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

// 便ごとの遅れサンプル（秒）。Worker の tripDelaySample の写し。
export function tripDelaySample(trip) {
  if (Number.isFinite(trip?.delay)) return trip.delay;
  const delays = [];
  for (const stop of Object.values(trip?.stops ?? {})) {
    if (Number.isFinite(stop?.delay)) delays.push(stop.delay);
  }
  return median(delays);
}

function fmtMin(sec) {
  if (sec == null || !Number.isFinite(sec)) return "―";
  return `${(sec / 60).toFixed(1)}分`;
}

function fmtClock(min) {
  const hh = Math.floor(min / 60);
  const mm = String(min % 60).padStart(2, "0");
  if (hh >= 24) return `翌日 ${String(hh - 24).padStart(2, "0")}:${mm}`;
  return `${String(hh).padStart(2, "0")}:${mm}`;
}

function fmtJstDateTime(epochSec) {
  const parts = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric", month: "numeric", day: "numeric",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(epochSec * 1000));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return `${p.year}年${Number(p.month)}月${Number(p.day)}日 ${p.hour}:${p.minute}`;
}

async function fetchJson(url, timeoutMs) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${url} が HTTP ${res.status}`);
  return res.json();
}

// ---------- 静的データ ----------

async function loadStatic() {
  const [data, tripMap] = await Promise.all([
    fetchJson(`${BASE_URL}/data.json`, 180_000),
    fetchJson(`${BASE_URL}/trip-map.json`, 60_000),
  ]);
  if (!tripMap.version || data.version !== tripMap.version) {
    throw new Error(
      `data.json と trip-map.json の版が一致しません（data: ${data.version} / map: ${tripMap.version}）`);
  }
  return { data, tripMap, version: tripMap.version };
}

// ---------- ラベル付け（tools/delay-ranking.mjs と同じ方法） ----------

function buildTripRouteHead(data) {
  const tripRouteHead = new Map();
  for (const byGroup of Object.values(data.times)) {
    for (const entries of Object.values(byGroup)) {
      for (const [, routeIdx, headIdx, tripIdx] of entries) {
        if (!tripRouteHead.has(tripIdx)) tripRouteHead.set(tripIdx, { routeIdx, headIdx });
      }
    }
  }
  return tripRouteHead;
}

function makeLabeler(data, tripRouteHead) {
  return function label(tripIdx) {
    const calls = data.trips[tripIdx];
    if (!calls?.length) return null;
    const [depStopIdx, depMin] = calls[0];
    const depStop = data.stops[depStopIdx];
    if (!depStop) return null;
    const rh = tripRouteHead.get(tripIdx);
    let route = "―";
    let head = "";
    if (rh) {
      const raw = String(data.routes[rh.routeIdx] ?? "");
      const short = raw.split("：")[0];
      if (short && short.length <= 16) route = short;
      const headName = data.heads[rh.headIdx];
      if (headName) head = `${headName}行き`;
    }
    return {
      agency: depStop.agency ?? "",
      depStopName: depStop.name,
      depMin,
      depTime: fmtClock(depMin),
      route,
      head,
    };
  };
}

// ---------- 雨の印 ----------

// その時刻の熊本の雨を Open-Meteo の current で取る。失敗しても落とさず
// raining: null（不明）を返す。戻り値は samples.jsonl の rain にそのまま入る。
async function fetchRainMark(nowSec) {
  const base = { source: "open-meteo", lat: RAIN_LAT, lon: RAIN_LON, at: nowSec };
  try {
    const json = await fetchJson(RAIN_URL, 15_000);
    const cur = json?.current ?? {};
    const precip = cur.precipitation;
    if (!Number.isFinite(precip)) return { ...base, raining: null, error: "precipitation が取れませんでした" };
    return {
      ...base,
      raining: precip > 0,
      precipMm: precip,
      weatherCode: Number.isFinite(cur.weather_code) ? cur.weather_code : null,
    };
  } catch (err) {
    return { ...base, raining: null, error: err.message };
  }
}

// ---------- 区間分析 ----------

// 便の停留所を seq 順に並べ、隣り合うペア（seq 差1・両方に delay あり）ごとに
// 「遅れの増え幅（後の delay − 前の delay）」を路線・方面・区間で集計する。
// 戻り値: Map(key -> {slug, route, head, fromId, toId, fromName, toName,
//                     total: {sum, n}, byDate: Map(dateKey -> {sum, n})})
export function computeSegments(snap, tripIdxByRtId, label, stopById, nowSec) {
  const segs = new Map();
  for (const [rtId, trip] of Object.entries(snap.trips ?? {})) {
    const tripIdx = tripIdxByRtId.get(rtId);
    if (tripIdx == null) continue; // 路線・行き先が付けられない便は区間も付けない
    const lab = label(tripIdx);
    if (!lab) continue;
    const slug = rtId.split(":")[0];
    const stops = Object.entries(trip.stops ?? {})
      .map(([key, v]) => ({ key, seq: v?.seq, delay: v?.delay }))
      .filter((s) => Number.isFinite(s.seq))
      .sort((a, b) => a.seq - b.seq);
    const dateKey = /^\d{8}$/.test(trip?.date ?? "") ? trip.date : trendDateKey(snap.generatedAt ?? nowSec);
    for (let i = 1; i < stops.length; i++) {
      const prev = stops[i - 1];
      const cur = stops[i];
      if (cur.seq - prev.seq !== 1) continue; // 隣り合う停留所だけを区間とする
      if (!Number.isFinite(prev.delay) || !Number.isFinite(cur.delay)) continue;
      const fromId = `${slug}:${prev.key}`;
      const toId = `${slug}:${cur.key}`;
      const fromStop = stopById.get(fromId);
      const toStop = stopById.get(toId);
      if (!fromStop || !toStop) continue;
      const key = `${slug}|${lab.route}|${lab.head}|${fromId}>${toId}`;
      let seg = segs.get(key);
      if (!seg) {
        seg = {
          slug, route: lab.route, head: lab.head, fromId, toId,
          fromName: fromStop.name, toName: toStop.name,
          total: { sum: 0, n: 0 }, byDate: new Map(),
        };
        segs.set(key, seg);
      }
      const delta = cur.delay - prev.delay;
      seg.total.sum += delta;
      seg.total.n += 1;
      const bucket = seg.byDate.get(dateKey) ?? { sum: 0, n: 0 };
      bucket.sum += delta;
      bucket.n += 1;
      seg.byDate.set(dateKey, bucket);
    }
  }
  return segs;
}

// ---------- 傾向の蓄積 ----------

// samples 行には便の遅れ、区間の蓄積、雨の印を残す。
function makeSampleRecord(nowRows, snap, nowSec, segs, rain) {
  const samples = {};
  for (const row of nowRows) {
    const trip = snap.trips[row.rtId];
    const dateKey = /^\d{8}$/.test(trip?.date ?? "") ? trip.date : trendDateKey(snap.generatedAt ?? nowSec);
    samples[row.rtId] = { s: row.sample, d: dateKey };
  }
  const segRows = [];
  for (const [key, seg] of segs ?? []) {
    for (const [d, bucket] of seg.byDate) {
      segRows.push({ k: key, d, sum: bucket.sum, n: bucket.n });
    }
  }
  return { t: nowSec, date: trendDateKey(nowSec), samples, segs: segRows, rain };
}

function readSampleRecords() {
  try {
    const records = readFileSync(SAMPLES_PATH, "utf8").split("\n")
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line));
    for (const rec of records) {
      if (!rec || !/^\d{8}$/.test(rec.date) || !rec.samples ||
          (rec.segs !== undefined && (!Array.isArray(rec.segs) ||
            rec.segs.some((seg) => !/^\d{8}$/.test(seg?.d)))) ||
          typeof rec.samples !== "object" || Array.isArray(rec.samples) ||
          Object.values(rec.samples).some((v) => !Number.isFinite(v?.s) || !/^\d{8}$/.test(v?.d))) {
        throw new Error("samples.jsonl の形式が不正です");
      }
    }
    return records;
  } catch (err) {
    if (err.code !== "ENOENT") console.warn(`遅れの記録を初期化します: ${err.message}`);
    return [];
  }
}

function saveSampleRecords(records) {
  mkdirSync(dirname(SAMPLES_PATH), { recursive: true });
  const tempPath = `${SAMPLES_PATH}.${process.pid}.tmp`;
  writeFileSync(tempPath, records.map((rec) => JSON.stringify(rec)).join("\n") + "\n");
  renameSync(tempPath, SAMPLES_PATH);
}

// 直近 TREND_KEEP_DAYS 暦日の便ごとの観測日数と平均遅れ。
export function summarizeTrends(records, todayKey) {
  const windowStart = dateKeyBefore(todayKey, TREND_KEEP_DAYS - 1);
  const perTrip = new Map(); // rtId -> Map(dateKey -> {sum, n})
  const runDates = new Set();
  for (const rec of records) {
    if (rec.date >= windowStart) runDates.add(rec.date);
    for (const [rtId, v] of Object.entries(rec.samples)) {
      if (v.d < windowStart) continue;
      let days = perTrip.get(rtId);
      if (!days) { days = new Map(); perTrip.set(rtId, days); }
      const bucket = days.get(v.d) ?? { sum: 0, n: 0 };
      bucket.sum += v.s;
      bucket.n += 1;
      days.set(v.d, bucket);
    }
  }
  const trends = new Map(); // rtId -> {days, avg}
  for (const [rtId, days] of perTrip) {
    let sum = 0, n = 0;
    for (const bucket of days.values()) { sum += bucket.sum; n += bucket.n; }
    if (n) trends.set(rtId, { days: days.size, avg: sum / n });
  }
  return { trends, recordedDays: runDates.size, observedTrips: perTrip.size };
}

export function qualifiesTrend({ days, avg }) {
  return days >= TREND_MIN_DAYS && avg >= TREND_MIN_AVG_SEC;
}

// ---------- メイン ----------

async function main() {
  const nowSec = Math.floor(Date.now() / 1000);
  const { data, tripMap, version } = await loadStatic();

  const snap = await fetchJson(`${BASE_URL}/api/rt`, 60_000);

  // rtId -> 静的便 index（trip-map.json が正規の対応表）
  const tripIdxByRtId = new Map();
  tripMap.entries.forEach((pairs, tripIdx) => {
    for (const [rtId] of pairs ?? []) {
      if (!tripIdxByRtId.has(rtId)) tripIdxByRtId.set(rtId, tripIdx);
    }
  });
  const label = makeLabeler(data, buildTripRouteHead(data));
  const stopById = new Map(data.stops.map((s) => [s.id, s]));
  const segs = computeSegments(snap, tripIdxByRtId, label, stopById, nowSec);
  const rain = await fetchRainMark(nowSec);

  // ---- 今の遅れ ----
  const nowRows = [];
  let noSampleCount = 0;
  let unknownCount = 0;
  for (const [rtId, trip] of Object.entries(snap.trips ?? {})) {
    const sample = tripDelaySample(trip);
    if (sample == null) { noSampleCount++; continue; }
    const tripIdx = tripIdxByRtId.get(rtId);
    if (tripIdx == null) unknownCount++;
    nowRows.push({
      rtId,
      sample,
      slug: rtId.split(":")[0],
      lab: tripIdx != null ? label(tripIdx) : null,
    });
  }

  // 傾向の蓄積は集計の前に行い、この実行分も傾向側に含める
  const todayKey = trendDateKey(nowSec);
  const windowStart = dateKeyBefore(todayKey, TREND_KEEP_DAYS - 1);
  const records = readSampleRecords().filter((rec) => rec.date >= windowStart ||
    Object.values(rec.samples).some(({ d }) => d >= windowStart) ||
    rec.segs?.some(({ d }) => d >= windowStart));
  records.push(makeSampleRecord(nowRows, snap, nowSec, segs, rain));
  const { trends, recordedDays, observedTrips } = summarizeTrends(records, todayKey);

  const lines = [];
  lines.push("# BusDoko 遅れ分析レポート");
  lines.push("");
  lines.push(`- 生成: ${fmtJstDateTime(nowSec)}（日本時間）`);
  lines.push(`- リアルタイム情報: ${snap.feedAt ? fmtJstDateTime(snap.feedAt) : "―"} 時点`);
  lines.push(`- 時刻表データ: 版 ${String(version).slice(0, 8)}…（本番から取得）`);
  lines.push("");
  lines.push("## 今の遅れ");
  lines.push("");
  lines.push(`運行中の便 ${Object.keys(snap.trips ?? {}).length} 件のうち、遅れを計算できたのは ${nowRows.length} 件です。` +
    `（遅れ情報なし ${noSampleCount} 件、時刻表との対応不明 ${unknownCount} 件）`);
  lines.push("");
  lines.push("### 事業者別");
  lines.push("");
  lines.push("| 事業者 | 便数 | 中央値 | 平均 |");
  lines.push("|---|---:|---:|---:|");
  const byAgency = new Map();
  for (const row of nowRows) {
    if (!byAgency.has(row.slug)) byAgency.set(row.slug, []);
    byAgency.get(row.slug).push(row.sample);
  }
  const agencySlugs = [...byAgency.keys()].sort((a, b) => {
    const ia = AGENCY_ORDER.indexOf(a), ib = AGENCY_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  for (const slug of agencySlugs) {
    const values = byAgency.get(slug);
    lines.push(`| ${AGENCY_NAMES[slug] ?? slug} | ${values.length} | ${fmtMin(median(values))} | ${fmtMin(mean(values))} |`);
  }
  lines.push("");
  lines.push(`### 路線・方面別の遅れランキング（${ROUTE_RANK_MIN_TRIPS}便以上、中央値の大きい順）`);
  lines.push("");
  const byRoute = new Map();
  for (const row of nowRows) {
    if (!row.lab) continue;
    const key = `${row.slug}|${row.lab.route}|${row.lab.head}`;
    if (!byRoute.has(key)) byRoute.set(key, { slug: row.slug, route: row.lab.route, head: row.lab.head, values: [] });
    byRoute.get(key).values.push(row.sample);
  }
  const routeRank = [...byRoute.values()]
    .filter((g) => g.values.length >= ROUTE_RANK_MIN_TRIPS)
    .map((g) => ({ ...g, med: median(g.values), avg: mean(g.values) }))
    .sort((a, b) => b.med - a.med || b.avg - a.avg || b.values.length - a.values.length);
  if (routeRank.length === 0) {
    lines.push("対象の路線・方面がありません。");
  } else {
    lines.push("| 順位 | 路線 | 行き先 | 事業者 | 便数 | 中央値 | 平均 |");
    lines.push("|---:|---|---|---|---:|---:|---:|");
    routeRank.slice(0, ROUTE_RANK_LIMIT).forEach((g, i) => {
      lines.push(`| ${i + 1} | ${g.route} | ${g.head || "―"} | ${AGENCY_NAMES[g.slug] ?? g.slug} | ${g.values.length} | ${fmtMin(g.med)} | ${fmtMin(g.avg)} |`);
    });
    if (routeRank.length > ROUTE_RANK_LIMIT) {
      lines.push("", `（上位${ROUTE_RANK_LIMIT}件のみ掲載。対象は全${routeRank.length}件）`);
    }
  }
  lines.push("");
  lines.push("### 遅れの大きい便トップ10");
  lines.push("");
  const topTrips = [...nowRows].sort((a, b) => b.sample - a.sample).slice(0, TOP_TRIPS_LIMIT);
  if (topTrips.length === 0) {
    lines.push("遅れを計算できた便がありません。");
  } else {
    lines.push("| 順位 | 遅れ | 路線 | 行き先 | 発車 | 事業者 |");
    lines.push("|---:|---:|---|---|---|---|");
    topTrips.forEach((row, i) => {
      lines.push(`| ${i + 1} | ${fmtMin(row.sample)} | ${row.lab?.route ?? "―"} | ${row.lab?.head || "（不明）"} | ${row.lab ? `${row.lab.depTime} ${row.lab.depStopName}` : "―"} | ${AGENCY_NAMES[row.slug] ?? row.slug} |`);
    });
  }
  lines.push("");
  lines.push(`### 遅れが増える区間ランキング（${SEG_MIN_COUNT}件以上、平均の増え幅が大きい順）`);
  lines.push("");
  const segRank = [...segs.values()]
    .filter((s) => s.total.n >= SEG_MIN_COUNT)
    .map((s) => ({ ...s, avgDelta: s.total.sum / s.total.n }))
    .sort((a, b) => b.avgDelta - a.avgDelta || b.total.n - a.total.n);
  const segExcluded = [...segs.values()].filter((s) => s.total.n < SEG_MIN_COUNT).length;
  if (segRank.length === 0) {
    lines.push(`対象の区間がありません。（集計できた区間は全${segs.size}件）`);
  } else {
    lines.push("区間ごとに「通過した便の、遅れの増え幅（後の停留所の遅れ − 前の停留所の遅れ）」を平均しました。増え幅が大きい区間ほど、その区間で遅れが増えています。");
    lines.push("");
    lines.push("| 順位 | 路線 | 行き先 | 区間 | 事業者 | 平均の増え幅 | 件数 |");
    lines.push("|---:|---|---|---|---|---:|---:|");
    segRank.slice(0, SEG_RANK_LIMIT).forEach((s, i) => {
      lines.push(`| ${i + 1} | ${s.route} | ${s.head || "―"} | ${s.fromName} → ${s.toName} | ${AGENCY_NAMES[s.slug] ?? s.slug} | ${fmtMin(s.avgDelta)} | ${s.total.n} |`);
    });
    if (segRank.length > SEG_RANK_LIMIT) {
      lines.push("", `（上位${SEG_RANK_LIMIT}件のみ掲載。対象は全${segRank.length}件）`);
    }
  }
  if (segExcluded > 0) {
    lines.push("", `（件数が${SEG_MIN_COUNT}件未満の区間 ${segExcluded}件は、ノイズを避けるためランキングから外しました）`);
  }
  lines.push("");
  lines.push(`### 遅れが縮む区間ランキング（${SEG_MIN_COUNT}件以上、平均の縮み幅が大きい順）`);
  lines.push("");
  const shrinkRank = [...segs.values()]
    .filter((s) => s.total.n >= SEG_MIN_COUNT)
    .map((s) => ({ ...s, avgDelta: s.total.sum / s.total.n }))
    .filter((s) => s.avgDelta < 0)
    .sort((a, b) => a.avgDelta - b.avgDelta || b.total.n - a.total.n);
  if (shrinkRank.length === 0) {
    lines.push("対象の区間がありません。");
  } else {
    lines.push("区間ごとに「通過した便の、遅れの増え幅」を平均しました。増え幅がマイナスの区間は、その区間を通る間に遅れが縮んでいます。");
    lines.push("");
    lines.push("| 順位 | 路線 | 行き先 | 区間 | 事業者 | 平均の縮み幅 | 件数 |");
    lines.push("|---:|---|---|---|---|---:|---:|");
    shrinkRank.slice(0, SEG_RANK_LIMIT).forEach((s, i) => {
      lines.push(`| ${i + 1} | ${s.route} | ${s.head || "―"} | ${s.fromName} → ${s.toName} | ${AGENCY_NAMES[s.slug] ?? s.slug} | ${fmtMin(-s.avgDelta)} | ${s.total.n} |`);
    });
    if (shrinkRank.length > SEG_RANK_LIMIT) {
      lines.push("", `（上位${SEG_RANK_LIMIT}件のみ掲載。対象は全${shrinkRank.length}件）`);
    }
  }
  lines.push("");
  lines.push("## いつもの傾向");
  lines.push("");
  const qualifying = [...trends.entries()]
    .filter(([, v]) => qualifiesTrend(v))
    .map(([rtId, v]) => {
      const tripIdx = tripIdxByRtId.get(rtId);
      return { rtId, ...v, slug: rtId.split(":")[0], lab: tripIdx != null ? label(tripIdx) : null };
    });
  if (qualifying.length === 0) {
    lines.push(`表示条件（観測${TREND_MIN_DAYS}日以上・平均遅れ${TREND_MIN_AVG_SEC / 60}分以上）を満たした便は、まだ **0件** です。`);
    lines.push(`現在は記録中です（記録 ${recordedDays}日分・観測した便 ${observedTrips} 件）。このスクリプトを実行するたびに記録が貯まります。`);
  } else {
    const trendUnknown = qualifying.filter((r) => !r.lab).length;
    const groups = new Map();
    for (const row of qualifying) {
      if (!row.lab) continue;
      const key = `${row.slug}|${row.lab.route}|${row.lab.head}`;
      if (!groups.has(key)) groups.set(key, { slug: row.slug, route: row.lab.route, head: row.lab.head, rows: [] });
      groups.get(key).rows.push(row);
    }
    const groupRank = [...groups.values()]
      .map((g) => ({
        ...g,
        avgOfAvg: mean(g.rows.map((r) => r.avg)),
        maxDays: Math.max(...g.rows.map((r) => r.days)),
      }))
      .sort((a, b) => b.avgOfAvg - a.avgOfAvg || b.rows.length - a.rows.length);
    lines.push(`観測${TREND_MIN_DAYS}日以上・平均遅れ${TREND_MIN_AVG_SEC / 60}分以上の便が **${qualifying.length}件** あります。路線・方面ごとに集計しました（直近${TREND_KEEP_DAYS}日の記録から）。`);
    lines.push("");
    lines.push("| 順位 | 路線 | 行き先 | 事業者 | 対象便数 | 平均遅れ | 最大観測日数 |");
    lines.push("|---:|---|---|---|---:|---:|---:|");
    groupRank.slice(0, TREND_RANK_LIMIT).forEach((g, i) => {
      lines.push(`| ${i + 1} | ${g.route} | ${g.head || "―"} | ${AGENCY_NAMES[g.slug] ?? g.slug} | ${g.rows.length} | ${fmtMin(g.avgOfAvg)} | ${g.maxDays}日 |`);
    });
    if (groupRank.length > TREND_RANK_LIMIT) {
      lines.push("", `（上位${TREND_RANK_LIMIT}件のみ掲載。対象は全${groupRank.length}件）`);
    }
    if (trendUnknown) lines.push("", `（時刻表との対応が取れず、路線に振り分けられなかった便: ${trendUnknown}件）`);
    lines.push("", `記録は ${recordedDays}日分、観測した便は ${observedTrips} 件です。`);
  }
  lines.push("");
  lines.push("## 集計方法");
  lines.push("");
  lines.push("- 便ごとの遅れは、本番 Worker と同じ定義（便全体の遅れがあればそれ、無ければ停留所ごとの遅れの中央値）。中央値はソートして真ん中（偶数件では上側）を取る、Worker と同じ方法。");
  lines.push("- 便の路線・行き先・発車時刻は、trip-map.json（アプリが使う対応表）で時刻表データと対応付けて付けた。対応が取れない便は推測で埋めず「対応不明」として数えた。");
  lines.push("- 傾向は、このスクリプトの実行ごとに便ごとの遅れを samples.jsonl へ蓄積し、直近14日の記録で「観測日数」と「平均遅れ」を計算した（Worker の trends と同じ条件）。");
  lines.push("- 区間は、便の停留所を順番に並べた時の隣り合うペア（両方に遅れ情報があるもの）だけを対象にし、区間ごとの「遅れの増え幅」の平均を取った。");
  lines.push("- 蓄積には、その時刻に熊本で雨が降っていたかの印（Open-Meteo の公開JSON、熊本市中心の座標で降水量 > 0 を「雨」）も一緒に残している。雨の日とそうでない日の比較は、蓄積が貯まってから行う。");
  lines.push("");

  saveSampleRecords(records);
  process.stdout.write(lines.join("\n"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
