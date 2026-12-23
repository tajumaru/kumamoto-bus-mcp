// 「着きたい時間」の洗練（日付チップ［今日｜明日］・見出しの言い直し・
// 0件時の「間に合いません」）の単体テスト。設計書
// your_files/busdoko-arriveby/design.md の推し案を固定する。
// 実物の関数を切り出し、合成データと偽の入力部品で検証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const styleCss = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const routeSource = scriptParts.join("\n");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

// --- 画面の部品（index.html / style.css） ---
assert.ok(pageHtml.includes('id="time-day-today"'), "日付チップ「今日」がある");
assert.ok(pageHtml.includes('id="time-day-tomorrow"'), "日付チップ「明日」がある");
assert.ok(pageHtml.includes('id="time-day-today" aria-pressed="true"'), "既定は「今日」が選択中");
assert.ok(pageHtml.includes('id="time-day-tomorrow" aria-pressed="false"'), "既定は「明日」が未選択");
assert.match(styleCss, /\.seg button \{[^}]*min-height: 44px/,
  "日付チップも既存チップと同じ44px以上の高さ");

// 画面に出る文言に、内部・専門の言い方（締切・逆算）を使わない。
assert.ok(!routeSource.includes("（着く時刻が締切に近い順）"), "見出しから「締切」が消えている");
assert.ok(!routeSource.includes("（早く着く順）"), "市電込みだけ並びが変わる文言が消えている");
assert.ok(routeSource.includes("までに着く便（遅く出られる順）"), "見出しは日常語で言い直す");
assert.ok(routeSource.includes("には間に合いません。いちばん近い便は"), "0件時は「間に合いません」と明示する");
assert.ok(routeSource.includes("時刻表での計算です。バスが遅れると、着く時刻も遅れます。"),
  "正直な注記を見出し直下に出す");

// --- 時刻まわりの純粋な関数 ---
const jst = 9 * 3600;
const daySeconds = 86400;
const controls = {
  arrive: "false",
  tomorrow: "false",
  time: "08:00",
  tomorrowLabel: "",
};
const fake$ = id => {
  if (id === "time-mode-arrive") return { getAttribute: () => controls.arrive };
  if (id === "time-day-tomorrow") return {
    getAttribute: () => controls.tomorrow,
    set textContent(value) { controls.tomorrowLabel = value; },
    get textContent() { return controls.tomorrowLabel; },
  };
  if (id === "time-day-today") return { getAttribute: () => controls.tomorrow === "true" ? "false" : "true" };
  if (id === "arrive-by-time") return { value: controls.time };
  return undefined;
};
assert.ok(html.includes('const weekdayChars = "日月火水木金土";'), "曜日の文字表がある");
const pureFactory = new Function(
  "$", "jst", "daySeconds",
  `const weekdayChars = "日月火水木金土";\n` +
  `${sliceFunction("tomorrowSelected")}\n${sliceFunction("weekdayCharOf")}\n` +
  `${sliceFunction("updateDayChips")}\n${sliceFunction("dayNameOf")}\n` +
  `${sliceFunction("arriveBySelected")}\n${sliceFunction("arriveByDeadline")}\n` +
  `${sliceFunction("departStartAt")}\n` +
  "return { tomorrowSelected, weekdayCharOf, updateDayChips, dayNameOf, arriveByDeadline, departStartAt };",
);
const pure = pureFactory(fake$, jst, daySeconds);

const day0 = Date.parse("2026-12-07T00:00:00+09:00") / 1000; // 2026-12-07（月）
assert.equal(pure.weekdayCharOf(day0), "月", "2026-12-07 は月曜");
assert.equal(pure.weekdayCharOf(day0 + daySeconds), "火", "2026-12-08 は火曜");
pure.updateDayChips(day0 + 7 * 3600);
assert.equal(controls.tomorrowLabel, "明日（火）", "明日のボタンに曜日を併記する");

assert.equal(pure.dayNameOf(day0 + 3600, day0), "", "今日の時刻は前置きなし");
assert.equal(pure.dayNameOf(day0 + daySeconds + 3600, day0), "明日 ", "翌日は「明日」");
assert.equal(pure.dayNameOf(day0 + 2 * daySeconds, day0), "翌日 ", "明後日は「翌日」");

