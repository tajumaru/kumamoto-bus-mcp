import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("../public/js/places.js", import.meta.url), "utf8");
const nearestMapPickStop = runInNewContext(source + "\nnearestMapPickStop", {
  $: () => ({ addEventListener() {} }),
  document: { addEventListener() {} },
});

const east = { name: "東", lat: 32.8, lon: 130.71 };
const west = { name: "西", lat: 32.8, lon: 130.70 };
const stops = [{ lat: 32.8 }, { lat: NaN, lon: 130.70 }, east, west];
assert.equal(nearestMapPickStop([], 32.8, 130.70), null);
assert.equal(nearestMapPickStop(stops.slice(0, 2), 32.8, 130.70), null);

const exact = nearestMapPickStop(stops, 32.8, 130.70);
assert.equal(exact.stop, west);
assert.equal(exact.distance, 0);

const nearby = nearestMapPickStop(stops, 32.8, 130.709);
assert.equal(nearby.stop, east);
assert.equal(Math.round(nearby.distance), 93);
assert.equal(nearestMapPickStop([east, { ...east }], 32.8, 130.71).stop, east);
console.log("test-mappick: OK（最寄り順・直線距離・座標欠損・同距離）");
