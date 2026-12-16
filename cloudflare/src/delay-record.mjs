import { jstDate } from "./predcheck.mjs";

export const KEEP_DAYS = 30;

export function observationsFromSnapshot(snapshot, sampledAt) {
  const today = jstDate(sampledAt);
  const rows = [];
  for (const [tripId, trip] of Object.entries(snapshot.trips)) {
    const agency = tripId.split(":", 1)[0];
    const date = /^\d{8}$/.test(trip.date) ? String(trip.date) : today;
    for (const [rawStopId, stop] of Object.entries(trip.stops ?? {})) {
      const delaySec = stop.delay ?? trip.delay;
      if (Number.isFinite(delaySec)) {
        rows.push({ date, tripId, stopId: `${agency}:${rawStopId}`, delaySec });
      }
    }
  }
  return rows;
}

export function mergeObservations(existing, incoming) {
  const maxima = new Map();
  for (const row of [...existing, ...incoming]) {
    const key = JSON.stringify([row.date, row.tripId, row.stopId]);
    if (!maxima.has(key) || maxima.get(key).delaySec < row.delaySec) maxima.set(key, row);
  }
  return [...maxima.values()];
}