// --- arriveByDeadline（日付チップと読み替え） ---
{
  const now = day0 + 7 * 3600; // 朝7時
  controls.arrive = "true";
  controls.time = "08:00";
  controls.tomorrow = "false";
  assert.equal(pure.arriveByDeadline(now), day0 + 8 * 3600,
    "今日＋未来の時刻は今日の締切（従来どおり）");
  controls.tomorrow = "true";
  assert.equal(pure.arriveByDeadline(now), day0 + daySeconds + 8 * 3600,
    "明日を選ぶと締切は明日の指定時刻");
  controls.tomorrow = "false";
  controls.time = "06:00";
  assert.equal(pure.arriveByDeadline(now), day0 + daySeconds + 6 * 3600,
    "今日＋過ぎた時刻は翌日に自動で読み替える（従来どおり）");
  assert.equal(pure.dayNameOf(pure.arriveByDeadline(now), now), "明日 ",
    "読み替えた先は見出しで「明日」と明示できる");
  controls.tomorrow = "true";
  assert.equal(pure.arriveByDeadline(now), day0 + daySeconds + 6 * 3600,
    "明日＋過ぎた時刻でも締切は明日の指定時刻（読み替えなし）");
  controls.arrive = "false";
  assert.equal(pure.arriveByDeadline(now), null, "出発モードでは締切なし（従来どおり）");
}

// --- departStartAt（日付オフセット） ---
{
  const now = day0 + 7 * 3600;
  assert.equal(pure.departStartAt(now, "15:30"), day0 + 15 * 3600 + 30 * 60,
    "オフセット無しは従来どおり今日の絶対時刻");
  assert.equal(pure.departStartAt(now, "06:00"), null,
    "オフセット無しで過ぎた時刻は null（従来どおり）");
  assert.equal(pure.departStartAt(now, "06:00", 1), day0 + daySeconds + 6 * 3600,
    "明日を選ぶと、過ぎた時刻でも明日のその時刻になる");
  assert.equal(pure.departStartAt(now, "15:30", 1), day0 + daySeconds + 15 * 3600 + 30 * 60,
    "明日＋未来の時刻は明日の絶対時刻");
}

// --- 候補の計算（到着指定・近い便） ---
const serviceDay = start => ({ start, key: String(start), weekday: 1 });
const runsOn = () => true;
const reachStart = html.indexOf("function transferWalkMinutes");
const transferStart = html.indexOf("function transferOptions");
assert.ok(reachStart >= 0 && transferStart > reachStart, "乗り換え探索の材料が切り出せる");
const routeBlock = html.slice(reachStart, html.indexOf("\n}\n", transferStart) + 3);

const dataFactory = new Function(
  "data", "stopsByName", "stopsById", "runsOn", "serviceDay", "jst", "daySeconds",
  "directCard", "transferCard", "walkTransferCard",
  `const ensureTimesForStops = () => null, ensureTripsFor = () => null, routesAtStops = () => null, fullLoadFailed = false;\n` +
  `${sliceFunction("distanceMeters")}\n${sliceFunction("callAllowsDrop")}\n${routeBlock}\n` +
  `${sliceFunction("directAlightPosition")}\n${sliceFunction("arriveByOptions")}\n${sliceFunction("afterDeadlineOptions")}\n` +
  `${sliceFunction("transferWalkOption")}\n${sliceFunction("destWalkMinutes")}\n` +
  `${sliceFunction("routeCardArrival")}\n` +
  `async ${sliceFunction("collectRouteCards")}\nasync ${sliceFunction("nearestMissCards")}\n` +
  "const ensureStopDepartures = () => null, currentTrip = () => null;\n" +
  "return { arriveByOptions, afterDeadlineOptions, collectRouteCards, nearestMissCards };",
);

const start = day0;
const at = minutes => start + minutes * 60;
function makeDataEnv(tripList, times) {
  const stopList = [
    { id: "o", name: "出発地", lat: 32.8, lon: 130.7 },
    { id: "d", name: "目的地", lat: 32.8, lon: 130.7 },
  ];
  const data = { stops: stopList, trips: tripList, times, groups: [{}], routes: [], heads: [] };
  const stopsByName = new Map();
  for (const stop of stopList) {
    if (!stopsByName.has(stop.name)) stopsByName.set(stop.name, []);
    stopsByName.get(stop.name).push(stop.id);
  }
  const stopsById = new Map(stopList.map(stop => [stop.id, stop]));
  return dataFactory(data, stopsByName, stopsById, runsOn, serviceDay, jst, daySeconds,
    candidate => candidate, candidate => candidate,
    (t, walk) => ({ walkFrom: t.transferName, walkMinutes: walk.walkMinutes, total: walk.total }));
}

