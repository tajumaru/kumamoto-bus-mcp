import { advanceFeed, observedTrips, expectedTrips } from "../src/feed-outage.mjs";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mergeObservations, observationsFromSnapshot } from "../src/delay-record.mjs";
import worker, { DelayRecordStore } from "../src/worker.js";

const date = "20261216";
const start = Date.parse("2026-12-16T00:00:00+09:00");
const sampledAt = start / 1000;
const passed = { vehicle: { seq: 5 }, vehicleAt: sampledAt };
const trips = {
  "bus:x:1": { ...passed, date: "20261215", delay: 90, stops: {
    a: { seq: 1, delay: 0 }, b: { seq: 2, delay: null },
    c: { seq: 3, delay: Infinity }, d: { seq: 4, delay: "120" },
  } },
  "other:y": { ...passed, date: "invalid", stops: {
    a: { seq: 1, delay: 60 }, b: { seq: 2 }, c: { seq: 3, delay: NaN },
  } },
  "bus:z": { ...passed, delay: 59, stops: { a: { seq: 1 } } },
};
const rows = observationsFromSnapshot({ trips }, sampledAt);
assert.deepEqual(rows, [
  { date: "20261215", tripId: "bus:x:1", band: null, stopId: "bus:a", delaySec: 0 },
  { date: "20261215", tripId: "bus:x:1", band: null, stopId: "bus:b", delaySec: 90 },
  { date, tripId: "other:y", band: null, stopId: "other:a", delaySec: 60 },
  { date, tripId: "bus:z", band: null, stopId: "bus:a", delaySec: 59 },
]);

const route = {
  vehicle: { seq: 2 }, vehicleAt: sampledAt - 1800,
  stops: {
    a: { seq: 1, delay: 60 }, b: { seq: 2, delay: 900 }, c: { seq: 3, delay: 1200 },
    d: { delay: 600 }, e: { seq: "1", delay: 600 },
  },
};
const observe = changes => observationsFromSnapshot({ trips: { "bus:r": { ...route, ...changes } } }, sampledAt);
assert.deepEqual(observe({}), [{ date, tripId: "bus:r", band: null, stopId: "bus:a", delaySec: 60 }]);
assert.deepEqual(observe({ vehicle: null }), []);
assert.deepEqual(observe({ vehicle: { seq: Infinity } }), []);
assert.deepEqual(observe({ feedAt: sampledAt, vehicleAt: sampledAt - 1801 }), []);
assert.deepEqual(observe({ feedAt: sampledAt - 1801 }), observe({}));
assert.deepEqual(observe({ feedAt: sampledAt, lastSeen: sampledAt, vehicleAt: undefined }), []);
assert.deepEqual(observe({ vehicleAt: 0 }), []);

const upcoming = { trips: { "bus:w": { ...passed, date, delay: 90, stops: { a: { seq: 1 } } } } };
assert.deepEqual(observationsFromSnapshot(upcoming, start / 1000 - 1), []);
assert.equal(observationsFromSnapshot(upcoming, start / 1000).length, 1);
const higher = { ...rows[0], delaySec: 120 };
const nextDay = { ...higher, date };
const anotherTrip = { ...higher, tripId: "bus:w" };
assert.deepEqual(mergeObservations(rows, [higher, rows[0], nextDay, anotherTrip]),
  [higher, ...rows.slice(1), nextDay, anotherTrip]);
assert.equal(rows[0].delaySec, 0);

const morning = Date.parse("2026-12-23T06:00:00+09:00") / 1000;
const series = (counts, expected = 120) => counts.map((observed, i) =>
  ({ at: morning + i * 300, observed, expected })).reduce(advanceFeed, null);
assert.equal(series(Array(36).fill(110)).since, null);
assert.equal(series(Array(36).fill(0), 9).since, null);
assert.equal(series([120, 20, 120, 120]).since, null);
assert.equal(series([40, 40]).since, null);
const failure = Array(36).fill(40);
assert.equal(series(failure).since, morning + 600);
assert.equal(series([...failure, 60]).since, morning + 600);
assert.equal(series([...failure, 60, 60]).since, null);
const two = series([0, 0]);
assert.equal(advanceFeed(two, { at: morning + 900, observed: 0, expected: 10 }).since, null);
assert.equal(advanceFeed(two, { at: morning + 600, observed: 0, expected: 9 }).streak, 0);
assert.equal(observedTrips({
  a: { ...passed, vehicleAt: morning },
  b: { ...passed, vehicleAt: morning - 301, feedAt: morning },
  c: { feedAt: morning },
}, morning), 1);
assert.equal(expectedTrips([
  { add: ["20261222"], ranges: [[1790, 1810]] },
  { add: ["20261223"], ranges: [[360, 400], [361, 400]] },
  { add: ["20261223"], rem: ["20261223"], ranges: [[350, 400]] },
], morning), 2);

