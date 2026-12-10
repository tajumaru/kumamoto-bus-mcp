// node cloudflare/tools/predcheck.mjs sample|report
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const TARGET_NAMES = new Set(["保田窪一丁目", "保田窪本町", "桜町バスターミナル", "熊本駅前"]);
const DAY = 86400;
const JST_OFFSET = 9 * 3600;
const PREDICTION_TTL = 180;
const MISSED_AFTER = 3600;
const KEEP_DAYS = 14;
const BANDS = [
  [900, "15分以上前"],
  [600, "10分以上15分未満"],
  [300, "5分以上10分未満"],
  [0, "5分未満（直前）"],
];

function jstDate(epochSec) {
  return new Date((epochSec + JST_OFFSET) * 1000).toISOString().slice(0, 10).replaceAll("-", "");
}

function midnight(date) {
  return Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8)) / 1000 - JST_OFFSET;
}

function runsOn(group, date, start) {
  if (!group || group.rem?.includes(date)) return false;
  if (group.add?.includes(date)) return true;
  const weekday = (new Date((start + JST_OFFSET) * 1000).getUTCDay() + 6) % 7;
  return date >= group.start && date <= group.end && group.mask?.[weekday] === "1";
}

function tripKey(date, tripId) {
  return JSON.stringify([date, tripId]);
}

function stopKey(date, tripId, stopId) {
  return JSON.stringify([date, tripId, stopId]);
}

function fresh(delayAt, sampledAt) {
  return Number.isFinite(delayAt) && sampledAt - delayAt <= PREDICTION_TTL;
}

function departures(data, tripMap, targets, now) {
  const today = midnight(jstDate(now));
  const scheduled = new Map();
  for (const start of [today - DAY, today]) {
    const serviceDate = jstDate(start);
    for (const stopId of targets) {
      for (const [groupIndex, rows] of Object.entries(data.times[stopId] ?? {})) {
        if (!runsOn(data.groups[groupIndex], serviceDate, start)) continue;
        for (const [minute, , , tripIndex] of rows) {
          const ids = (tripMap.entries[tripIndex] ?? []).map(([id]) => id).filter(Boolean);
          if (!ids.length) continue;
          const scheduledDep = start + minute * 60;
          const key = stopKey(serviceDate, tripIndex, stopId);
          const previous = scheduled.get(key);
          if (!previous || previous.scheduledDep > scheduledDep) {
            scheduled.set(key, { serviceDate, tripIndex, stopId, scheduledDep, ids });
          }
        }
      }
    }
  }
  return scheduled;
}

