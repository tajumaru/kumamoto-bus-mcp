import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../public/js/detail.js", import.meta.url), "utf8");
const functions = source.slice(source.indexOf("function recordDepartures("), source.indexOf("function renderRecordSheet("));
const requests = [];
const { recordDepartures, recordSegments, recordMaximum, recordMinutes, fetchRecordMaximum } =
  new Function("fetch", functions + "return { recordDepartures, recordSegments, recordMaximum, recordMinutes, fetchRecordMaximum };")(async url => {
    const params = new URL(url, "https://example.com").searchParams;
    const ids = params.get("trips").split(",");
    requests.push(ids.length);
    if (ids.includes("error")) return new Response(null, { status: 503 });
    return Response.json({ date: params.get("date"), rows: [{ tripId: ids[0], stopId: "bus:a", maxDelaySec: requests.length * 60 }] });
  });

const stops = ["x", "a", "b", "c", "d"].map(name => ({ name, id: "bus:" + name }));
const times = [449, 450, 480, 510, 511, 480];
const schedule = {
  stops, groups: ["weekday", "holiday"],
  times: { "bus:a": { 0: times.map((m, i) => [m, 0, 0, i]), 1: [[480, 0, 0, 6]] } },
  trips: times.map((m, i) => (i === 5 ? [3, 2, 1, 0] : [0, 1, 2, 3, 4]).map(s => [s, m + s - 1])),
};
const deps = recordDepartures(schedule, ["bus:a"], "weekday", (group, day) => group === day);
const keys = times.map((_, i) => [[`bus:t:${i}`, []]]);
const segments = recordSegments(deps, "c", 480, keys);
assert.deepEqual([...segments.keys()], ["bus:t:1", "bus:t:2", "bus:t:3"]);
assert.deepEqual([...segments.get("bus:t:2")], ["bus:a", "bus:b", "bus:c"]);
const row = (stopId, maxDelaySec, tripId = "bus:t:2") => ({ tripId, stopId, maxDelaySec });
const outside = [row("bus:x", 999), row("bus:d", 888), row("bus:a", 777, "bus:t:5")];
assert.equal(recordMaximum(segments, []), null);
assert.equal(recordMaximum(segments, outside), null);
assert.equal(recordMaximum(segments, [...outside, row("bus:b", 150), row("bus:c", 130, "bus:t:1")]), 150);
assert.equal(recordMinutes(149), 2);
assert.equal(recordMinutes(150), 3);
const many = new Map(Array.from({ length: 51 }, (_, i) => ["bus:" + i, new Set(["bus:a"])]));
assert.equal(await fetchRecordMaximum("20261217", many), 120);
assert.deepEqual(requests, [50, 1]);
many.set("error", new Set());
await assert.rejects(fetchRecordMaximum("20261217", many));
// Canvas に渡す値を確認する。フォントや画像の読み込みは不要。
const labels = [];
const context = new Proxy({
  fillText: text => labels.push(text),
  measureText: text => ({ width: text.length * 32 }),
  createRadialGradient: () => ({ addColorStop() {} }),
}, { get: (target, key) => target[key] || (() => {}) });
const canvas = { getContext: () => context };
const draw = new Function("document", functions + "return recordImageCanvas;")({
  createElement: () => canvas,
});
draw({ date: "20261218", from: "競輪場前", to: "東水前寺", time: "7:05", seconds: 150 }, null);
assert.deepEqual([canvas.width, canvas.height], [2480, 1680]);
for (const label of ["2026年12月18日（金）", "競輪場前 → 東水前寺", "7時05分 発", "約3分"]) {
  assert.ok(labels.includes(label), label);
}
console.log("delay record view tests passed");
