"use strict";

function walkDirectionOffset([lat, lon], [nextLat, nextLon]) {
  const latitudeScale = Math.cos((lat + nextLat) * Math.PI / 360);
  return [(nextLon - lon) * latitudeScale, nextLat - lat];
}

function walkDirectionBearing(from, to) {
  const [east, north] = walkDirectionOffset(from, to);
  return east === 0 && north === 0 ? NaN : Math.atan2(east, north) * 180 / Math.PI;
}

function walkDirectionAngle(first, second) {
  return Math.abs((first - second + 540) % 360 - 180);
}

function projectWalkDirectionPoint(position, route) {
  let nearest = null;
  let total = 0;
  for (let i = 1; i < route.length; i++) {
    const from = route[i - 1];
    const [lat, lon] = route[i];
    const [east, north] = walkDirectionOffset(from, route[i]);
    const [pointEast, pointNorth] = walkDirectionOffset(from, [position.lat, position.lon]);
    const fraction = Math.max(0, Math.min(1,
      (east * pointEast + north * pointNorth) / (east ** 2 + north ** 2)));
    const point = {
      lat: from[0] + (lat - from[0]) * fraction,
      lon: from[1] + (lon - from[1]) * fraction,
    };
    const length = distanceMeters(...from, { lat, lon });
    const distance = distanceMeters(position.lat, position.lon, point);
    if (!nearest || distance < nearest.distance) {
      nearest = {
        point, distance, along: total + length * fraction,
        bearing: walkDirectionBearing(from, route[i]),
      };
    }
    total += length;
  }
  return nearest;
}

function isUsableWalkDirectionPosition({ lat, lon, accuracy, at }) {
  return Number.isFinite(lat) && Number.isFinite(lon) && Number.isFinite(at)
    && Number.isFinite(accuracy) && accuracy >= 0 && accuracy <= 50;
}

function judgeWalkDirection(latlngs, positions, now) {
  const latest = positions[positions.length - 1];
  if (!Number.isFinite(latest?.at) || latest.at > now || now - latest.at > 30000) return "unknown";

  const usable = positions.filter(isUsableWalkDirectionPosition);
  if (usable.length < 3) return "unknown";
  const first = usable[0];
  const middle = usable[Math.floor(usable.length / 2)];
  const last = usable[usable.length - 1];
  if (now - last.at > 30000) return "unknown";
  if (distanceMeters(first.lat, first.lon, last) < Math.max(20, first.accuracy + last.accuracy + 10)) {
    return "unknown";
  }

  const start = [first.lat, first.lon];
  const midpoint = [middle.lat, middle.lon];
  const end = [last.lat, last.lon];
  const consistency = walkDirectionAngle(walkDirectionBearing(start, midpoint), walkDirectionBearing(midpoint, end));
  if (!Number.isFinite(consistency) || consistency > 60) return "unknown";

  const route = latlngs.filter(([lat, lon], i) =>
    i === 0 || lat !== latlngs[i - 1][0] || lon !== latlngs[i - 1][1]);
  if (route.length < 2) return "unknown";
  const endProjection = projectWalkDirectionPoint(last, route);
  if (endProjection.distance > Math.max(30, last.accuracy)) return "unknown";

  for (let i = 1; i < route.length - 1; i++) {
    const turn = walkDirectionAngle(walkDirectionBearing(route[i - 1], route[i]),
      walkDirectionBearing(route[i], route[i + 1]));
    if (turn >= 45 && distanceMeters(...route[i], endProjection.point) <= 15) return "unknown";
  }

  const startProjection = projectWalkDirectionPoint(first, route);
  const angle = walkDirectionAngle(walkDirectionBearing(start, end), endProjection.bearing);
  if (angle <= 30 && endProjection.along > startProjection.along) return "ok";
  if (angle >= 150 && endProjection.along < startProjection.along) return "reverse";
  return "unknown";
}

const walkDirectionCopy = {
  ok: ["合ってるよ、そのまま", "このまま道なりに進んでください。"],
  reverse: ["逆だよ、振り向いて", "来た道を戻る向きが正解です。"],
  unknown: ["わからない", "もう少し歩くと分かることがあります。図と地図でも確かめてください。"],
};

