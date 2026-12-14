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
        point, distance, along: total + length * fraction, next: route[i], fraction,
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
  const goal = route[route.length - 1];
  const remaining = distanceMeters(...goal, last);
  if (remaining <= 10) return last.accuracy <= 10 ? "arrived" : "unknown";
  if (endProjection.next === goal && endProjection.fraction === 1) {
    // 終点で切り詰めた投影距離では、通過後も前進に見える。
    const beyond = walkDirectionAngle(endProjection.bearing, walkDirectionBearing(goal, end));
    if (angle <= 30 && beyond <= 30 && remaining >= 20 && remaining > last.accuracy
        && endProjection.along > startProjection.along) return "passed";
    return "unknown";
  }
  if (angle <= 30 && endProjection.along > startProjection.along) return "ok";
  if (angle >= 150 && endProjection.along < startProjection.along) return "reverse";
  return "unknown";
}

const walkDirectionCopy = {
  arrived: ["到着地点の近くです", "周りを見て、図の到着地点を確かめてください。"],
  passed: ["到着地点を通り過ぎたかもしれません", "立ち止まって、図と現在地を確かめてください。"],
  ok: ["合ってるよ、そのまま", "このまま道なりに進んでください。"],
  reverse: ["逆だよ、振り向いて", "来た道を戻る向きが正解です。"],
  unknown: ["わからない", "もう少し歩くと分かることがあります。図と地図でも確かめてください。"],
};

let walkDirectionSession = null;
let walkDirectionPhotoUrl = null;

function walkDirectionArrow(routeBearing, heading) {
  if (!Number.isFinite(routeBearing) || !Number.isFinite(heading)) {
    return { angle: 0, result: "unknown" };
  }
  const angle = ((routeBearing - heading + 180) % 360 + 360) % 360 - 180;
  const difference = Math.abs(angle);
  const result = difference <= 30 ? "ok" : difference >= 150 ? "reverse" : "unknown";
  return { angle, result };
}

function walkDirectionCameraBearing(route, position, now) {
  if (!position || !isUsableWalkDirectionPosition(position) ||
      position.at > now || now - position.at > 30000) return NaN;
  const projection = projectWalkDirectionPoint(position, route);
  if (!projection || projection.fraction === 1 || projection.distance > Math.max(30, position.accuracy)) return NaN;
  // At a waypoint, GPS error can put the target on either side of the user.
  if (distanceMeters(position.lat, position.lon, { lat: projection.next[0], lon: projection.next[1] })
      <= Math.max(5, position.accuracy)) return NaN;
  return walkDirectionBearing([position.lat, position.lon], projection.next);
}

function readWalkDirectionHeading(event) {
  if (Number.isFinite(event.webkitCompassHeading) && event.webkitCompassHeading >= 0) {
    return Number.isFinite(event.webkitCompassAccuracy) &&
      event.webkitCompassAccuracy >= 0 && event.webkitCompassAccuracy <= 20
      ? event.webkitCompassHeading : NaN;
  }
  return event.absolute && Number.isFinite(event.alpha) ? (360 - event.alpha) % 360 : NaN;
}

function stopWalkDirectionCamera(session, restoreFocus = false) {
  const camera = session.camera;
  if (!camera) return;
  session.camera = null;
  clearInterval(camera.refresh);
  window.removeEventListener("deviceorientation", camera.onOrientation);
  window.removeEventListener("deviceorientationabsolute", camera.onOrientation);
  camera.stream?.getTracks().forEach(track => track.stop());
  $("walk-direction-video").srcObject = null;
  $("walk-direction-camera-view").hidden = true;
  $("walk-direction-text").hidden = false;
  $("walk-direction-camera").disabled = false;
  if (restoreFocus) $("walk-direction-camera").focus();
}

