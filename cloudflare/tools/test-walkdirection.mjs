import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const [places, direction, route, index] = await Promise.all(
  ["js/places.js", "js/walk-direction.js", "js/route.js", "index.html"]
    .map(path => readFile(new URL(`../public/${path}`, import.meta.url), "utf8")),
);

function readFunction(source, name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}

const judgeWalkDirection = new Function([
  readFunction(places, "distanceMeters"),
  ...["walkDirectionOffset", "walkDirectionBearing", "walkDirectionAngle",
    "projectWalkDirectionPoint", "isUsableWalkDirectionPosition", "judgeWalkDirection"]
    .map(name => readFunction(direction, name)),
  "return judgeWalkDirection;",
].join("\n"))();

const now = 100000;
const point = (north, east = 0) => [32.8 + north * .00001, 130.7 + east * .00001];
const straight = [point(0), point(200)];
const corner = [point(0), point(100), point(100, 100)];
function positions(norths, { east = 0, accuracy = 5, age = 0 } = {}) {
  return norths.map((north, i) => {
    const [lat, lon] = point(north, east);
    return { lat, lon, accuracy, at: now - age - (norths.length - 1 - i) * 3000 };
  });
}

const cases = [
  ["約22m通過", straight, positions([180, 200, 220]), "passed"],
  ["到着", straight, positions([160, 180, 200]), "arrived"],
  ["わずかに通過", straight, positions([170, 190, 212]), "unknown"],
  ["誤差内の通過", straight, positions([140, 180, 220], { accuracy: 25 }), "unknown"],
  ["道なりに進む", straight, positions([20, 40, 60]), "ok"],
  ["逆向きに進む", straight, positions([60, 40, 20]), "reverse"],
  ["ほとんど動いていない", straight, positions([20, 21, 22]), "unknown"],
  ["道から離れている", straight, positions([20, 40, 60], { east: 50 }), "unknown"],
  ["最後の位置が古い", straight, positions([20, 40, 60], { age: 31000 }), "unknown"],
  ["精度が粗い位置だけ", straight, positions([20, 40, 60], { accuracy: 60 }), "unknown"],
  ["曲がり角の頂点付近", corner, positions([30, 60, 95]), "unknown"],
  ["中間点がない", straight, positions([20, 60]), "unknown"],
  ["移動方向が前半と後半で反転する", straight, positions([20, 100, 60]), "unknown"],
  ["同じ座標が道順で連続する", [point(0), point(0), point(200)], positions([20, 40, 60]), "ok"],
  ["新しい測位が低精度で使える位置が古い", straight,
    [...positions([20, 40, 60], { age: 31000 }), ...positions([80], { accuracy: 60 })], "unknown"],
];
for (const [label, latlngs, readings, expected] of cases) {
  assert.equal(judgeWalkDirection(latlngs, readings, now), expected, label);
}

