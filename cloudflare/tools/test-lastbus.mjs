// 終バスの次善策パネルの単体テスト。タクシー運賃の目安計算と、
// 「明日の始発」を探す直通便スキャンを合成データで検証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 本体スクリプトは public/js/ へ分割済み。検査対象は index.html と、
// <script src> の読み込み順に連結した JS 全文とする（test-route と同じ）。
const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

const taxiStart = html.indexOf("const TAXI_COMPANIES");
assert.ok(taxiStart >= 0, "TAXI_COMPANIES が無い");
const taxiSource = html.slice(taxiStart, html.indexOf("];", taxiStart) + 2);

const factory = new Function(
  "data", "stopsByName", "runsOn", "serviceDay", "daySeconds",
  `${taxiSource}\n${sliceFunction("taxiFareEstimate")}\n${sliceFunction("directAlightPosition")}\n${sliceFunction("firstDirectDeparture")}\n` +
  "return { TAXI_COMPANIES, taxiFareEstimate, firstDirectDeparture };",
);

const daySeconds = 86400;
const serviceDay = start => ({ start, key: "20260101", weekday: 3 });
const runsOn = () => true;

// --- タクシー会社の一覧（実在の配車番号・タップで電話できる形） ---
{
  const env = factory({}, new Map(), runsOn, serviceDay, daySeconds);
  assert.ok(env.TAXI_COMPANIES.length >= 3, "タクシー会社が3社以上ある");
  for (const [name, number] of env.TAXI_COMPANIES) {
    assert.ok(name.length > 0, "会社名がある");
    assert.match(number, /^096-\d{3}-\d{4}$/, `熊本市内の配車番号の形：${number}`);
  }
  const numbers = env.TAXI_COMPANIES.map(([, number]) => number);
  assert.ok(numbers.includes("096-379-2255"), "熊本タクシーのコールセンター番号がある");
}

// --- taxiFareEstimate（熊本交通圏・普通車の認可運賃から目安） ---
// 初乗り：直線距離×1.3（道なり換算）が1.3kmまでなら700円。
// 以降は347mごとに100円。
{
  const env = factory({}, new Map(), runsOn, serviceDay, daySeconds);
  assert.equal(env.taxiFareEstimate(0), 700, "距離0は初乗り700円");
  assert.equal(env.taxiFareEstimate(1000), 700, "直線1.0km（道なり1.3km）は初乗り内");
  assert.equal(env.taxiFareEstimate(1001), 800, "初乗りを超えたら100円加算");
  assert.equal(env.taxiFareEstimate(5000), 2200, "直線5km（道なり6.5km）は700＋100×15");
  assert.equal(env.taxiFareEstimate(10000), 4100, "直線10km（道なり13km）は700＋100×34");
}

// --- firstDirectDeparture（[from, until) で最も早い直通便） ---
const start = 1767193200; // 2026-01-01 00:00 JST の epoch 秒
const stops = [
  { id: "o", name: "出発地", lat: 32.8, lon: 130.7 },
  { id: "d", name: "目的地", lat: 32.81, lon: 130.7 },
  { id: "x", name: "経由地", lat: 32.805, lon: 130.7 },
];
const trips = [
  [[0, 1500], [1, 1520]], // 0: 前日サービス分の25:00発（実時刻は当日01:00）
  [[0, 330], [1, 350]],   // 1: 5:30発・目的地行き
  [[0, 300], [2, 320]],   // 2: 5:00発・目的地を通らない
];
const times = { "o": { 0: [[1500, 0, 0, 0], [330, 0, 0, 1], [300, 0, 0, 2]] }, "d": {}, "x": {} };

function makeEnv(tripList, timeMap) {
  const data = { stops, trips: tripList, times: timeMap, groups: [{}], routes: [], heads: [] };
  const stopsByName = new Map([["出発地", ["o"]], ["目的地", ["d"]], ["経由地", ["x"]]]);
  return factory(data, stopsByName, runsOn, serviceDay, daySeconds);
}

{
  const env = makeEnv(trips, times);
  const best = env.firstDirectDeparture("出発地", new Set(["d"]), start, start + daySeconds);
  assert.ok(best, "明日の直通便が見つかる");
  assert.equal(best.dep, start + 3600, "前日サービス分の深夜便（01:00発）が最も早い");
}
{
  // 深夜便を除くと、5:30発が最も早い（目的地を通らない5:00発は選ばない）。
  const env = makeEnv(trips.slice(1), { "o": { 0: [[330, 0, 0, 0], [300, 0, 0, 1]] }, "d": {}, "x": {} });
  const best = env.firstDirectDeparture("出発地", new Set(["d"]), start, start + daySeconds);
  assert.ok(best, "明日の直通便が見つかる");
  assert.equal(best.dep, start + 330 * 60, "目的地行きの5:30発を選ぶ");
}
{
  // 目的地行きが無ければ null。
  const env = makeEnv([trips[2]], { "o": { 0: [[300, 0, 0, 0]] }, "d": {}, "x": {} });
  assert.equal(env.firstDirectDeparture("出発地", new Set(["d"]), start, start + daySeconds), null,
    "目的地行きが無ければ null");
  // 窓の外の便は拾わない（01:00発は [00:00, 01:00) の窓の外）。
  const env2 = makeEnv(trips, times);
  assert.equal(env2.firstDirectDeparture("出発地", new Set(["d"]), start, start + 3600), null,
    "窓の終わりちょうどの便は拾わない");
}

