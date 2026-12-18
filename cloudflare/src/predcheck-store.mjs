import { jstDate, KEEP_DAYS, midnight, reportForDate, sample } from "./predcheck.mjs";

const DAY = 86400;
const TIMETABLE_TTL_MS = 10 * 60 * 1000;
// 集計用の履歴は KEEP_DAYS（14日）保持する。毎回の読み込みを減らすため、
// 再計算は日をまたぐ便を含む直近 ACTIVE_DAYS 日に絞り、保持期間内に収める。
const ACTIVE_DAYS = 3;
const NO_STORE = { "Cache-Control": "no-store" };

export class PredcheckStore {
  constructor(state, env) {
    this.env = env;
    this.storage = state.storage;
    this.sql = this.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS history (date TEXT PRIMARY KEY, records TEXT NOT NULL)");
    this.timetable = null;
    this.sampling = null;
  }

  async loadTimetable() {
    const load = async (name) => {
      const response = await this.env.ASSETS.fetch(new Request(`https://assets.internal/${name}.json`));
      if (!response.ok) throw new Error(`predcheck: ${name} HTTP ${response.status}`);
      return response.json();
    };
    const [data, tripMap] = await Promise.all([load("predcheck-timetable"), load("trip-map")]);
    if (!tripMap.version || data.version !== tripMap.version) {
      throw new Error("predcheck: 時刻表と便の対応表の版が一致しません");
    }
    return { data, tripMap };
  }

  async collect() {
    if (!this.timetable || Date.now() >= this.timetable.expiresAt) {
      const loaded = await this.loadTimetable();
      this.timetable = { ...loaded, expiresAt: Date.now() + TIMETABLE_TTL_MS };
    }
    const { data, tripMap } = this.timetable;
    const rt = this.env.RT_STORE.get(this.env.RT_STORE.idFromName("global"));
    const response = await rt.fetch(new Request("https://rt.internal/api/rt"));
    if (!response.ok) throw new Error(`predcheck: /api/rt HTTP ${response.status}`);
    const snapshot = await response.json();
    if (!snapshot.trips || typeof snapshot.trips !== "object" || Array.isArray(snapshot.trips)) {
      throw new Error("predcheck: /api/rt に便の一覧がありません");
    }
    const at = Math.floor(Date.now() / 1000);
    const oldest = jstDate(at - (ACTIVE_DAYS - 1) * DAY);
    const existing = this.sql.exec("SELECT date, records FROM history WHERE date >= ? ORDER BY date", oldest).toArray();
    const rows = existing.flatMap(({ records }) => JSON.parse(records));
    const next = sample(rows, data, tripMap, {
      ...snapshot, stale: response.headers.has("X-RT-Stale"),
    }, at, ACTIVE_DAYS);
    const byDate = Object.groupBy(next, row => row.date);
    this.storage.transactionSync(() => {
      for (const [date, records] of Object.entries(byDate)) {
        const text = JSON.stringify(records);
        if (text !== existing.find(row => row.date === date)?.records) {
          this.sql.exec("INSERT OR REPLACE INTO history VALUES (?, ?)", date, text);
        }
      }
      for (const { date } of existing) {
        if (!Object.hasOwn(byDate, date)) this.sql.exec("DELETE FROM history WHERE date = ?", date);
      }
      this.sql.exec("DELETE FROM history WHERE date < ?", jstDate(at - (KEEP_DAYS - 1) * DAY));
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/sample") {
      this.sampling ??= this.collect().finally(() => { this.sampling = null; });
      await this.sampling;
      return new Response(null, { status: 204 });
    }
    if (request.method !== "GET" || url.pathname !== "/api/predcheck") {
      return new Response(null, { status: 404 });
    }
    const date = url.searchParams.get("date") ?? "";
    if (!/^\d{8}$/.test(date) || jstDate(midnight(date)) !== date) {
      return new Response("集計日は YYYYMMDD で指定してください", { status: 400 });
    }
    // 発車日と集計日は、夜間の締めや翌日の確定でずれることがある。
    const at = midnight(date);
    const rows = this.sql.exec(
      "SELECT records FROM history WHERE date BETWEEN ? AND ? ORDER BY date",
      jstDate(at - 2 * DAY), jstDate(at + DAY),
    ).toArray().flatMap(({ records }) => JSON.parse(records));
    return new Response(reportForDate(rows, date), {
      headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8" },
    });
  }
}
