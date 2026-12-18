// 出典：© OpenStreetMap contributors / Nominatim 熊本市行政界
// polygon_threshold=0.002 で簡略化、2026-12-19 取得。
import boundary from "./kumamoto-city-boundary.json" with { type: "json" };

const [ring] = boundary.coordinates;

export function inKumamotoCity(lat, lon) {
  // 東向きの半直線と閉じた外周との交差回数が奇数なら市内。
  let inside = false;
  for (let i = 1; i < ring.length; i++) {
    const [x1, y1] = ring[i - 1], [x2, y2] = ring[i];
    if ((y1 > lat) === (y2 > lat)) continue;
    if (lon < x1 + (lat - y1) * (x2 - x1) / (y2 - y1)) inside = !inside;
  }
  return inside;
}

export function hasCityStop(trip, stops) {
  return trip.some(([index]) => {
    const stop = stops[index];
    return stop && inKumamotoCity(stop.lat, stop.lon);
  });
}
