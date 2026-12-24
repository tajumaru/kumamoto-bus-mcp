import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker, { DelayRecordStore, scoreForecastDate } from "../src/worker.js";
import { aggregateForecast } from "../src/delay-map.mjs";

const stops = Array.from({ length: 10 }, (_, i) => ({
  id: String(i), lat: 32.802, lon: i < 5 ? 130.713 : 130.763,
}));
const rows = stops.slice(0, 5).map(({ id }) => ({ stopId: id, days: 1, avgMaxSec: 120, peakMaxSec: 120 }));
assert.equal(aggregateForecast(rows, stops).areas[0].grade, null);
const actual = { minDays: 1, minCount: 5 };
assert.equal(aggregateForecast(rows, stops, actual).areas[0].grade, "順調");
assert.equal(aggregateForecast(rows.slice(1), stops, actual).areas[0].grade, null);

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
const get = path => store.fetch(new Request("https://records.internal/" + path));
const summary = async () => (await get("forecast-score-summary")).json();
const post = body => store.fetch(new Request("https://records.internal/forecast-score-record", {
  method: "POST", body: JSON.stringify(body),
}));
function record(date, hour, delay, other = delay) {
  sql.exec("INSERT INTO coverage VALUES (?, ?, 1)", date, hour);
  for (const { id, lon } of stops) {
    sql.exec("INSERT INTO obs VALUES (?, ?, ?, ?, ?)", date, "trip" + hour, id, lon < 130.75 ? delay : other, hour);
  }
}

const realNow = Date.now;
try {
  Date.now = () => Date.parse("2027-01-02T00:05:00+09:00");
  const date = "20270101";
  for (const query of ["date=20270229&slot=morning", "date=2027011&slot=morning", "date=20270101&slot=night"]) {
    assert.equal((await get("forecast-check?" + query)).status, 400);
  }
  record("20261127", 6, 900);
  record("20261204", 6, 120);
  record("20261223", 6, 900);
  record("20261225", 8, 180);
  record("20261225", 9, 600);
  record(date, 6, 120, 480);
  record(date, 9, 600);
  const check = await (await get("forecast-check?date=" + date + "&slot=morning")).json();
  assert.equal(check.basedOnDays, 2);
  assert.deepEqual(check.forecastStops[0], { stopId: "0", days: 2, avgMaxSec: 150, peakMaxSec: 180 });
  assert.deepEqual(check.actualStops[0], rows[0]);
  assert.deepEqual(await summary(), { total: 0, hits: 0, latest: null });
  await scoreForecastDate(env, date);
  const response = await worker.fetch(new Request("https://example.org/api/delay-map/forecast-score"), env);
  assert.deepEqual(await response.json(), { total: 2, hits: 1, latest: { date, total: 2, hits: 1 } });
  assert.deepEqual(db.prepare("SELECT DISTINCT slot FROM forecast_scores").all().map(row => row.slot), ["morning"]);

  const score = { area: "健軍・長嶺", forecastGrade: "順調", actualGrade: "順調", hit: true };
  const payload = { date: "20261231", slot: "evening", scores: [score] };
  for (const bad of [null, { date: "20261301" }, { slot: "night" }, { scores: [score, null] },
    { scores: [{ ...score, hit: 1 }] }, { scores: [{ ...score, actualGrade: "" }] }]) {
    assert.equal((await post(bad && { ...payload, ...bad })).status, 400);
  }
  assert.equal((await summary()).total, 2);
  assert.equal((await post(payload)).status, 204);
  assert.equal((await post(payload)).status, 204);
  assert.deepEqual(await summary(), { total: 3, hits: 2, latest: { date, total: 2, hits: 1 } });
} finally {
  Date.now = realNow;
  db.close();
}

const page = readFileSync(new URL("../public/delay-map.html", import.meta.url), "utf8");
for (const text of ['id="forecast-score"', "/api/delay-map/forecast-score", "的中率の採点は、記録を貯めています", "予報の的中率"]) {
  assert.ok(page.includes(text), text);
}
console.log("forecast score tests passed");
