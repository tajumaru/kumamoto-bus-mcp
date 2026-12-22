const DIVISIONS = 200; // 1度を200分割（0.005度）
const WINDOW_SEC = 45 * 60;

export function aggregateDelayCells(trips, stops, nowSec) {
  const byId = new Map(stops.map(stop => [stop.id, stop]));
  const grid = new Map();
  for (const [tripId, trip] of Object.entries(trips)) {
    const prefix = tripId.slice(0, tripId.indexOf(":") + 1);
    for (const [id, { arr, delay }] of Object.entries(trip.stops ?? {})) {
      if (!Number.isFinite(arr) || arr < nowSec - WINDOW_SEC || arr > nowSec || !Number.isFinite(delay)) continue;
      const stop = byId.get(prefix + id);
      if (!stop) continue;
      const weight = 0.5 ** ((nowSec - arr) / (15 * 60));
      addToGrid(grid, stop, delay, delay, 1, weight);
    }
  }
  return cellsFromGrid(grid, 3);
}

export const USUAL_BANDS = { morning: [6, 9], daytime: [9, 16], evening: [16, 19], night: [19, 22] };
export const USUAL_DAYS = 28;

export function aggregateUsualCells(stopAggs, stops) {
  const byId = new Map(stops.map(stop => [stop.id, stop]));
  const grid = new Map();
  for (const { stopId, days, avgMaxSec, peakMaxSec } of stopAggs) {
    const stop = byId.get(stopId);
    if (stop && days >= 3) addToGrid(grid, stop, avgMaxSec, peakMaxSec, days);
  }
  return cellsFromGrid(grid, 10);
}

function addToGrid(grid, stop, average, peak, count, weight = count) {
  const row = Math.floor(stop.lat * DIVISIONS);
  const col = Math.floor(stop.lon * DIVISIONS);
  const key = `${row},${col}`;
  let cell = grid.get(key);
  if (!cell) {
    cell = { row, col, total: 0, weight: 0, count: 0, max: peak };
    grid.set(key, cell);
  }
  cell.total += average * weight;
  cell.weight += weight;
  cell.count += count;
  cell.max = Math.max(cell.max, peak);
}

function cellsFromGrid(grid, minimum) {
  return Array.from(grid.values()).filter(cell => cell.count >= minimum).map(({ row, col, total, weight, count, max }) => ({
    s: row / DIVISIONS, w: col / DIVISIONS, n: (row + 1) / DIVISIONS, e: (col + 1) / DIVISIONS,
    avgMin: Math.floor(total / weight / 60), maxMin: Math.floor(max / 60), count,
  }));
}

export function radarVehicles(trips, lite) {
  const vehicles = [];
  for (const [id, trip] of Object.entries(trips)) {
    const { lat, lon } = trip?.vehicle ?? {};
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const label = lite?.labels?.[lite.trips?.[id]];
    const [headsign, route] = Array.isArray(label) ? label : [];
    vehicles.push({
      id, op: id.split(":", 1)[0], lat, lon,
      ...(headsign && { headsign }),
      ...(route && { route }),
      delaySec: Number.isFinite(trip.delay) ? trip.delay : null,
    });
  }
  return vehicles;
}
