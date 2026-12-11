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
assert.match(show, /section\.hidden = false;\s+const destination = itineraryDestinationOf\(item\);\s+if \(destination\?\.privateHome === true && \(kind === "direct" \|\| kind === "transfer"\)\s+&& item\.walkDestMinutes && !document\.body\.classList\.contains\("simple-mode"\)\) \{\s+void addWalkDiagramButton\(currentItinerary, destination\.place\);\s+\}/);
assert.equal((route.match(/addWalkDiagramButton\(/g) ?? []).length, 2);

function element(tag, text, className) {
  return {
    tag, text, className, children: [],
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(type, handler) { this[type] = handler; },
    focus() {},
  };
}

const home = { name: "登録した自宅名", lat: 32.812345, lon: 130.712345 };
const itinerary = { item: { arrStopName: "降車バス停" } };
async function renderDiagram({
  nearest = { name: "最寄りバス停", distance: 81 },
  destinationPoint = c, road = true, stale = false, hidden = false, simple = false,
} = {}) {
  const urls = [];
  const nodes = {
    itinerary: { hidden },
    "itinerary-steps": { after(button) { this.button = button; } },
    "walk-diagram-modal": { hidden: true },
    "walk-diagram-content": element("div"),
    "walk-diagram-close": element("button"),
  };
  const deps = {
    $: id => nodes[id],
    document: { body: { classList: { contains: name => name === "simple-mode" && simple } } },
    currentItinerary: stale ? {} : itinerary,
    nearestHomeStop(position) {
      assert.deepEqual(position, { lat: home.lat, lon: home.lon });
      return nearest;
    },
    itineraryStopPoint: name => ({
      "降車バス停": a,
      "最寄りバス停": destinationPoint,
    })[name] ?? null,
    element,
    timeoutSignal: () => undefined,
    async fetch(url) {
      urls.push(url);
      return {
        ok: road,
        json: async () => ({ routes: [{ geometry: { coordinates: [a, b, c].map(([lat, lon]) => [lon, lat]) } }] }),
      };
    },
    lockBodyScroll() {},
    loadPoiData: async () => null,
  };
  const addButton = new Function(...Object.keys(deps), [
    readFunction(places, "distanceMeters"),
    ...["fetchWalkRouteLatLngs", "resolveWalkLatLngs", "walkDiagramEntries",
      "walkDiagramLandmark", "openWalkDiagram", "addWalkDiagramButton"].map(name => readFunction(route, name)),
    "return addWalkDiagramButton;",
  ].join("\n"))(...Object.values(deps));
  await addButton(itinerary, home);
  const button = nodes["itinerary-steps"].button;
  button?.click();
  return { urls, button, rows: nodes["walk-diagram-content"].children[0]?.children };
}

const expectedStart = ["降車バス停", "ここで降ります"];
const diagram = await renderDiagram();
assert.deepEqual(diagram.urls, [
  `https://router.project-osrm.org/route/v1/foot/${a[1]},${a[0]};${c[1]},${c[0]}?overview=full&geometries=geojson`,
]);
for (const coordinate of [home.lat, home.lon]) {
  assert.ok(!diagram.urls[0].includes(String(coordinate)));
}
assert.deepEqual(diagram.rows[0].children.map(node => node.text), expectedStart);
assert.ok(diagram.rows.some(row => row.className === "walk-diagram-card walk-diagram-turn"));
assert.deepEqual(diagram.rows.at(-2).children.map(node => node.text), ["最寄りバス停", "自宅の最寄りのバス停"]);
assert.equal(diagram.rows.at(-1).text, "ここから自宅まで 約2分");
assert.ok(!JSON.stringify(diagram.rows).includes(home.name));

for (const [distance, minutes] of [[0, 1], [80, 1], [81, 2], [160, 2], [161, 3]]) {
  const same = await renderDiagram({ nearest: { name: "降車バス停", distance } });
  assert.deepEqual(same.urls, []);
  assert.equal(same.rows.length, 2);
  assert.deepEqual(same.rows[0].children.map(node => node.text), expectedStart);
  assert.equal(same.rows[1].text, `ここから自宅まで 約${minutes}分`);
  assert.equal(same.rows[1].className, "walk-diagram-segment");
}

const failed = await renderDiagram({ road: false });
assert.equal(failed.urls.length, 1);
assert.equal(failed.button, undefined);
for (const options of [{ nearest: null }, { destinationPoint: null }]) {
  const missing = await renderDiagram(options);
  assert.deepEqual(missing.urls, []);
  assert.equal(missing.button, undefined);
}
for (const guard of ["stale", "hidden", "simple"]) {
  const same = await renderDiagram({ nearest: { name: "降車バス停", distance: 0 }, [guard]: true });
  assert.deepEqual(same.urls, []);
  assert.equal(same.button, undefined);
}
console.log("walk diagram steps, landmarks, OSRM coordinates, minutes and button guards passed");
