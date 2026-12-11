import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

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
  /if \(latlngs\.length >= 2\) \{\s*const direction = element\("button", "方向あってる？"[^\n]*\n\s*direction\.type = "button";\s*direction\.addEventListener\("click", \(\) => openWalkDirection\(latlngs,/);
assert.match(readFunction(route, "closeWalkDiagram"), /closeWalkDirection\(\)/);

console.log(`test-walkdirection: OK（判定 ${cases.length} ケース、ソース検証 8 件）`);
