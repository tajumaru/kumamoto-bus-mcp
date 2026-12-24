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

export const FORECAST_SLOTS = ["morning", "daytime", "evening"];

// 南端、西端、北端、東端。格子の中心で判定する。
const forecastAreas = [
  ["水道町・通町筋", 32.795, 130.705, 32.805, 130.720],
  ["健軍・長嶺", 32.770, 130.750, 32.820, 130.785],
  ["熊本駅前", 32.785, 130.685, 32.795, 130.695],
  ["子飼・浄行寺", 32.805, 130.710, 32.820, 130.725],
  ["植木・北方面", 32.865, 130.675, 32.910, 130.710],
];

export function aggregateForecast(stopAggs, stops, { minDays = 2, minCount = 5 } = {}) {
  const cells = historicalCells(stopAggs, stops, minDays, minCount);
  const areas = forecastAreas.map(([name, south, west, north, east]) => {
    const inside = cells.filter(({ s, w, n, e }) => {
      const lat = (s + n) / 2;
      const lon = (w + e) / 2;
      return lat >= south && lat < north && lon >= west && lon < east;
    });
    if (!inside.length) return { name, avgMin: null, grade: null };
    const avgMin = inside.reduce((sum, cell) => sum + cell.avgMin, 0) / inside.length;
    return { name, avgMin, grade: avgMin < 3 ? "順調" : avgMin < 6 ? "やや遅れ" : "遅れ大きめ" };
  });
  return { cells, areas };
}

export function aggregateUsualCells(stopAggs, stops) {
  return historicalCells(stopAggs, stops, 3, 10);
}

function historicalCells(stopAggs, stops, minDays, minCount) {
  const byId = new Map(stops.map(stop => [stop.id, stop]));
  const grid = new Map();
  for (const { stopId, days, avgMaxSec, peakMaxSec } of stopAggs) {
    const stop = byId.get(stopId);
    if (stop && days >= minDays) addToGrid(grid, stop, avgMaxSec, peakMaxSec, days);
  }
  return cellsFromGrid(grid, minCount);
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

export function radarVehicles(trips, lite, nowSec = Date.now() / 1000) {
  const vehicles = [];
  for (const [id, trip] of Object.entries(trips)) {
    const { lat, lon } = trip?.vehicle ?? {};
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    // RT 全体の鮮度判定と同じく、観測から2分を超えた位置は除く。
    if (Number.isFinite(trip.vehicleAt) && nowSec - trip.vehicleAt > 120) continue;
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