async function startWalkDirectionCamera(session) {
  const orientation = window.DeviceOrientationEvent;
  const media = navigator.mediaDevices;
  if (!session || session.camera || document.hidden || !orientation || !media?.getUserMedia) return;

  const route = session.latlngs.filter(([lat, lon], i, points) =>
    i === 0 || lat !== points[i - 1][0] || lon !== points[i - 1][1]);
  const camera = { reading: null, heading: NaN, stream: null, ready: false };
  session.camera = camera;
  $("walk-direction-camera").disabled = true;

  function refresh() {
    const now = Date.now();
    const view = $("walk-direction-camera-view");
    if (!camera.reading && now >= camera.headingDeadline) {
      stopWalkDirectionCamera(session, true);
      return;
    }
    if (!camera.ready || !camera.reading) return;
    const heading = now - camera.reading.at <= 1000 ? camera.heading : NaN;
    const { positions } = session;
    const routeBearing = walkDirectionCameraBearing(route, positions[positions.length - 1], now);
    const { angle, result } = walkDirectionArrow(routeBearing, heading);
    $("walk-direction-arrow").style.transform = `rotate(${angle}deg)`;
    $("walk-direction-camera-guide").dataset.result = result;
    const answer = $("walk-direction-camera-answer");
    if (answer.textContent !== walkDirectionCopy[result][0]) answer.textContent = walkDirectionCopy[result][0];
    if (view.hidden) {
      $("walk-direction-text").hidden = true;
      view.hidden = false;
      $("walk-direction-camera-back").focus();
    }
  }

  camera.onOrientation = event => {
    const heading = readWalkDirectionHeading(event);
    if (!Number.isFinite(heading)) return;
    const now = Date.now();
    const previous = camera.reading;
    camera.heading = previous && now - previous.at <= 1000 &&
      walkDirectionAngle(heading, previous.heading) <= 15 ? heading : NaN;
    camera.reading = { heading, at: now };
    refresh();
  };

  try {
    // Call the iOS permission method before the first await, in the click handler.
    if (typeof orientation.requestPermission === "function" &&
        await orientation.requestPermission() !== "granted") {
      if (session.camera === camera) stopWalkDirectionCamera(session, true);
      return;
    }
    if (session.camera !== camera) return;
    camera.headingDeadline = Date.now() + 3000;
    window.addEventListener("deviceorientation", camera.onOrientation);
    window.addEventListener("deviceorientationabsolute", camera.onOrientation);
    camera.refresh = setInterval(refresh, 250);
    const stream = await media.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
    if (session.camera !== camera) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    camera.stream = stream;
    for (const track of stream.getVideoTracks()) {
      track.addEventListener("ended", () => {
        if (session.camera === camera) stopWalkDirectionCamera(session, true);
      });
    }
    const video = $("walk-direction-video");
    video.srcObject = stream;
    await video.play();
    if (session.camera !== camera) return;
    camera.ready = true;
    refresh();
  } catch {
    if (session.camera === camera) stopWalkDirectionCamera(session, true);
  }
}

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
  walkDirectionSession = { latlngs, fromName, toName, positions: [], watch: null, camera: null, trigger: document.activeElement };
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
  stopWalkDirectionCamera(session);
  stopWalkDirectionWatch(session);
  walkDirectionSession = null;
  $("walk-direction-photo").value = "";
  showWalkDirectionPhoto();
  $("walk-direction-modal").hidden = true;
  $("walk-diagram-modal").inert = false;
  session.trigger?.focus();
}

$("walk-direction-close").addEventListener("click", closeWalkDirection);
$("walk-direction-camera").addEventListener("click", () => void startWalkDirectionCamera(walkDirectionSession));
$("walk-direction-camera-back").addEventListener("click", () => {
  if (walkDirectionSession) stopWalkDirectionCamera(walkDirectionSession, true);
});
$("walk-direction-camera-close").addEventListener("click", closeWalkDirection);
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
  if (document.hidden) {
    stopWalkDirectionCamera(walkDirectionSession, true);
    stopWalkDirectionWatch(walkDirectionSession);
  } else {
    startWalkDirectionWatch(walkDirectionSession);
  }
});