assert.match(direction, /\.watchPosition\(/);
assert.match(direction, /\.clearWatch\(/);
assert.match(direction, /addEventListener\("visibilitychange",/);
assert.doesNotMatch(direction, /fetch|XMLHttpRequest|localStorage|sessionStorage|indexedDB/);
assert.match(index, /<input\b[^>]*type="file"[^>]*accept="image\/\*"[^>]*capture="environment"/);
assert.match(index, /<script src="\/js\/route\.js"><\/script>\s*<script src="\/js\/walk-direction\.js"><\/script>/);
assert.match(readFunction(route, "openWalkDiagram"),
  /if \(\(homeMinutes !== undefined \|\| itinerary\.simpleResult\) && latlngs\.length >= 2\) \{\s*const direction = element\("button", "方向あってる？"[^\n]*\n\s*direction\.type = "button";\s*direction\.addEventListener\("click", \(\) => openWalkDirection\(latlngs,/);
assert.match(readFunction(route, "closeWalkDiagram"), /closeWalkDirection\(\)/);

function cameraEnvironment({ orientation = {}, mediaDevices } = {}) {
  const elements = new Map();
  const listeners = new Map();
  let refresh;
  let time = now;
  function $(id) {
    if (!elements.has(id)) {
      elements.set(id, {
        hidden: id === "walk-direction-camera-view",
        disabled: false,
        srcObject: null,
        addEventListener(type, handler) { this[type] = handler; },
        removeAttribute() {},
        focus() {},
        play: async () => {},
        style: {},
        dataset: {},
      });
    }
    return elements.get(id);
  }

  const context = {
    $,
    window: {
      DeviceOrientationEvent: orientation,
      addEventListener: (type, callback) => listeners.set(type, callback),
      removeEventListener: type => listeners.delete(type),
    },
    document: { hidden: false, addEventListener() {} },
    navigator: { mediaDevices },
    Date: { now: () => time },
    setInterval: callback => { refresh = callback; },
    clearInterval: () => { refresh = undefined; },
  };
  runInNewContext(readFunction(places, "distanceMeters") + "\n" + direction, context);
  const session = { latlngs: straight, positions: positions([40]), camera: null };
  return { $, listeners, context, session, advance(ms) { time += ms; refresh?.(); } };
}

const { context: { walkDirectionArrow, walkDirectionCameraBearing } } = cameraEnvironment();
for (const [bearing, heading, angle, result] of [
  [5, 355, 10, "ok"], [330, 0, -30, "ok"], [31, 0, 31, "unknown"],
  [90, 0, 90, "unknown"], [150, 0, 150, "reverse"], [0, 180, -180, "reverse"],
  [0, NaN, 0, "unknown"], [NaN, 0, 0, "unknown"],
]) {
  const arrow = walkDirectionArrow(bearing, heading);
  assert.equal(arrow.angle, angle);
  assert.equal(arrow.result, result);
}
assert.equal(walkDirectionCameraBearing(straight, positions([40])[0], now), 0);
assert.ok(Number.isNaN(walkDirectionCameraBearing(straight, positions([210])[0], now)));
assert.ok(Number.isNaN(walkDirectionCameraBearing(straight, positions([40], { age: 31000 })[0], now)));

const { walkCompassVerdict, smoothWalkCompassHeading } = cameraEnvironment().context;
const eastBearing = walkDirectionCameraBearing(corner, positions([100], { east: 30 })[0], now);
assert.equal(eastBearing, 90);
for (const [bearing, heading, expected] of [
  [eastBearing, 65, "合ってます"], [0, 335, "合ってます"], [-10, 5, "合ってます"],
  [0, 26, "道の線に向きを合わせて"], [0, 205, "道の線に向きを合わせて"],
  [0, 156, "逆かもしれません"], [-90, 90, "逆かもしれません"],
  [NaN, 0, "方向は分かりません"], [0, NaN, "方向は分かりません"],
]) assert.equal(walkCompassVerdict(bearing, heading), expected);
assert.equal(smoothWalkCompassHeading(NaN, 85), 85);
assert.equal(smoothWalkCompassHeading(359, 4), 0);
assert.equal(smoothWalkCompassHeading(1, 356), 0);

for (const permission of ["granted", "denied", "pending"]) {
  let resolvePermission;
  const compass = cameraEnvironment({ orientation: {
    requestPermission: () => new Promise(resolve => { resolvePermission = resolve; }),
  } });
  const { context, $, listeners } = compass;
  Object.assign(context, { ensureLeaflet: async () => false, clearTimeout, setTimeout });
  Object.assign($("walk-compass-toggle"), { setAttribute() {}, querySelector: () => ({ style: {} }) });
  let cleared;
  context.navigator.geolocation = {
    watchPosition(success) {
      const [latitude, longitude] = point(40);
      success({ coords: { latitude, longitude, accuracy: 5 }, timestamp: now });
      return 0;
    },
    clearWatch(id) { cleared = id; },
  };
  const opened = context.openWalkCompass(straight);
  assert.equal(typeof resolvePermission, "function");
  if (permission === "pending") context.closeWalkCompass();
  resolvePermission(permission === "denied" ? "denied" : "granted");
  await opened;
  if (permission === "granted") {
    listeners.get("deviceorientationabsolute")({ absolute: true, alpha: 350 });
    assert.equal($("walk-compass-map").style.transform, "rotate(-10deg)");
    assert.equal($("walk-compass-answer").textContent, "合ってます");
    $("walk-compass-toggle").click();
    assert.equal($("walk-compass-map").style.transform, "rotate(0deg)");
    $("walk-compass-toggle").click();
    assert.equal($("walk-compass-map").style.transform, "rotate(-10deg)");
  } else {
    assert.equal(listeners.size, 0);
    assert.equal($("walk-compass-answer").textContent, "方向は分かりません");
  }
  context.closeWalkCompass();
  assert.equal(cleared, 0);
  assert.equal(listeners.size, 0);
}

function assertTextView({ $, listeners, session }) {
  assert.equal(session.camera, null);
  assert.equal($("walk-direction-text").hidden, false);
  assert.equal($("walk-direction-camera-view").hidden, true);
  assert.equal($("walk-direction-camera").disabled, false);
  assert.equal($("walk-direction-video").srcObject, null);
  assert.equal(listeners.size, 0);
}

let cameraCalls = 0;
const rejectedMedia = { getUserMedia: async () => { cameraCalls++; throw Error("denied"); } };
for (const options of [
  {},
  { orientation: null, mediaDevices: rejectedMedia },
  { orientation: { requestPermission: async () => "denied" }, mediaDevices: rejectedMedia },
  { orientation: { requestPermission() { throw Error("denied"); } }, mediaDevices: rejectedMedia },
]) {
  const env = cameraEnvironment(options);
  await env.context.startWalkDirectionCamera(env.session);
  assertTextView(env);
}
assert.equal(cameraCalls, 0);
const cameraDenied = cameraEnvironment({ mediaDevices: rejectedMedia });
await cameraDenied.context.startWalkDirectionCamera(cameraDenied.session);
assert.equal(cameraCalls, 1);
assertTextView(cameraDenied);

let stops = 0;
const track = { stop() { stops++; }, addEventListener() {} };
const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
let orientationRequests = 0;
const env = cameraEnvironment({
  orientation: { requestPermission: async () => { orientationRequests++; return "granted"; } },
  mediaDevices: { getUserMedia: async constraints => {
    assert.equal(constraints.video.facingMode.ideal, "environment");
    assert.equal(constraints.audio, false);
    return stream;
  } },
});
const starting = env.context.startWalkDirectionCamera(env.session);
assert.equal(orientationRequests, 1, "方位の許可はタップと同じ呼び出し内");
await starting;
assert.equal(env.$("walk-direction-camera-view").hidden, true);
const heading = env.listeners.get("deviceorientationabsolute");
heading({ absolute: true, alpha: 0 });
assert.equal(env.$("walk-direction-camera-view").hidden, false);
assert.equal(env.$("walk-direction-camera-answer").textContent, "わからない");
heading({ absolute: true, alpha: 355 });
assert.equal(env.$("walk-direction-arrow").style.transform, "rotate(-5deg)");
assert.equal(env.$("walk-direction-camera-answer").textContent, "合ってるよ、そのまま");
heading({ absolute: true, alpha: 180 });
assert.equal(env.$("walk-direction-camera-answer").textContent, "わからない");
heading({ absolute: true, alpha: 180 });
assert.equal(env.$("walk-direction-camera-answer").textContent, "逆だよ、振り向いて");
env.advance(1001);
assert.equal(env.$("walk-direction-camera-answer").textContent, "わからない");
runInNewContext("walkDirectionSession = session;", Object.assign(env.context, { session: env.session }));
env.context.closeWalkDirection();
assertTextView(env);
assert.equal(stops, 1);

await env.context.startWalkDirectionCamera(env.session);
env.listeners.get("deviceorientation")({ absolute: false, alpha: 0 });
env.advance(3000);
assertTextView(env);
assert.equal(stops, 2);

let deliverStream;
const pending = cameraEnvironment({
  mediaDevices: { getUserMedia: () => new Promise(resolve => { deliverStream = resolve; }) },
});
const opening = pending.context.startWalkDirectionCamera(pending.session);
pending.context.stopWalkDirectionCamera(pending.session);
deliverStream(stream);
await opening;
assertTextView(pending);
assert.equal(stops, 3);

console.log(`test-walkdirection: OK（GPS 判定 ${cases.length} ケース、ソース検証 8 件、カメラ表示・フォールバック・停止）`);
