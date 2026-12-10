import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [route, places] = await Promise.all(
  ["route", "places"].map(name => readFile(new URL(`../public/js/${name}.js`, import.meta.url), "utf8")),
);

function readFunction(source, name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}

const { distanceMeters, walkDiagramSteps, walkDiagramLandmark } = new Function([
  readFunction(places, "distanceMeters"),
  ...["walkDiagramEntries", "walkDiagramSteps", "walkDiagramLandmark"].map(name => readFunction(route, name)),
  "return { distanceMeters, walkDiagramSteps, walkDiagramLandmark };",
].join("\n"))();

const point = (north, east) => [32.8 + north * .00001, 130.7 + east * .00001];
const distance = (from, [lat, lon]) => distanceMeters(...from, { lat, lon });
const start = { type: "start" };
const a = point(0, 0);
const b = point(80, 0);
const c = point(80, 80);
const d = point(160, 80);
const n = point(160, 0);

assert.deepEqual(walkDiagramSteps([a, b, n]), [
  start, { type: "goal", metersFromPrev: distance(a, b) + distance(b, n) },
]);
const right = walkDiagramSteps([a, b, c]);
assert.deepEqual(right.slice(0, 2), [start, { type: "turn", direction: "right", metersFromPrev: distance(a, b) }]);
assert.equal(right[2].type, "goal");
assert.ok(Math.abs(right[2].metersFromPrev - distance(b, c)) < 1e-8);
assert.equal(walkDiagramSteps([a, b, point(80, -80)])[1].direction, "left");

const multiple = walkDiagramSteps([a, b, c, d]);
assert.deepEqual(multiple.map(step => step.type), ["start", "turn", "turn", "goal"]);
assert.deepEqual(multiple.slice(1, 3).map(step => step.direction), ["right", "left"]);
for (const [i, [from, to]] of [[a, b], [b, c], [c, d]].entries()) {
  assert.ok(Math.abs(multiple[i + 1].metersFromPrev - distance(from, to)) < 1e-8);
}

assert.deepEqual(walkDiagramSteps([a, b, point(160, 25), point(240, 0)]).map(step => step.type),
  ["start", "goal"]);
for (const points of [[], [a]]) {
  assert.deepEqual(walkDiagramSteps(points), [start, { type: "goal", metersFromPrev: 0 }]);
}

const noise = point(80, -2);
assert.ok(distance(b, noise) < 5);
const noisy = walkDiagramSteps([a, b, noise, c]);
assert.equal(noisy[1].direction, "right");
assert.equal(noisy[1].metersFromPrev, distance(a, b));
assert.deepEqual(noisy.map(step => step.type), ["start", "turn", "goal"]);

const close = point(80, 20);
const merged = walkDiagramSteps([a, b, close, point(20, 0)]);
assert.ok(distance(b, close) < 40);
assert.deepEqual(merged.map(step => step.type), ["start", "turn", "goal"]);
assert.equal(merged[1].metersFromPrev, distance(a, b) + distance(b, close));

const pois = {
  park: [["公園", ...point(60, 0)]],
  shop: [["お店", ...point(20, 0), "熊本店"]],
};
assert.equal(walkDiagramLandmark(pois, ...a), "お店 熊本店");
assert.equal(walkDiagramLandmark(pois, ...point(60, 0)), "公園");
assert.equal(walkDiagramLandmark(pois, ...point(160, 0)), null);
assert.equal(walkDiagramLandmark(null, ...a), null);

const show = readFunction(route, "showItinerary");
assert.match(show, /const destination = itineraryDestinationOf\(item\);\s+if \(destination\?\.privateHome === true[^{}]+\{\s+void addWalkDiagramButton\(currentItinerary, destination\.place\);\s+\}/);
const add = readFunction(route, "addWalkDiagramButton");
assert.match(add, /if \(route\?\.road === true && currentItinerary === itinerary[^{}]+\{[^{}]+\$\("itinerary-steps"\)\.after\(button\);\s+\}/);
assert.equal((route.match(/addWalkDiagramButton\(/g) ?? []).length, 2);
console.log("walk diagram steps, landmarks and button guards passed");
