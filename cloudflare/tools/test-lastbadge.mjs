// public/index.html の「終バス」バッジの回帰テスト。
// 2026-12-06 の仕様変更：終バスは行き先単位では付けず、そのバス停の
// 今日の本当の最終便にだけ付ける（本人の判断「利用者が求めるのは
// 本当の終わりだけ」）。実例：熊高正門前（日曜）は水道町行きが8:36の
// 1本だけで旧判定では終バスが付いたが、他の行き先は22時台まで走って
// おり「今日の最終便」と誤読された。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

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

const jst = 9 * 3600;
const daySeconds = 86400;

const factory = new Function(
  "data", "stopsById", "stopsByName", "jst", "daySeconds",
  [
    sliceFunction("serviceDay"),
    sliceFunction("runsOn"),
    sliceFunction("lastDepartureKey"),
    sliceFunction("lastDepartures"),
    sliceFunction("isLastDeparture"),
  ].join("\n") +
  "\nreturn { serviceDay, lastDepartures, isLastDeparture };",
);

function makeEnv(data) {
  const stopsById = new Map(data.stops.map(stop => [stop.id, stop]));
  const stopsByName = new Map();
  for (const { id, name } of data.stops) {
    if (!stopsByName.has(name)) stopsByName.set(name, []);
    stopsByName.get(name).push(id);
  }
  return factory(data, stopsById, stopsByName, jst, daySeconds);
}

// --- 合成データ：熊高正門前・日曜の形（水道町行きは朝の1本だけ、
// 他の行き先は22時台まで） ---
{
  const data = {
    stops: [
      { id: "k1", name: "熊高正門前", pf: "", agency: "a" },
      { id: "k2", name: "熊高正門前", pf: "", agency: "a" },
    ],
    trips: [],
    times: {
      k1: { 0: [[516, 0, 0, 10], [1300, 0, 1, 11]] },
      k2: { 0: [[1362, 0, 1, 12]] },
    },
    routes: [],
    heads: ["水道町", "小峯営業所"],
    groups: [{ start: "20000101", end: "20991231", mask: "1111111", add: [], rem: [] }],
  };
  const env = makeEnv(data);
  const day = { start: 100000, key: "20261206", weekday: 6 };
  const suido = { stopId: "k1", head: 0, index: 10, day, scheduled: 100000 + 516 * 60 };
  const mid = { stopId: "k1", head: 1, index: 11, day, scheduled: 100000 + 1300 * 60 };
  const overall = { stopId: "k2", head: 1, index: 12, day, scheduled: 100000 + 1362 * 60 };
  const last = env.lastDepartures([suido, mid, overall]);
  assert.equal(env.isLastDeparture(suido, last), false,
    "水道町行きの最終便（8:36）でも、バス停全体の最終でなければ終バスにしない");
  assert.equal(env.isLastDeparture(mid, last), false,
    "行き先の最終でなく全体でも最終でない便は終バスにしない");
  assert.equal(env.isLastDeparture(overall, last), true,
    "バス停全体の最終便（22:42）だけが終バス");
  const flagged = [suido, mid, overall].filter(bus => env.isLastDeparture(bus, last));
  assert.equal(flagged.length, 1, "終バスはバス停・日ごとに1本だけ");
}

// --- 描画側の配線：共通部品が isLastDeparture でバッジを出し、通常
// リストと全便表示の両方がその共通部品を呼ぶ ---
{
  const helper = sliceFunction("appendServiceBadges");
  assert.ok(helper.includes("isLastDeparture(bus, last)"),
    "appendServiceBadges が isLastDeparture で終バスを判定する");
  assert.ok(helper.includes("\"終バス\""), "終バスバッジの文言が共通部品にある");
  const callers = html.split("appendServiceBadges(row, bus, last, first);").length - 1;
  assert.equal(callers, 2, "通常リストと全便表示の両方が appendServiceBadges を呼ぶ");
  assert.ok(!html.includes("lastDepartureKey(bus.day, name, bus.head)"),
    "終バスの判定に行き先を含めない");
}

// --- 実データ：熊高正門前の日曜 ---
// 対象日は固定しない。フィードの有効期間は週次更新のたびに前へずれる
// ため、固定日はやがて期間外になって落ちる（2026-12-28 の定期更新で
// 2026-12-06 が実際に外れた）。熊高正門前の日曜ダイヤ（mask の日曜
// ビット）を持つグループのうち、最も新しい期間の中の日曜を選ぶ。
{
  const data = JSON.parse(await readFile(new URL("../public/data.json", import.meta.url), "utf8"));
  const env = makeEnv(data);
  let sundayKey = null;
  for (const stop of data.stops) {
    if (stop.name !== "熊高正門前") continue;
    for (const groupId of Object.keys(data.times[stop.id] ?? {})) {
      const group = data.groups[groupId];
      if (group.mask[6] !== "1") continue;
      const base = Date.UTC(+group.start.slice(0, 4), +group.start.slice(4, 6) - 1, +group.start.slice(6, 8));
      const firstSunday = new Date(base + ((7 - new Date(base).getUTCDay()) % 7) * 86400000);
      const key = firstSunday.toISOString().slice(0, 10).replaceAll("-", "");
      if (key <= group.end && (!sundayKey || key > sundayKey)) sundayKey = key;
    }
  }
  assert.ok(sundayKey, "熊高正門前の日曜ダイヤの期間がデータに無い");
  const day = env.serviceDay(
    Date.UTC(+sundayKey.slice(0, 4), +sundayKey.slice(4, 6) - 1, +sundayKey.slice(6, 8)) / 1000 - jst);
  assert.equal(day.key, sundayKey);
  assert.equal(day.weekday, 6, "選んだ日が日曜でない");

  const stopsByName = new Map();
  for (const { id, name } of data.stops) {
    if (!stopsByName.has(name)) stopsByName.set(name, []);
    stopsByName.get(name).push(id);
  }
  const runsOn = (group, d) => !group.rem.includes(d.key) &&
    (group.add.includes(d.key) || (d.key >= group.start && d.key <= group.end && group.mask[d.weekday] === "1"));
  function busesFor(name) {
    const out = [];
    for (const stopId of stopsByName.get(name)) {
      for (const [group, rows] of Object.entries(data.times[stopId] ?? {})) {
        if (!runsOn(data.groups[group], day)) continue;
        for (const [minutes, route, head, index] of rows) {
          out.push({ stopId, route, head, index, day, scheduled: day.start + minutes * 60 });
        }
      }
    }
    return out;
  }
  const buses = busesFor("熊高正門前");
  assert.ok(buses.length > 0, "熊高正門前の日曜の便が無い");

  // 水道町行きは8:36の1本だけ（行き先単位では最終）。
  const suido = buses.filter(bus => data.heads[bus.head] === "水道町");
  assert.equal(suido.length, 1, "熊高正門前の水道町行きは1本だけのはず");
  assert.equal((suido[0].scheduled - day.start) / 60, 516, "水道町行きは8:36のはず");

  const last = env.lastDepartures(buses);
  const flagged = buses.filter(bus => env.isLastDeparture(bus, last));
  assert.equal(flagged.length, 1, "熊高正門前で終バスが付くのは1本だけ");
  assert.equal(flagged[0].scheduled, Math.max(...buses.map(bus => bus.scheduled)),
    "終バスはその日の最後の定刻の便");
  assert.notEqual(flagged[0], suido[0], "8:36の水道町行きに終バスは付かない");
}

console.log("test-lastbadge OK");
