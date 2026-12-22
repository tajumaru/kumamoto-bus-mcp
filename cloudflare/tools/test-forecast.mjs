import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker, { DelayRecordStore } from "../src/worker.js";
import { aggregateForecast } from "../src/delay-map.mjs";

const stops = ["a", "b", "c"].map(id => ({ id, lat: 32.802, lon: 130.713 }));
const row = (stopId, days, minutes) => ({ stopId, days, avgMaxSec: minutes * 60, peakMaxSec: minutes * 60 });
assert.deepEqual(aggregateForecast([row("a", 4, 6), row("b", 1, 8)], stops).cells, []);
for (const [minutes, grade] of [[2, "順調"], [3, "やや遅れ"], [6, "遅れ大きめ"]]) {
  const { cells, areas } = aggregateForecast([row("a", 2, minutes), row("b", 3, minutes), row("c", 1, 99)], stops);
  assert.equal(cells[0].count, 5);
  assert.equal(cells[0].s, 32.8);
  assert.equal(areas.length, 5);
  assert.deepEqual(areas[0], { name: "水道町・通町筋", avgMin: minutes, grade });
  assert.equal(areas[1].grade, null);
}
const other = stops.map(stop => ({ ...stop, id: stop.id + "2", lon: 130.708 }));
const mixed = aggregateForecast([row("a", 2, 2), row("b", 3, 2), row("a2", 4, 10), row("b2", 4, 10)], [...stops, ...other]);
assert.equal(mixed.areas[0].avgMin, 6);

const db = new DatabaseSync(":memory:");
const sql = { exec(query, ...args) {
  const rows = db.prepare(query).all(...args);
  return { toArray: () => rows };
} };
const store = new DelayRecordStore({ storage: { sql } }, {});
const env = {
  DELAY_RECORD_STORE: { idFromName: name => name, get: () => store },
  ASSETS: { fetch: request => Response.json(request.url.endsWith("lite.json")
    ? { stops } : { geo: stops.map(({ lat, lon }) => [lat, lon]) }) },
};
const fetchSlot = (slot, method = "GET") =>
  worker.fetch(new Request("https://example.org/api/delay-map/forecast?slot=" + slot, { method }), env);
for (const slot of ["", "night", "constructor"]) assert.equal((await fetchSlot(slot)).status, 400);
assert.equal((await fetchSlot("morning", "POST")).status, 405);

function record(date, hour, delay) {
  sql.exec("INSERT INTO coverage VALUES (?, ?, 1)", date, hour);
  for (const { id } of stops) sql.exec("INSERT INTO obs VALUES (?, ?, ?, ?, ?)", date, "trip" + hour, id, delay, hour);
}
const realNow = Date.now;
try {
  Date.now = () => Date.parse("2026-12-31T16:00:00+09:00");
  record("20261204", 6, 120);
  record("20261204", 7, 120);
  record("20261211", 9, 900);
  record("20261223", 8, 900);
  record("20261127", 8, 900);
  const sparse = await (await fetchSlot("morning")).json();
  assert.deepEqual(sparse, { targetDate: "20270101", weekday: 5, slot: "morning", cells: [], areas: [], basedOnDays: 1 });
  record("20261225", 8, 480);
  const forecast = await (await fetchSlot("morning")).json();
  assert.equal(forecast.basedOnDays, 2);
  assert.equal(forecast.cells[0].avgMin, 4);
  assert.equal(forecast.cells[0].count, 6);
  assert.equal(forecast.areas[0].grade, "やや遅れ");
  Date.now = () => Date.parse("2026-12-31T09:00:00+09:00");
  assert.equal((await (await fetchSlot("evening")).json()).targetDate, "20261231");
  assert.equal((await (await fetchSlot("daytime")).json()).targetDate, "20270101");
} finally {
  Date.now = realNow;
  db.close();
}

const page = readFileSync(new URL("../public/delay-map.html", import.meta.url), "utf8");
assert.match(page, /value="radar".*レーダー[\s\S]*value="forecast".*予報/);
for (const text of ["/api/delay-map/forecast?slot=", "記録がまだ少ないため、予報はお休みです", "エリアごとの予報",
  "area.avgMin > worst.avgMin", "drawCells(cells)", "current === generation) showForecast"]) assert.ok(page.includes(text), text);
const nextSlot = new Function(page.slice(page.indexOf("  function nextSlot"), page.indexOf("  function showForecast")) +
  "return nextSlot;")();
for (const [hour, slot] of [[5, "morning"], [6, "daytime"], [9, "evening"], [16, "morning"], [23, "morning"]]) {
  assert.equal(nextSlot(Date.UTC(2026, 11, 23, hour - 9)), slot);
}
console.log("forecast tests passed");