// 10時着指定。到着の早い順・遅い順のどちらで3件に絞っても有力な便が落ちる。
{
  const rides = [[530, 550], [540, 599], [545, 560], [550, 580], [570, 595]];
  const env = makeDataEnv(rides.map(([dep, arr]) => [[0, dep], [1, arr]]),
    { o: { 0: rides.map(([dep], i) => [dep, 0, 0, i]) }, d: {} });
  for (const withLive of [false, true]) {
    const options = env.arriveByOptions("出発地", new Set(["d"]), at(600), at(500),
      { earliest: at(510), withLive });
    assert.deepEqual(options.map(c => c.dep), [at(570), at(550), at(545)]);
  }
}

// 便：7:30着・7:55着（8:00に間に合う）、8:12着・8:40着（間に合わない）
const allTrips = [
  [[0, 430], [1, 450]],
  [[0, 460], [1, 475]],
  [[0, 480], [1, 492]],
  [[0, 500], [1, 520]],
];
const allTimes = { "o": { 0: [[430, 0, 0, 0], [460, 0, 0, 1], [480, 0, 0, 2], [500, 0, 0, 3]] }, "d": {} };
{
  const env = makeDataEnv(allTrips, allTimes);
  const now = at(360); // 6:00
  const deadline = at(480); // 8:00
  const meets = env.arriveByOptions("出発地", new Set(["d"]), deadline, now, {});
  assert.deepEqual(meets.map(c => c.arr), [at(475), at(450)],
    "間に合う便は遅く出られる順");
  const misses = env.afterDeadlineOptions("出発地", new Set(["d"]), deadline, now, {});
  assert.deepEqual(misses.map(c => c.arr), [at(492), at(520)],
    "間に合わない便は到着が早い順に並ぶ");
  // 徒歩10分を足すと 7:55 着は 8:05 着となり、間に合う側から外れて
  // 近い便の先頭に移る。
  const walk = { destWalkSeconds: () => 600 };
  const meetsWalk = env.arriveByOptions("出発地", new Set(["d"]), deadline, now, walk);
  assert.deepEqual(meetsWalk.map(c => c.arr), [at(450)], "徒歩込みで間に合うのは7:30着だけ");
  const missesWalk = env.afterDeadlineOptions("出発地", new Set(["d"]), deadline, now, walk);
  assert.equal(missesWalk[0].arr, at(475), "徒歩込みで最も近い便は7:55着（8:05着）");
}

// 明日指定：締切が明日8:00 なら、今日の便ではなく明日の便が返る。
{
  const env = makeDataEnv(allTrips, allTimes);
  const now = at(420); // 今日 7:00
  const deadline = at(1440 + 480); // 明日 8:00
  const cards = await env.collectRouteCards("出発地", new Set(["d"]),
    at(1440), deadline, {}, { walkByName: new Map(), place: null }, () => true);
  assert.ok(cards.length > 0, "明日指定で候補が返る");
  assert.ok(cards.every(card => card.dep >= at(1440)), "明日の便だけが返る（今日の便は混ざらない）");
  assert.ok(cards.every(card => card.arr <= deadline), "明日の締切までに着く便だけが返る");
  assert.equal(cards[0].arr, at(1440 + 475), "先頭は明日7:55着（締切に最も近い）");
}

// 既定＝今日で従来と同一結果：締切が今日なら探索起点も今日で、
// 従来の到着指定と同じ候補が返る。
{
  const env = makeDataEnv(allTrips, allTimes);
  const now = at(360);
  const deadline = at(480);
  const cards = await env.collectRouteCards("出発地", new Set(["d"]),
    now, deadline, {}, { walkByName: new Map(), place: null }, () => true);
  assert.deepEqual(cards.map(card => card.arr), [at(475), at(450)],
    "今日の到着指定は従来どおりの候補・並び");
}

// 0件時：間に合う便が無い時は、最も近い1件が nearestMissCards で返る。
{
  const missTrips = [
    [[0, 480], [1, 492]], // 8:12着
    [[0, 500], [1, 520]], // 8:40着
  ];
  const missTimes = { "o": { 0: [[480, 0, 0, 0], [500, 0, 0, 1]] }, "d": {} };
  const env = makeDataEnv(missTrips, missTimes);
  const now = at(360);
  const deadline = at(480);
  const cards = await env.collectRouteCards("出発地", new Set(["d"]),
    now, deadline, {}, { walkByName: new Map(), place: null }, () => true);
  assert.equal(cards.length, 0, "間に合う便が無い時は通常の候補は0件");
  const destination = { walkByName: new Map(), place: null };
  const misses = await env.nearestMissCards("出発地", new Set(["d"]),
    now, deadline, {}, destination, () => true);
  assert.ok(misses.length >= 1, "近い便が返る");
  assert.equal(misses[0].arr, at(492), "最も近い便は8:12着");
  assert.ok(misses.every(card => card.arr > deadline), "近い便はすべて締切より後に着く");
}

console.log("test-arriveby: ok");