export function sample(records, data, tripMap, snapshot, sampledAt) {
  const today = jstDate(sampledAt);
  const oldest = jstDate(sampledAt - (KEEP_DAYS - 1) * DAY);
  const history = records.filter(({ date }) => date >= oldest && date <= today);
  const targets = new Set(data.stops.filter(({ name }) => TARGET_NAMES.has(name)).map(({ id }) => id));
  const scheduled = departures(data, tripMap, targets, sampledAt);
  const scheduledByTrip = new Map();
  for (const departure of scheduled.values()) {
    for (const tripId of departure.ids) {
      const key = tripKey(departure.serviceDate, tripId);
      if (!scheduledByTrip.has(key)) scheduledByTrip.set(key, new Map());
      const stops = scheduledByTrip.get(key);
      const prev = stops.get(departure.stopId);
      if (!prev || departure.scheduledDep < prev.scheduledDep) {
        stops.set(departure.stopId, departure);
      }
    }
  }

  const seen = new Set();
  const finals = new Set();
  const stale = new Set();
  const missed = new Set();
  const pending = new Map();
  const observations = new Map();
  for (const row of history) {
    const serviceDate = row.serviceDate ?? row.date;
    const key = stopKey(serviceDate, row.tripId, row.stopId);
    switch (row.kind) {
      case "seen": seen.add(tripKey(row.date, row.tripId)); break;
      case "final": finals.add(key); break;
      case "stale": stale.add(stopKey(row.date, row.tripId, row.stopId)); break;
      case "missed": missed.add(stopKey(serviceDate, row.tripIndex, row.stopId)); break;
      case "pending": pending.set(key, row); break;
      case "obs":
        if (!observations.has(key)) observations.set(key, []);
        observations.get(key).push(row);
        break;
    }
  }

  function finalize(key, identity, actualDep, evidence) {
    const usable = (observations.get(key) ?? []).filter((obs) =>
      fresh(obs.delayAt, obs.sampledAt) && (!Number.isFinite(actualDep) || obs.sampledAt < actualDep));
    const bandErrors = Number.isFinite(actualDep) ? usable.map(({ predictedDep, sampledAt }) => ({
      band: BANDS.find(([min]) => predictedDep - sampledAt >= min)[0],
      errSec: predictedDep - actualDep,
    })) : [];
    const date = Number.isFinite(actualDep) ? jstDate(Math.min(actualDep, sampledAt)) : today;
    history.push({ kind: "final", date, ...identity, actualDep, evidence, bandErrors, noPrediction: !usable.length });
    finals.add(key);
    pending.delete(key);
  }

  const live = new Set();
  for (const [tripId, trip] of Object.entries(snapshot.trips)) {
    const serviceDate = /^\d{8}$/.test(trip.date ?? "") ? trip.date : today;
    if (serviceDate < oldest || serviceDate > today) continue;
    const id = tripKey(serviceDate, tripId);
    live.add(id);
    const scheduledStops = scheduledByTrip.get(id);
    if (scheduledStops && !seen.has(id)) {
      seen.add(id);
      history.push({ kind: "seen", date: serviceDate, tripId });
    }
    const agency = tripId.slice(0, tripId.indexOf(":"));
    const stopIds = new Set(scheduledStops?.keys());
    for (const rawId of Object.keys(trip.stops ?? {})) {
      const stopId = `${agency}:${rawId}`;
      if (targets.has(stopId)) stopIds.add(stopId);
    }
    // A stop may disappear from an update while the trip itself is still live.
    for (const stopId of targets) {
      if (pending.has(stopKey(serviceDate, tripId, stopId))) stopIds.add(stopId);
    }
    for (const stopId of stopIds) {
      const key = stopKey(serviceDate, tripId, stopId);
      if (finals.has(key)) continue;
      const identity = { serviceDate, tripId, stopId };
      const stop = trip.stops?.[stopId.slice(agency.length + 1)];
      const previous = pending.get(key);
      const seq = Number.isFinite(stop?.seq) ? stop.seq : previous?.seq;
      const dep = Number.isFinite(stop?.dep) ? stop.dep : previous?.dep ?? null;
      const scheduledDep = scheduledStops?.get(stopId)?.scheduledDep;
      if (Number.isFinite(seq) && Number.isFinite(trip.vehicle?.seq) && trip.vehicle.seq > seq) {
        finalize(key, identity, dep, "vehicle");
        continue;
      }
      if (Number.isFinite(dep) || Number.isFinite(seq)) {
        pending.set(key, { kind: "pending", date: serviceDate, ...identity, dep, seq });
      }
      if (Number.isFinite(stop?.dep) && stop.dep > sampledAt) {
        history.push({
          kind: "obs", date: serviceDate, ...identity, sampledAt, predictedDep: stop.dep,
          delayAt: trip.delayAt ?? null, scheduledDep,
        });
      }
      const staleKey = stopKey(today, tripId, stopId);
      if (scheduledDep < sampledAt && !fresh(trip.delayAt, sampledAt) && !stale.has(staleKey)) {
        stale.add(staleKey);
        history.push({ kind: "stale", date: today, ...identity });
      }
    }
  }

  for (const [key, row] of pending) {
    const { serviceDate, tripId, stopId, dep, absentAt } = row;
    if (live.has(tripKey(serviceDate, tripId)) || absentAt !== undefined) continue;
    if (Number.isFinite(dep) && dep < sampledAt) {
      finalize(key, { serviceDate, tripId, stopId }, dep, "feed");
    } else {
      pending.set(key, { ...row, absentAt: sampledAt });
    }
  }

  for (const [key, { serviceDate, tripIndex, stopId, scheduledDep, ids }] of scheduled) {
    const deadline = scheduledDep + MISSED_AFTER;
    if (deadline < midnight(today) || sampledAt <= deadline || missed.has(key)) continue;
    if (ids.some((id) => seen.has(tripKey(serviceDate, id)))) continue;
    history.push({ kind: "missed", date: jstDate(scheduledDep), serviceDate, tripIndex, stopId });
  }

  return history.filter((row) => row.kind !== "pending" && (
    row.kind !== "obs" || !finals.has(stopKey(row.serviceDate, row.tripId, row.stopId))
  )).concat([...pending.values()]).filter(({ date }) => date >= oldest && date <= today);
}

