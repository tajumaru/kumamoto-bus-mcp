import { jstDate } from "./predcheck.mjs";

const VEHICLE_TTL = 1800; // predcheck.mjs の車両位置による通過判定と同じ秒数
export const KEEP_DAYS = 30;

export function observationsFromSnapshot(snapshot, sampledAt) {
  const today = jstDate(sampledAt);
  const rows = [];
  for (const [tripId, trip] of Object.entries(snapshot.trips)) {
    const vehicleSeq = trip.vehicle?.seq;
    const feedAt = trip.feedAt ?? trip.lastSeen;
    if (!Number.isFinite(vehicleSeq) || !(feedAt > 0 && sampledAt - feedAt <= VEHICLE_TTL)) continue;
    const agency = tripId.split(":", 1)[0];
    const date = /^\d{8}$/.test(trip.date) ? String(trip.date) : today;
    if (date > today) continue;
    for (const [rawStopId, stop] of Object.entries(trip.stops ?? {})) {
      if (!Number.isFinite(stop?.seq) || stop.seq >= vehicleSeq) continue;
      const delaySec = stop.delay ?? trip.delay;
      if (Number.isFinite(delaySec)) {
        rows.push({ date, tripId, stopId: `${agency}:${rawStopId}`, delaySec });
      }
    }
  }
  return rows;
}

// テストで合成ルールを参照するための関数。本番では使わず、
// delay-record-store.mjs の SQL（ON CONFLICT で最大値を更新）を正本とする。
export function mergeObservations(existing, incoming) {
  const maxima = new Map();
  for (const row of [...existing, ...incoming]) {
    const key = JSON.stringify([row.date, row.tripId, row.stopId]);
    if (!maxima.has(key) || maxima.get(key).delaySec < row.delaySec) maxima.set(key, row);
  }
  return [...maxima.values()];
}
