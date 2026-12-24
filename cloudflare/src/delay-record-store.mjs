import { advanceFeed, expectedTrips, observedTrips } from "./feed-outage.mjs";
import { FORECAST_SLOTS, USUAL_BANDS, USUAL_DAYS } from "./delay-map.mjs";
import { KEEP_DAYS, observationsFromSnapshot } from "./delay-record.mjs";
import { jstDate, midnight } from "./predcheck.mjs";

const dailyBandSql = Object.entries(USUAL_BANDS)
  .map(([name, [start, end]]) => `WHEN band >= ${start} AND band < ${end} THEN '${name}'`)
  .join(" ");

function validForecastTarget(date, slot) {
  return FORECAST_SLOTS.includes(slot) && typeof date === "string" &&
    /^\d{8}$/.test(date) && jstDate(midnight(date)) === date;
}

export class DelayRecordStore {
  constructor(state, env) {
    this.env = env;
    this.storage = state.storage;
    this.sql = this.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS obs (
      date TEXT, trip_id TEXT, stop_id TEXT, max_delay INTEGER, band INTEGER,
      PRIMARY KEY(date, trip_id, stop_id))`);
    if (!this.sql.exec("PRAGMA table_info(obs)").toArray().some(column => column.name === "band")) {
      this.sql.exec("ALTER TABLE obs ADD COLUMN band INTEGER");
    }
    this.sql.exec(`CREATE TABLE IF NOT EXISTS coverage (
      date TEXT, hour INTEGER, samples INTEGER, PRIMARY KEY(date, hour))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS feed_state (
      id INTEGER PRIMARY KEY, slot INTEGER, streak INTEGER, since INTEGER)`);
    this.sql.exec("CREATE TABLE IF NOT EXISTS feed_outages (start INTEGER PRIMARY KEY, end INTEGER)");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS forecast_scores (
      target_date TEXT, slot TEXT, area TEXT, forecast_grade TEXT, actual_grade TEXT,
      hit INTEGER, PRIMARY KEY (target_date, slot, area))`);
    this.sampling = null;
  }

  feedState() {
    return this.sql.exec("SELECT slot, streak, since FROM feed_state WHERE id = 1").toArray()[0];
  }

  async sampleFeed(trips, at) {
    if (!this.env.ASSETS) return;
    if (!this.timetable || at >= this.timetable.expires) {
      const response = await this.env.ASSETS.fetch(new Request("https://assets.internal/feed-timetable.json"));
      if (!response.ok) throw new Error(`feed-timetable HTTP ${response.status}`);
      this.timetable = { groups: await response.json(), expires: at + 600 };
    }
    const expected = expectedTrips(this.timetable.groups, at);
    const observed = observedTrips(trips, at);
    this.storage.transactionSync(() => {
      const previous = this.feedState();
      const next = advanceFeed(previous, { at, observed, expected });
      if (next === previous) return;
      const { slot, streak, since } = next;
      this.sql.exec("INSERT OR REPLACE INTO feed_state VALUES (1, ?, ?, ?)", slot, streak, since);
      if (since != null && previous?.since == null) {
        this.sql.exec("INSERT INTO feed_outages (start) VALUES (?)", since);
      } else if (since == null && previous?.since != null) {
        this.sql.exec("UPDATE feed_outages SET end = ? WHERE start = ?", slot, previous.since);
      }
      this.sql.exec("DELETE FROM feed_outages WHERE end < ?", midnight(jstDate(at)) - 31 * 86400);
    });
  }

  async collect() {
    const rt = this.env.RT_STORE.get(this.env.RT_STORE.idFromName("global"));
    const response = await rt.fetch(new Request("https://rt.internal/api/rt"));
    if (!response.ok) throw new Error(`delay-record: /api/rt HTTP ${response.status}`);
    const snapshot = await response.json();
    const at = Math.floor(Date.now() / 1000);
    const stale = response.headers.has("X-RT-Stale") || snapshot.stale;
    if (stale) {
      await this.sampleFeed({}, at);
      return;
    }
    if (!snapshot.trips || typeof snapshot.trips !== "object" || Array.isArray(snapshot.trips)) {
      throw new Error("delay-record: /api/rt に便の一覧がありません");
    }
    const today = jstDate(at);
    const hour = Math.floor((at - midnight(today)) / 3600);
    const oldest = jstDate(at - (KEEP_DAYS - 1) * 86400);
    const rows = observationsFromSnapshot(snapshot, at);
    this.storage.transactionSync(() => {
      for (const { date, tripId, stopId, delaySec, band } of rows) {
        if (delaySec < 60 || date < oldest) continue;
        this.sql.exec(`INSERT INTO obs (date, trip_id, stop_id, max_delay, band) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(date, trip_id, stop_id) DO UPDATE SET max_delay = excluded.max_delay, band = excluded.band
          WHERE excluded.max_delay > obs.max_delay`, date, tripId, stopId, delaySec, band);
      }
      this.sql.exec(`INSERT INTO coverage VALUES (?, ?, 1)
        ON CONFLICT(date, hour) DO UPDATE SET samples = samples + 1`, today, hour);
      this.sql.exec("DELETE FROM obs WHERE date < ?", oldest);
      this.sql.exec("DELETE FROM coverage WHERE date < ?", oldest);
    });
    // 時刻表の取得失敗でも従来の観測記録は残す。
    await this.sampleFeed(snapshot.trips, at);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/feed") {
      const since = this.feedState()?.since;
      return Response.json(since == null ? { feedStatus: "ok" }
        : { feedStatus: "outage", feedOutageSince: since * 1000 });
    }
    if (request.method === "POST" && url.pathname === "/sample") {
      this.sampling ??= this.collect().finally(() => { this.sampling = null; });
      await this.sampling;
      return new Response(null, { status: 204 });
    }
    if (request.method === "POST" && url.pathname === "/forecast-score-record") {
      const { date, slot, scores } = await request.json().catch(() => null) ?? {};
      const nonempty = value => typeof value === "string" && value.trim().length > 0;
      if (!validForecastTarget(date, slot) || !Array.isArray(scores) ||
          !scores.every(row => nonempty(row?.area) && nonempty(row.forecastGrade) &&
            nonempty(row.actualGrade) && typeof row.hit === "boolean")) {
        return new Response(null, { status: 400 });
      }
      for (const { area, forecastGrade, actualGrade, hit } of scores) {
        this.sql.exec(`INSERT OR IGNORE INTO forecast_scores
          (target_date, slot, area, forecast_grade, actual_grade, hit) VALUES (?, ?, ?, ?, ?, ?)`,
          date, slot, area, forecastGrade, actualGrade, hit ? 1 : 0);
      }
      return new Response(null, { status: 204 });
    }
    if (request.method === "GET" && url.pathname === "/forecast-score-summary") {
      const [summary] = this.sql.exec(`SELECT COUNT(*) AS total, COALESCE(SUM(hit), 0) AS hits
        FROM forecast_scores`).toArray();
      const [latest] = this.sql.exec(`SELECT target_date AS date, COUNT(*) AS total, SUM(hit) AS hits
        FROM forecast_scores GROUP BY target_date ORDER BY target_date DESC LIMIT 1`).toArray();
      return Response.json({ ...summary, latest: latest ?? null });
    }
    const checking = url.pathname === "/forecast-check";
    if (request.method === "GET" && (url.pathname === "/forecast" || checking)) {
      const slot = url.searchParams.get("slot");
      const date = url.searchParams.get("date");
      if (checking ? !validForecastTarget(date, slot) : !FORECAST_SLOTS.includes(slot)) {
        return new Response(null, { status: 400 });
      }
      const [start, end] = USUAL_BANDS[slot];
      const now = Date.now() / 1000;
      const today = midnight(jstDate(now));
      const target = checking ? midnight(date) : now < today + start * 3600 ? today : today + 86400;
      const targetDate = jstDate(target);
      const dates = [];
      for (let days = 7; days <= USUAL_DAYS; days += 7) dates.push(jstDate(target - days * 86400));
      const filter = "date IN (" + dates.map(() => "?").join(",") + ")";
      const [{ basedOnDays }] = this.sql.exec(`SELECT COUNT(DISTINCT date) AS basedOnDays FROM coverage
        WHERE ${filter} AND hour >= ? AND hour < ? AND samples > 0`, ...dates, start, end).toArray();
      const stops = basedOnDays < 2 ? [] : this.sql.exec(`SELECT stop_id AS stopId, COUNT(DISTINCT date) AS days,
        AVG(max_delay) AS avgMaxSec, MAX(max_delay) AS peakMaxSec FROM obs
        WHERE ${filter} AND band >= ? AND band < ?
        GROUP BY stop_id HAVING COUNT(DISTINCT date) >= 2`, ...dates, start, end).toArray();
      if (checking) {
        const actualStops = this.sql.exec(`SELECT stop_id AS stopId, 1 AS days,
          AVG(max_delay) AS avgMaxSec, MAX(max_delay) AS peakMaxSec FROM obs
          WHERE date = ? AND band >= ? AND band < ? GROUP BY stop_id`, targetDate, start, end).toArray();
        return Response.json({ targetDate, slot, basedOnDays, forecastStops: stops, actualStops });
      }
      const weekday = new Date((target + 9 * 3600) * 1000).getUTCDay();
      return Response.json({ targetDate, weekday, slot, stops, basedOnDays });
    }
    if (request.method === "GET" && url.pathname === "/usual") {
      const band = url.searchParams.get("band");
      const days = Number(url.searchParams.get("days"));
      if (!Object.hasOwn(USUAL_BANDS, band) || !Number.isInteger(days) || days < 1 || days > KEEP_DAYS) {
        return new Response(null, { status: 400 });
      }
      const [start, end] = USUAL_BANDS[band];
      const now = Math.floor(Date.now() / 1000);
      const range = [jstDate(now - (days - 1) * 86400), jstDate(now), start, end];
      const [{ daysRecorded }] = this.sql.exec(`SELECT COUNT(DISTINCT date) AS daysRecorded FROM coverage
        WHERE date BETWEEN ? AND ? AND hour >= ? AND hour < ? AND samples > 0`, ...range).toArray();
      const stops = this.sql.exec(`SELECT stop_id AS stopId, COUNT(DISTINCT date) AS days,
        AVG(max_delay) AS avgMaxSec, MAX(max_delay) AS peakMaxSec FROM obs
        WHERE date BETWEEN ? AND ? AND band >= ? AND band < ?
        GROUP BY stop_id HAVING COUNT(DISTINCT date) >= 3`,
        ...range).toArray();
      return Response.json({ stops, daysRecorded });
    }
    if (request.method === "GET" && url.pathname === "/weekly") {
      const from = url.searchParams.get("from");
      const to = url.searchParams.get("to");
      if (![from, to].every(day => /^\d{8}$/.test(day) && jstDate(midnight(day)) === day)
          || from > to || midnight(to) - midnight(from) > 30 * 86400) {
        return new Response("YYYYMMDD で31日以内の期間を指定してください", { status: 400 });
      }
      const candidates = this.sql.exec(`WITH peaks AS (
        SELECT date, trip_id, MAX(max_delay) AS peak FROM obs
        WHERE date BETWEEN ? AND ? GROUP BY date, trip_id
        ORDER BY peak DESC, date, trip_id LIMIT 50
      )
      SELECT date, trip_id AS tripId, MIN(stop_id) AS stopId, peak AS maxDelaySec
      FROM peaks JOIN obs USING (date, trip_id) WHERE max_delay = peak
      GROUP BY date, trip_id, peak ORDER BY peak DESC, date, trip_id`, from, to).toArray();
      return Response.json({ from, to, candidates }, { headers: { "Cache-Control": "no-store" } });
    }
    if (request.method !== "GET" || !["/summary", "/detail", "/daily"].includes(url.pathname)) {
      return new Response(null, { status: 404 });
    }
    const daily = url.pathname === "/daily";
    const headers = { "Cache-Control": "no-store" };
    const date = url.searchParams.get("date") ?? "";
    if (!/^\d{8}$/.test(date) || jstDate(midnight(date)) !== date) {
      return new Response("集計日は YYYYMMDD で指定してください", { status: 400, headers: daily ? headers : undefined });
    }
    if (daily) {
      const today = midnight(jstDate(Date.now() / 1000));
      const ageDays = (today - midnight(date)) / 86400;
      if (ageDays < 0 || ageDays > KEEP_DAYS - 1) {
        return new Response(`今日から${KEEP_DAYS - 1}日前までの日付を指定してください`, { status: 400, headers });
      }
    }
    if (url.pathname === "/detail") {
      const trips = (url.searchParams.get("trips") ?? "").split(",");
      if (trips.length > 50 || trips.some(id => !id.trim())) {
        return new Response("便を1〜50件指定してください", { status: 400 });
      }
      const placeholders = trips.map(() => "?").join(",");
      const rows = this.sql.exec(`SELECT trip_id AS tripId, stop_id AS stopId, max_delay AS maxDelaySec
        FROM obs WHERE date = ? AND trip_id IN (${placeholders})`, date, ...trips).toArray();
      return Response.json({ date, rows }, { headers: { "Cache-Control": "no-store" } });
    }
    const [summary] = this.sql.exec(`SELECT COUNT(*) AS obsRows, COUNT(DISTINCT trip_id) AS trips,
      MAX(max_delay) AS maxDelaySec FROM obs WHERE date = ?`, date).toArray();
    const coverage = this.sql.exec(
      "SELECT hour, samples FROM coverage WHERE date = ? ORDER BY hour", date,
    ).toArray();
    if (daily) {
      // obs は60秒以上遅れた便×停留所のみ。n は全便数ではない。
      const delayedRows = this.sql.exec(`SELECT stop_id AS stopId,
        CASE ${dailyBandSql} ELSE 'other' END AS band,
        COUNT(*) AS n, SUM(max_delay) AS sumMaxDelaySec, MAX(max_delay) AS maxDelaySec
        FROM obs WHERE date = ? GROUP BY stop_id, 2 ORDER BY stop_id, 2`, date).toArray();
      const start = midnight(date);
      const feedOutages = this.sql.exec(`SELECT start * 1000 AS start, end * 1000 AS end FROM feed_outages
        WHERE start < ? AND (end IS NULL OR end > ?) ORDER BY start`, start + 86400, start).toArray();
      return Response.json({ date, feedOutages, obsRows: summary.obsRows, trips: summary.trips, coverage, delayedRows }, { headers });
    }
    return Response.json({ date, ...summary, coverage }, { headers });
  }
}
