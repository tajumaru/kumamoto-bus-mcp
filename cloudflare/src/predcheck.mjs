const TARGET_NAMES = new Set(["保田窪一丁目", "保田窪本町", "桜町バスターミナル", "熊本駅前"]);
const DAY = 86400;
const JST_OFFSET = 9 * 3600;
const PREDICTION_TTL = 180;
const MISSED_AFTER = 3600;
const SNAPSHOT_TTL = 120;
const VEHICLE_TTL = 1800;
const MAX_SAMPLE_GAP = 8 * 60;
const REPORT_CUTOFF = 23 * 3600 + 50 * 60;
export const KEEP_DAYS = 14;
const BANDS = [
  [900, "15分以上前"],
  [600, "10分以上15分未満"],
  [300, "5分以上10分未満"],
  [0, "5分未満（直前）"],
];

export function jstDate(epochSec) {
  return new Date((epochSec + JST_OFFSET) * 1000).toISOString().slice(0, 10).replaceAll("-", "");
}

export function midnight(date) {
  return Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8)) / 1000 - JST_OFFSET;
}

export function runsOn(group, date, start) {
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

export function hasFreshVehicle(trip, sampledAt) {
  return Number.isFinite(trip.vehicle?.seq) && Number.isFinite(trip.vehicleAt) &&
    trip.vehicleAt > 0 && sampledAt - trip.vehicleAt <= VEHICLE_TTL;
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
          // Feed aliases belong to one timetable trip. Use its first sorted ID
          // so timetable refreshes can reorder rows without reusing a key.
          const scheduleId = [...ids].sort()[0];
          const key = stopKey(serviceDate, scheduleId, stopId);
          const previous = scheduled.get(key);
          if (!previous || previous.scheduledDep > scheduledDep) {
            scheduled.set(key, { serviceDate, tripIndex, stopId, scheduledDep, ids, scheduleId });
          }
        }
      }
    }
  }
  return scheduled;
}

function uniqueSankoIds(ids) {
  const unique = new Map();
  for (const id of new Set(ids)) {
    const base = id.match(/^(sankobus:.+)_\d{8}$/)?.[1];
    if (base) unique.set(base, unique.has(base) ? null : id);
  }
  return unique;
}

function correctedTrips(trips, entries) {
  const corrected = new Map(Object.entries(trips));
  const timetable = uniqueSankoIds(entries.flatMap(row => (row ?? []).map(([id]) => id)));
  for (const [base, id] of uniqueSankoIds(Object.keys(trips))) {
    const wanted = timetable.get(base);
    if (id && wanted && !corrected.has(wanted)) {
      corrected.delete(id);
      corrected.set(wanted, trips[id]);
    }
  }
  return corrected;
}

// 23:50以降に確定した行は翌日の集計に属する。
function reportDay(at) {
  return jstDate(at + DAY - REPORT_CUTOFF);
}

export function targetTimetable(data) {
  const stops = data.stops.filter(({ name }) => TARGET_NAMES.has(name));
  return { stops, groups: data.groups, times: Object.fromEntries(
    stops.map(({ id }) => [id, data.times[id]]),
  ), version: data.version };
}