const db = new DatabaseSync(":memory:");
const storage = {
  sql: { exec(query, ...args) {
    const result = db.prepare(query).all(...args);
    return { toArray: () => result };
  } },
  transactionSync: fn => fn(),
};
const binding = fetch => ({ idFromName: name => name, get: () => ({ fetch }) });
let stale = false;
let headers = {};
const env = {
  RT_STORE: binding(async () => Response.json({ trips, stale }, { headers })),
  PREDCHECK_STORE: binding(async () => new Response()),
  PUSH_STORE: binding(async () => new Response()),
};
db.exec(`CREATE TABLE obs (date TEXT, trip_id TEXT, stop_id TEXT, max_delay INTEGER,
  PRIMARY KEY(date, trip_id, stop_id));
  INSERT INTO obs VALUES ('20261215','legacy','a',600)`);
new DelayRecordStore({ storage }, env);
assert.equal(db.prepare("SELECT band FROM obs").get().band, null);
db.exec("DELETE FROM obs");
const store = new DelayRecordStore({ storage }, env);
env.DELAY_RECORD_STORE = binding(request => store.fetch(request));
const get = query => worker.fetch(new Request("https://norukuma.com/api/delay-record" + query), env, {});
const summary = async day => (await get("?date=" + day)).json();
async function tick(scheduledTime) {
  const tasks = [];
  await worker.scheduled({ scheduledTime }, env, { waitUntil: task => tasks.push(task) });
  await Promise.all(tasks);
}