export function report(records, now) {
  const date = jstDate(now);
  const rows = records.filter((row) => row.date === date &&
    ["obs", "seen", "pending", "final", "stale", "missed"].includes(row.kind));
  if (!rows.length) return "記録なし\n";

  const finals = rows.filter(({ kind }) => kind === "final");
  const errors = finals.flatMap(({ bandErrors }) => bandErrors);
  const lines = [
    "# BusDoko 予測の答え合わせ", "",
    `- 対象日 ${date.slice(0, 4)}年${Number(date.slice(4, 6))}月${Number(date.slice(6))}日（日本時間）`, "",
    "## 発車予測の誤差", "",
    "| 予測を見た時点 | 平均誤差 | 3分以上外れた割合 | 件数 |",
    "|---|---:|---:|---:|",
  ];
  for (const [band, label] of BANDS) {
    const values = errors.filter((error) => error.band === band).map(({ errSec }) => Math.abs(errSec));
    const count = values.length;
    const mean = count ? `${(values.reduce((sum, sec) => sum + sec, 0) / count / 60).toFixed(1)}分` : "―";
    const outside = count ? `${(100 * values.filter((sec) => sec >= 180).length / count).toFixed(1)}%` : "―";
    lines.push(`| ${label} | ${mean} | ${outside} | ${count} |`);
  }
  lines.push("", "## 予測を拾えなかった件数", "",
    `- 定刻を過ぎても予測の更新が止まっていた便と停留所 ${rows.filter(({ kind }) => kind === "stale").length}件`,
    `- 定刻の60分後まで一度も配信に現れなかった便と停留所 ${rows.filter(({ kind }) => kind === "missed").length}件`,
    `- 通過の証拠があり、使える予測がなかった便と停留所 ${finals.filter(({ noPrediction }) => noPrediction).length}件`,
    "",
    "通過時刻には配信に残った最後の発車時刻を使います。車両位置で裏付けた通過と、便が配信から消えたときに推定した通過を含みます。", "");
  return lines.join("\n");
}

function readRecords(path) {
  try {
    return readFileSync(path, "utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

async function fetchJson(path, timeoutMs) {
  const response = await fetch(`https://norukuma.com${path}`, {
    redirect: "error", signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`${path} が HTTP ${response.status}`);
  return response.json();
}

async function main(mode) {
  const path = process.env.BUSDOKO_PREDCHECK_PATH ??
    join(dirname(fileURLToPath(import.meta.url)), "data", "predcheck.jsonl");
  if (mode === "report") {
    process.stdout.write(report(readRecords(path), Math.floor(Date.now() / 1000)));
    return;
  }
  if (mode !== "sample") throw new Error("使い方: node cloudflare/tools/predcheck.mjs sample|report");

  const [data, tripMap] = await Promise.all([fetchJson("/data.json", 180_000), fetchJson("/trip-map.json", 60_000)]);
  if (!tripMap.version || data.version !== tripMap.version) {
    throw new Error("data.json と trip-map.json の版が一致しません");
  }
  const snapshot = await fetchJson("/api/rt", 60_000);
  if (!snapshot.trips || typeof snapshot.trips !== "object" || Array.isArray(snapshot.trips)) {
    throw new Error("/api/rt に便の一覧がありません");
  }
  const records = sample(readRecords(path), data, tripMap, snapshot, Math.floor(Date.now() / 1000));
  mkdirSync(dirname(path), { recursive: true });
  const tempPath = `${path}.${process.pid}.tmp`;
  writeFileSync(tempPath, records.map((row) => JSON.stringify(row) + "\n").join(""));
  renameSync(tempPath, path);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv[2]);
}
