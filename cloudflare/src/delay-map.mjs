const DIVISIONS = 200; // 1度を200分割（0.005度）
const WINDOW_SEC = 45 * 60;

export function aggregateDelayCells(trips, stops, nowSec) {
  const byId = new Map(stops.map(stop => [stop.id, stop]));
  const grid = new Map();
  for (const [tripId, trip] of Object.entries(trips)) {
    const prefix = tripId.slice(0, tripId.indexOf(":") + 1);
    for (const [id, { arr, delay }] of Object.entries(trip.stops ?? {})) {
      if (arr == null || arr < nowSec - WINDOW_SEC || arr > nowSec || !Number.isFinite(delay)) continue;
      const stop = byId.get(prefix + id);
      if (!stop) continue;
      const row = Math.floor(stop.lat * DIVISIONS);
      const col = Math.floor(stop.lon * DIVISIONS);
      const key = `${row},${col}`;
      let cell = grid.get(key);
      if (!cell) {
        cell = { row, col, total: 0, count: 0, max: delay };
        grid.set(key, cell);
      }
      cell.total += delay;
      cell.count++;
      cell.max = Math.max(cell.max, delay);
    }
  }
  return Array.from(grid.values()).filter(cell => cell.count >= 3).map(({ row, col, total, count, max }) => ({
    s: row / DIVISIONS, w: col / DIVISIONS, n: (row + 1) / DIVISIONS, e: (col + 1) / DIVISIONS,
    avgMin: Math.floor(total / count / 60), maxMin: Math.floor(max / 60), count,
  }));
}
