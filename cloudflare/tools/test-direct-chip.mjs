import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const source = await readFile(new URL("../public/js/route.js", import.meta.url), "utf8");
assert.match(html, /id="route-tram-toggle"[^\n]*<\/button>\s*<button type="button" id="route-direct-toggle" aria-pressed="false">乗り換えなし<\/button>/);

function extract(start) {
  const index = source.indexOf(start);
  assert.ok(index >= 0, start);
  return source.slice(index, source.indexOf("\n}\n", index) + 3);
}

const transfers = Array.from({ length: 5 }, (_, arr) => ({ kind: "transfer", arr }));
const directs = Array.from({ length: 6 }, (_, i) => ({ kind: "direct", arr: i + 5 }));
let candidates = [...transfers, ...directs];
let visible, pressed, click, pending;
const storage = new Map();
const toggle = {
  setAttribute(name, value) { assert.equal(name, "aria-pressed"); pressed = value; },
  getAttribute: () => pressed,
  addEventListener(name, handler) { assert.equal(name, "click"); click = handler; },
};
const noop = () => {};
const box = {
  replaceChildren() { visible = []; },
  append(node) { if (node?.text) visible.push(node.text); },
};
const controls = { "route-results": box, itinerary: {}, "arrive-by-time": {} };
const context = {
  $: id => controls[id], directToggle: toggle, directPreference: "direct",
  localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
  document: { body: { classList: { contains: () => false } } },
  fullLoaded: true, fullLoadFailed: false, routeRenderGeneration: 0,
  routeOrigin: { name: "出発" }, routeDestination: { ids: new Set(), wideIds: new Set() },
  isAlreadyHome: noop, updateRouteOptionsVisibility: noop, updateDayChips: noop,
  arriveBySelected: noop, tomorrowSelected: noop, departStartAt: () => null,
  element: (_, text) => ({ text, setAttribute: noop, append: noop, remove: noop }), skeletonCard: noop,
  collectRouteCards: () => candidates, cardsStartTomorrow: noop, walkCard: noop,
  appendRouteCards: (_, cards) => { visible = cards; },
};
runInNewContext(extract("function routeDirectOnly(") + extract("async function renderRouteResults("), context);
const render = context.renderRouteResults;
context.renderRouteResults = () => { pending = render(); };
runInNewContext(extract("if (directToggle) {"), context);

assert.equal(pressed, "false");
await render();
assert.deepEqual(visible, transfers);
click();
await pending;
assert.equal(storage.get("direct"), "1");
assert.deepEqual(visible, directs.slice(0, 5));

candidates = transfers;
await render();
assert.deepEqual(visible, ["この時間は直通がありません"]);

context.routeIncludesTram = () => true;
context.routeTramDisplay = noop;
context.routeCardsWithTram = () => [...transfers, directs[0]];
await render();
assert.deepEqual(visible, [directs[0]]);
click();
await pending;
assert.deepEqual(visible, transfers);
console.log("direct-chip OK");