export function sample(records, data, tripMap, snapshot, sampledAt, keepDays = KEEP_DAYS) {
  const today = jstDate(sampledAt);
  const oldest = jstDate(sampledAt - (keepDays - 1) * DAY);
  const history = records.filter(({ date }) => date >= oldest && date <= today);
  const coverage = history.findLast(row => row.kind === "coverage");
  if (snapshot.stale || !Number.isFinite(snapshot.feedAt) || snapshot.feedAt <= 0 ||
      sampledAt - snapshot.feedAt > SNAPSHOT_TTL) {
    if (coverage?.coveredFrom != null) history.push({ kind: "coverage", date: today, sampledAt, coveredFrom: null });
    return history;
  }

  // 5分間隔の採取が途切れたら、定刻からの観測をやり直す。
  const continuous = coverage?.coveredFrom != null && sampledAt >= coverage.sampledAt &&
    sampledAt - coverage.sampledAt <= MAX_SAMPLE_GAP;
  const coveredFrom = continuous ? coverage.coveredFrom : sampledAt;
  history.push({ kind: "coverage", date: today, sampledAt, coveredFrom });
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
  const assessed = new Set();
  const pending = new Map();
  const observations = new Map();
  function recordKey({ serviceDate, date, scheduleId, tripId, stopId }) {
    return stopKey(serviceDate ?? date, scheduleId ?? tripId, stopId);
  }
  for (const row of history) {
    const key = recordKey(row);
    switch (row.kind) {
      case "seen": if (row.stopId) seen.add(key); break;
      case "final": finals.add(key); break;
      case "stale": stale.add(key); break;
      case "uncovered":
      case "missed": assessed.add(key); break;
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
    history.push({ kind: "final", date, ...identity, actualDep, evidence, bandErrors, reportDate: reportDay(sampledAt), noPrediction: !usable.length });
    finals.add(key);
    pending.delete(key);
  }

  const live = new Set();
  const observed = new Set();
  for (const [tripId, trip] of correctedTrips(snapshot.trips, tripMap.entries)) {
    const serviceDate = /^\d{8}$/.test(trip.date ?? "") ? trip.date : today;
    if (serviceDate < oldest || serviceDate > today) continue;
    const id = tripKey(serviceDate, tripId);
    live.add(id);
    const scheduledStops = scheduledByTrip.get(id);
    const agency = tripId.slice(0, tripId.indexOf(":"));
    const stopIds = new Set(scheduledStops?.keys());
    for (const rawId of Object.keys(trip.stops ?? {})) {
      const stopId = `${agency}:${rawId}`;
      if (targets.has(stopId)) stopIds.add(stopId);
    }
    for (const stopId of stopIds) {
      const departure = scheduledStops?.get(stopId);
      const identity = { serviceDate, tripId, tripIndex: departure?.tripIndex, scheduleId: departure?.scheduleId, stopId };
      const key = recordKey(identity);
      const stop = trip.stops?.[stopId.slice(agency.length + 1)];
      const scheduledDep = departure?.scheduledDep;
      const reported = stop?.dep ?? stop?.arr;
      const delay = stop?.delay ?? trip.delay;
      const predictedDep = Number.isFinite(reported) ? reported :
        Number.isFinite(delay) && Number.isFinite(scheduledDep) ? scheduledDep + delay : undefined;
      if (Number.isFinite(predictedDep) && !seen.has(key)) {
        seen.add(key);
        history.push({ kind: "seen", date: serviceDate, ...identity });
      }
      if (finals.has(key)) continue;
      const previous = pending.get(key);
      const seq = Number.isFinite(stop?.seq) ? stop.seq :
        previous?.tripId === tripId ? previous.seq : undefined;
      const dep = predictedDep ?? previous?.dep ?? null;
      if (Number.isFinite(seq) && hasFreshVehicle(trip, sampledAt) && trip.vehicle.seq > seq) {
        finalize(key, identity, dep, "vehicle");
        continue;
      }
      if ((Number.isFinite(predictedDep) || Number.isFinite(stop?.seq)) &&
          (!previous || previous.tripId === tripId || (!Number.isFinite(previous.dep) && Number.isFinite(dep)))) {
        pending.set(key, { kind: "pending", date: serviceDate, ...identity, dep, seq });
      }
      if (predictedDep > sampledAt && !observed.has(key)) {
        observed.add(key);
        history.push({
          kind: "obs", date: serviceDate, ...identity, sampledAt, predictedDep,
          delayAt: trip.delayAt ?? null, scheduledDep,
        });
      }
      if (scheduledDep < sampledAt && seen.has(key) && !fresh(trip.delayAt, sampledAt) && !stale.has(key)) {
        stale.add(key);
        history.push({ kind: "stale", date: today, ...identity, reportDate: reportDay(sampledAt) });
      }
    }
  }

  for (const [key, row] of pending) {
    const { serviceDate, tripId, tripIndex, scheduleId, stopId, dep, absentAt } = row;
    const ids = scheduled.get(key)?.ids ?? [tripId];
    if (ids.some(id => live.has(tripKey(serviceDate, id))) || absentAt !== undefined) continue;
    // 欠測の間に消えた便は、消失だけから通過と時刻を推定できない。
    if (continuous && Number.isFinite(dep) && dep < sampledAt) {
      finalize(key, { serviceDate, tripId, tripIndex, scheduleId, stopId }, dep, "feed");
    } else {
      pending.set(key, { ...row, absentAt: sampledAt });
    }
  }

  // A deadline can fall between the last sample of one day and the first of the next.
  const assessmentStart = Math.min(midnight(today), coverage?.sampledAt ?? sampledAt);
  for (const [key, { serviceDate, tripIndex, stopId, scheduledDep, scheduleId }] of scheduled) {
    const deadline = scheduledDep + MISSED_AFTER;
    if (deadline < assessmentStart || sampledAt <= deadline || assessed.has(key) || seen.has(key)) continue;
    const kind = coveredFrom <= scheduledDep ? "missed" : "uncovered";
    history.push({ kind, date: jstDate(scheduledDep), serviceDate, tripIndex, scheduleId, stopId, reportDate: reportDay(sampledAt) });
  }

  return history.filter((row) => row.kind !== "pending" && (
    row.kind !== "obs" || !finals.has(recordKey(row))
  )).concat([...pending.values()]).filter(({ date }) => date >= oldest && date <= today);
}

// 旧 JSONL は coverage の直後に、その採取で作られた確定行を追記していた。
export function rejudgeArchive(records) {
  let coverage;
  return records.flatMap(row => {
    if (row.kind === "coverage") coverage = row;
    if (row.kind === "final" && row.evidence === "feed" &&
        coverage?.sampledAt === coverage?.coveredFrom && coverage?.sampledAt != null) {
      return [];
    }
    // v1 は連続採取の証拠がなくても未出現と記録していた。
    if (row.kind === "missed" && row.reportDate == null) return [{ ...row, kind: "uncovered" }];
    return [row];
  });
}

export function report(records, now) {
  return reportForDate(records, jstDate(now));
}

export function reportForDate(records, date) {
  const rows = records.filter(row => (row.reportDate ?? row.date) === date &&
    ["final", "stale", "missed", "uncovered"].includes(row.kind));
  if (!rows.length) return "記録なし\n";

  const finals = rows.filter(({ kind }) => kind === "final");
  const errors = finals.flatMap(({ bandErrors }) => bandErrors ?? []);
  const lines = [
    "# BusDoko 予測の答え合わせ", "",
    `- 集計日 ${date.slice(0, 4)}年${Number(date.slice(4, 6))}月${Number(date.slice(6))}日（23:50締め、日本時間）`, "",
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
    `- 採取履歴が定刻からその60分後までそろわず判定できなかった便と停留所 ${rows.filter(({ kind }) => kind === "uncovered").length}件`,
    `- 通過の証拠があり、使える予測がなかった便と停留所 ${finals.filter(({ noPrediction }) => noPrediction).length}件`,
    "",
    "通過時刻には配信に残った最後の発車時刻を使います。車両位置で裏付けた通過と、便が配信から消えたときに推定した通過を含みます。", "");
  return lines.join("\n");
}