const realNow = Date.now;
let now = start;
Date.now = () => now;
try {
  for (const query of ["", "?date=123", "?date=20260230"]) assert.equal((await get(query)).status, 400);
  // JST 12/16 00:00 (UTC 12/15)
  for (const query of ["", "?date=2026-12-16", "?date=20261131", "?date=20261217", "?date=20261116", "?date=20261115", "?date=20261114"]) {
    const response = await get("/daily" + query);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
  for (const method of ["POST", "HEAD", "DELETE"]) {
    const response = await worker.fetch(new Request("https://norukuma.com/api/delay-record/daily?date=" + date,
      { method }), env, {});
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("Allow"), "GET");
  }
  assert.deepEqual(await (await get("/daily?date=20261117")).json(),
    { date: "20261117", obsRows: 0, trips: 0, coverage: [], feedOutages: [], delayedRows: [] });
  db.exec(`INSERT INTO coverage VALUES ('20261216',6,2);
    INSERT INTO obs VALUES
    ('20261215','x','a',999,6),
    ('20261216','x','a',60,6), ('20261216','y','a',120,8),
    ('20261216','x','b',90,6), ('20261216','d','a',150,9),
    ('20261216','e','a',180,16), ('20261216','n','a',210,19),
    ('20261216','l','a',240,22), ('20261216','p','a',300,5),
    ('20261216','old','a',270,NULL)`);
  const daily = await get("/daily?date=" + date);
  assert.equal(daily.status, 200);
  assert.equal(daily.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await daily.json(), {
    date, obsRows: 9, trips: 8, coverage: [{ hour: 6, samples: 2 }],
    feedOutages: [], delayedRows: [
      { stopId: "a", band: "daytime", n: 1, sumMaxDelaySec: 150, maxDelaySec: 150 },
      { stopId: "a", band: "evening", n: 1, sumMaxDelaySec: 180, maxDelaySec: 180 },
      { stopId: "a", band: "morning", n: 2, sumMaxDelaySec: 180, maxDelaySec: 120 },
      { stopId: "a", band: "night", n: 1, sumMaxDelaySec: 210, maxDelaySec: 210 },
      { stopId: "a", band: "other", n: 3, sumMaxDelaySec: 810, maxDelaySec: 300 },
      { stopId: "b", band: "morning", n: 1, sumMaxDelaySec: 90, maxDelaySec: 90 },
    ],
  });
  for (let i = 0; i < 51; i++) storage.sql.exec("INSERT INTO obs VALUES (?, 'x', ?, 60, 6)", date, "s" + i);
  assert.equal((await (await get("/daily?date=" + date)).json()).delayedRows.length, 57);
  db.exec("DELETE FROM obs; DELETE FROM coverage");
  await tick(start + 60000);
  await Promise.all([tick(start), tick(start)]);
  trips["other:y"].stops.a.arr = sampledAt - 60;
  trips["other:y"].stops.a.delay = 120;
  await tick(start);
  trips["other:y"].stops.a.arr = sampledAt - 7200;
  trips["other:y"].stops.a.delay = 80;
  await tick(start);
  trips["other:y"].stops.a.delay = 300;
  stale = true;
  await tick(start);
  stale = false;
  headers = { "X-RT-Stale": "1" };
  await tick(start);
  headers = {};
  assert.equal(db.prepare("SELECT band FROM obs WHERE trip_id = 'other:y'").get().band, 23);
  const expected = { date, obsRows: 1, trips: 1, maxDelaySec: 120, coverage: [{ hour: 0, samples: 3 }] };
  assert.deepEqual(await summary(date), expected);
  assert.deepEqual((await summary("20261215")).coverage, []);
  const detail = await get(`?date=${date}&trips=other:y,bus:z`);
  assert.equal(detail.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await detail.json(), { date, rows: [{ tripId: "other:y", stopId: "other:a", maxDelaySec: 120 }] });
  assert.deepEqual((await (await get(`?date=${date}&trips=bus:z`)).json()).rows, []);
  assert.equal((await store.fetch(new Request(`https://internal/detail?date=${date}`))).status, 400);
  for (const query of ["date=123&trips=x", "date=20260230&trips=x", `date=${date}&trips=`,
    `date=${date}&trips=${Array(51).fill("x").join(",")}`]) {
    assert.equal((await get("?" + query)).status, 400);
  }
  const usual = async band => (await store.fetch(new Request(
    `https://internal/usual?band=${band}&days=28`))).json();
  for (const [key, first, end] of [["morning", 6, 9], ["daytime", 9, 16], ["evening", 16, 19], ["night", 19, 22]]) {
    db.exec(`INSERT INTO obs VALUES
      ('20261118','old','test',900,${first}), ('20261217','future','test',900,${first}),
      ('20261119','a','test',60,${first}), ('20261215','b','test',120,${end - 1}),
      ('20261215','c','test',180,${first}), ('20261216','d','test',900,${end}),
      ('20261216','e','test',900,${first - 1}), ('20261216','legacy','test',900,NULL)`);
    db.exec(`INSERT INTO coverage VALUES ('20261215',${first},1), ('20261215',${end - 1},2),
      ('20261214',${end},1), ('20261213',${first},1)`);
    assert.deepEqual(await usual(key), { daysRecorded: 2, stops: [] });
    db.exec(`INSERT INTO obs VALUES ('20261216','f','test',240,${first})`);
    assert.deepEqual(await usual(key), { daysRecorded: 2, stops: [{ stopId: "test", days: 3, avgMaxSec: 150, peakMaxSec: 240 }] });
    db.exec("DELETE FROM coverage WHERE date BETWEEN '20261213' AND '20261215'");
    db.exec("DELETE FROM obs WHERE stop_id = 'test'");
  }
  delete trips["other:y"];
  now = start + 29 * 86400000;
  await tick(now);
  assert.deepEqual(await summary(date), expected);
  now += 86400000;
  await tick(now);
  assert.deepEqual(await summary(date), { date, obsRows: 0, trips: 0, maxDelaySec: null, coverage: [] });
  assert.deepEqual((await summary("20270115")).coverage, [{ hour: 0, samples: 1 }]);

  for (const query of ["", "from=20261201", "from=20260229&to=20260301",
    "from=20261202&to=20261201", "from=20261201&to=20270101"]) {
    assert.equal((await get("/weekly?" + query)).status, 400);
  }
  assert.equal((await worker.fetch(new Request("https://norukuma.com/api/delay-record/weekly",
    { method: "POST" }), env, {})).status, 405);
  db.exec(`INSERT INTO obs (date,trip_id,stop_id,max_delay) VALUES ('20261201','x','a',60), ('20261201','x','c',180),
    ('20261201','x','b',180), ('20261231','x','a',120), ('20270101','y','a',240)`);
  assert.deepEqual(await (await get("/weekly?from=20261201&to=20261231")).json(), {
    from: "20261201", to: "20261231", candidates: [
      { date: "20261201", tripId: "x", stopId: "b", maxDelaySec: 180 },
      { date: "20261231", tripId: "x", stopId: "a", maxDelaySec: 120 },
    ],
  });
  for (let i = 0; i < 51; i++) storage.sql.exec("INSERT INTO obs (date,trip_id,stop_id,max_delay) VALUES (?, ?, ?, ?)", date, String(i), "a", 60 + i);
  const { candidates } = await (await get(`/weekly?from=${date}&to=${date}`)).json();
  assert.equal(candidates.length, 50);
  assert.equal(candidates.at(-1).maxDelaySec, 61);

  const timetable = [{ add: ["20261223"], ranges: Array(10).fill([360, 420]) }];
  env.ASSETS = { fetch: async () => Response.json(timetable) };
  const vehicles = {};
  env.RT_STORE = binding(async () => Response.json({ trips: vehicles }));
  const outages = async () => (await (await get("/daily?date=20261223")).json()).feedOutages;
  const feed = async () => (await store.fetch(new Request("https://records.internal/feed"))).json();
  now = morning * 1000;
  for (const minute of [0, 5, 5, 10]) {
    now = (morning + minute * 60) * 1000;
    await tick(now);
    if (minute < 10) assert.deepEqual(await outages(), []);
  }
  const onset = now;
  assert.deepEqual(await feed(), { feedStatus: "outage", feedOutageSince: onset });
  assert.deepEqual(await outages(), [{ start: onset, end: null }]);
  for (const minute of [15, 20]) {
    now = (morning + minute * 60) * 1000;
    for (let i = 0; i < 5; i++) vehicles[i] = { vehicle: { seq: 1 }, vehicleAt: now / 1000 };
    await tick(now);
  }
  assert.deepEqual(await feed(), { feedStatus: "ok" });
  assert.deepEqual(await outages(), [{ start: onset, end: now }]);
} finally {
  Date.now = realNow;
  db.close();
}

console.log("delay record tests passed");