// --- cardsStartTomorrow（カードが翌日分だけなら今日の便は終わり） ---
{
  const judgeFactory = new Function(
    "jst", "daySeconds",
    `${sliceFunction("cardsStartTomorrow")}\nreturn { cardsStartTomorrow };`,
  );
  const { cardsStartTomorrow } = judgeFactory(9 * 3600, daySeconds);
  const start = 1767193200; // 2026-01-01 00:00 JST
  const now = start + 22 * 3600; // 当日 22:00
  assert.equal(cardsStartTomorrow([], now), false, "カードが無ければ対象外");
  assert.equal(cardsStartTomorrow(
    [{ dep: start + 23 * 3600, dayStart: start }], now), false,
    "今日のサービス日の便が残っていれば出さない");
  assert.equal(cardsStartTomorrow(
    [{ dep: start + 3600, dayStart: start - daySeconds }], start + 1800), false,
    "前日サービス分の深夜便（今日01:00発）は、未明でも今日まだ乗れる便として扱う");
  assert.equal(cardsStartTomorrow(
    [{ dep: start + daySeconds + 8 * 3600, dayStart: start + daySeconds }], now), true,
    "最も早い便でも明日のサービス日なら、今日の便は終わっている");
  assert.equal(cardsStartTomorrow(
    [{ dep: start + daySeconds + 9 * 3600, dayStart: start + daySeconds },
     { dep: start + 23 * 3600 + 1800, dayStart: start }], now), false,
    "今日の便が1件でもあれば、明日の便が混ざっていても出さない");
}

// --- パネルの見せ方（洗練：明日の始発を主役に、電話は1行にそろえる） ---
{
  assert.ok(html.includes('"lastbus-hero"'), "明日の始発の囲みがある");
  assert.ok(html.includes('"lastbus-hero-time"'), "始発の時刻を大きく出す部品がある");
  assert.ok(html.includes("timeText(first.dep)"), "始発の時刻は実データから出す");
  assert.ok(!html.includes('"lastbus-line"'), "旧い1行並びの部品は残っていない");
  assert.ok(html.includes('"taxi-name"') && html.includes('"taxi-number"'),
    "電話は会社名と番号を分けて1行にそろえる");
  const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
  const numberStart = css.indexOf(".taxi-number");
  assert.ok(numberStart >= 0, ".taxi-number の規則がある");
  const numberRule = css.slice(numberStart, css.indexOf("}", numberStart));
  assert.ok(numberRule.includes("white-space: nowrap"), "電話番号は途中で割れない");
  const heroTimeStart = css.indexOf(".lastbus-hero-time");
  assert.ok(heroTimeStart >= 0, ".lastbus-hero-time の規則がある");
  const heroTimeRule = css.slice(heroTimeStart, css.indexOf("}", heroTimeStart));
  assert.ok(heroTimeRule.includes("font-size: 2.3rem"), "始発の時刻は大きく出す");
}

// 行きの出発地は帰りの目的地と同じ。そこを原点にすると距離が 0 になる。
for (const mode of ["bus", "tram", "unknown"]) {
  const lines = [];
  const search = new Function("stops", "mode", "lines", "start", "assert", `
    ${taxiSource}
    ${["routeOriginPoint", "distanceMeters", "taxiFareEstimate"].map(sliceFunction).join("\n")}
    async ${sliceFunction("lastBusPanel")}
    async ${sliceFunction("searchItineraryReturn")}
    const routeOrigin = stops[0];
    const stopsByName = new Map([["目的地", ["d"]]]);
    const stopsById = new Map(mode === "bus" ? [["d", stops[1]]] : []);
    const ride2 = mode === "tram" ? { tram: { stops: [stops[1]] }, calls: [[0]], to: 0 } : null;
    const currentItinerary = { item: { ride2 } }, itineraryReturnView = {};
    let returnSearchGeneration = 0;
    const itineraryReturnLegs = () => ({ fromName: "目的地", toName: "出発地" });
    const itineraryReturnDestination = () => ({ ids: new Set(), wideIds: new Set(), place: stops[0] });
    // 候補探索中に日付が変わっても、検索開始時点の翌日を探す。
    async ${sliceFunction("firstBusTomorrow")}
    const jst = 9 * 3600, daySeconds = 86400, fullLoadFailed = false;
    let clock = start + daySeconds - 1;
    const Date = { now: () => clock * 1000 };
    const collectRouteCards = async () => { clock += 2; return []; };
    const ensureRouteTripsWindow = () => null;
    const firstDirectDeparture = (name, ids, from) => {
      assert.equal(from, start + daySeconds);
      return { dep: from };
    };
    const timeText = String, routeLineLabel = String;
    const $ = () => ({ replaceChildren() {}, append() {} });
    const element = (tag, text, cls) => {
      if (cls === "lastbus-sub" || cls === "lastbus-hero-from") lines.push(text);
      return $();
    };
    return searchItineraryReturn;
  `)(stops, mode, lines, start, assert);
  await search(0);
  assert.equal(lines[0], "目的地 発");
  if (mode === "unknown") assert.equal(lines.length, 1);
  else {
    assert.match(lines[1], /約1\.1km・徒歩 約14分/);
    assert.match(lines[2], /約800円/);
  }
}

console.log("test-lastbus: ok");