let walkDirectionSession = null;
let walkDirectionPhotoUrl = null;

function showWalkDirection(result, status = "") {
  const [answer, next] = walkDirectionCopy[result];
  if ($("walk-direction-answer").textContent !== answer) {
    $("walk-direction-answer").textContent = answer;
    $("walk-direction-next").textContent = next;
  }
  $("walk-direction-status").textContent = status;
}

function stopWalkDirectionWatch(session) {
  const watch = session.watch;
  session.watch = null;
  session.positions.length = 0;
  if (!watch) return;
  clearTimeout(watch.expiry);
  navigator.geolocation.clearWatch(watch.id);
}

function startWalkDirectionWatch(session) {
  if (document.hidden || session.watch) return;
  showWalkDirection("unknown", "位置を探しています…");
  const geolocation = navigator.geolocation;
  if (!geolocation) {
    showWalkDirection("unknown", "位置が取れませんでした");
    return;
  }

  const watch = { id: null, expiry: null };
  session.watch = watch;
  watch.id = geolocation.watchPosition(position => {
    if (session.watch !== watch) return;
    const { latitude: lat, longitude: lon, accuracy } = position.coords;
    session.positions.push({ lat, lon, accuracy, at: position.timestamp });
    if (session.positions.length > 20) session.positions.shift();
    const now = Date.now();
    const result = judgeWalkDirection(session.latlngs, session.positions, now);
    showWalkDirection(result);
    clearTimeout(watch.expiry);
    if (result !== "unknown") {
      const latestUsable = session.positions.filter(isUsableWalkDirectionPosition).pop();
      watch.expiry = setTimeout(() => showWalkDirection("unknown", "位置を探しています…"),
        latestUsable.at + 30001 - now);
    }
  }, () => {
    if (session.watch !== watch) return;
    session.positions.length = 0;
    clearTimeout(watch.expiry);
    showWalkDirection("unknown", "位置が取れませんでした");
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 });
}

function openWalkDirection(latlngs, { fromName, toName }) {
  if (walkDirectionSession) return;
  walkDirectionSession = { latlngs, fromName, toName, positions: [], watch: null, trigger: document.activeElement };
  $("walk-diagram-modal").inert = true;
  $("walk-direction-modal").hidden = false;
  showWalkDirection("unknown", "位置を探しています…");
  $("walk-direction-close").focus();
  startWalkDirectionWatch(walkDirectionSession);
}

function showWalkDirectionPhoto(file) {
  const preview = $("walk-direction-photo-preview");
  if (walkDirectionPhotoUrl) URL.revokeObjectURL(walkDirectionPhotoUrl);
  walkDirectionPhotoUrl = file ? URL.createObjectURL(file) : null;
  preview.hidden = !walkDirectionPhotoUrl;
  if (walkDirectionPhotoUrl) preview.src = walkDirectionPhotoUrl;
  else preview.removeAttribute("src");
}

function closeWalkDirection() {
  const session = walkDirectionSession;
  if (!session) return;
  stopWalkDirectionWatch(session);
  walkDirectionSession = null;
  $("walk-direction-photo").value = "";
  showWalkDirectionPhoto();
  $("walk-direction-modal").hidden = true;
  $("walk-diagram-modal").inert = false;
  session.trigger?.focus();
}

$("walk-direction-close").addEventListener("click", closeWalkDirection);
$("walk-direction-back").addEventListener("click", closeWalkDirection);
$("walk-direction-map").addEventListener("click", () => {
  const { latlngs, fromName, toName } = walkDirectionSession;
  closeWalkDirection();
  $("place-map-modal").classList.add("home-place-map");
  openWalkRouteMap({ from: latlngs[0], to: latlngs[latlngs.length - 1], fromName, toName });
});
$("walk-direction-photo").addEventListener("change", event => {
  if (walkDirectionSession) showWalkDirectionPhoto(event.target.files[0]);
});
document.addEventListener("visibilitychange", () => {
  if (!walkDirectionSession) return;
  if (document.hidden) stopWalkDirectionWatch(walkDirectionSession);
  else startWalkDirectionWatch(walkDirectionSession);
});
