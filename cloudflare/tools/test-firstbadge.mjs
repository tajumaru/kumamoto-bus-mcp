// public/index.html の「始発」バッジの回帰テスト。
// 不具合1：isFirstDeparture（行き先ごとの当日最初の便）だけだと、
// 熊本駅始発の特急が途中の大津駅（南口）でも「始発」と付いてしまう。
// バッジは startsAtStop（その便がこのバス停を始発とする）との AND で出す。
// 不具合2：混んだ行で始発バッジだけが縮んで縦に割れ、カードからはみ出す。
// CSS で .first も flex:none + nowrap にし、行の折り返しを許す。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 段階3: 本体スクリプトは public/js/ へ分割した。検査対象は index.html と、
// <script src> の読み込み順に連結した JS 全文とする（検査の総量は分割前と同じ）。
const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
// 段階2でスタイルは public/style.css へ分離した。CSS の検査はそちらを見る。
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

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
    sliceFunction("firstDepartureKey"),
    sliceFunction("firstDepartures"),
    sliceFunction("isFirstDeparture"),
    sliceFunction("startsAtStop"),
  ].join("\n") +
  "\nreturn { serviceDay, firstDepartures, isFirstDeparture, startsAtStop };",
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

// --- 合成データ：startsAtStop の基本 ---
{
  const data = {
    stops: [
      { id: "s0", name: "始発駅", pf: "", agency: "a" },
      { id: "s1", name: "途中駅", pf: "", agency: "a" },
    ],
    trips: [[[0, 600], [1, 610]], []],
    times: {},
    routes: [],
    heads: ["H0"],
    groups: [],
  };
  const env = makeEnv(data);
  const day = { start: 100000, key: "20261207", weekday: 0 };
  assert.equal(env.startsAtStop({ index: 0, stopId: "s0", day, scheduled: 100000 + 600 * 60 }), true,
    "便の最初の停車がこのバス停で定刻も一致すれば始発");
  assert.equal(env.startsAtStop({ index: 0, stopId: "s1", day, scheduled: 100000 + 610 * 60 }), false,
    "途中のバス停では始発ではない");
  assert.equal(env.startsAtStop({ index: 0, stopId: "s0", day, scheduled: 100000 + 601 * 60 }), false,
    "バス停が一致しても定刻がずれれば始発ではない");
  assert.equal(env.startsAtStop({ index: 1, stopId: "s0", day, scheduled: 100000 }), false,
    "停車の無い便は始発ではない");
}

// --- 描画側の条件：共通部品の中で AND になっていて、通常リストと
// 全便表示の両方がその共通部品を呼んでいる ---
{
  const combined = html.split("isFirstDeparture(bus, first) && startsAtStop(bus)").length - 1;
  assert.equal(combined, 1, "始発バッジの条件は共通部品の中で1回だけ startsAtStop との AND");
  const helper = sliceFunction("appendServiceBadges");
  assert.ok(helper.includes("isFirstDeparture(bus, first) && startsAtStop(bus)"),
    "appendServiceBadges が始発バッジの AND 条件を持つ");
  const callers = html.split("appendServiceBadges(row, bus, last, first);").length - 1;
  assert.equal(callers, 2, "通常リストと全便表示の両方が appendServiceBadges を呼ぶ");
}

// --- CSS：.first が縮まず、行が折り返せる ---
{
  const shrinkRule = css.split("\n").find(line => line.includes(".bus .row .last"));
  assert.ok(shrinkRule, ".bus .row .last の行が無い");
  assert.ok(shrinkRule.includes(".bus .row .first"), ".first が flex:none + nowrap の対象に入っている");
  assert.ok(shrinkRule.includes(".bus .row .badge"), ".badge も従来どおり対象");
  assert.match(css, /\.bus \.row \{ flex-wrap: wrap; \}/, ".bus .row は折り返しを許す");
}

// --- 実データ：大津駅（南口）の特急に付かず、熊本駅前の真の始発に付く ---
{
  const data = JSON.parse(await readFile(new URL("../public/data.json", import.meta.url), "utf8"));
  const env = makeEnv(data);
  const day = env.serviceDay(Date.UTC(2026, 11, 6, 15, 0, 0) / 1000); // 2026-12-07（月）JST
  assert.equal(day.key, "20261207");

  const stopsById = new Map(data.stops.map(stop => [stop.id, stop]));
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
  const badged = (buses, first) => buses.filter(bus => env.isFirstDeparture(bus, first) && env.startsAtStop(bus));

  // 大津駅（南口）：熊本駅始発の特急（09:02 大分県庁正門前行き）は
  // 「行き先ごとの当日最初の便」ではあるが、このバス停始発ではない。
  const ozu = busesFor("大津駅（南口）");
  const ozuFirst = env.firstDepartures(ozu);
  // 便は index でなく同一性（行き先＋発車時刻）で探す。データ再生成で
  // 便の並びが変わっても、同じ便を指し続けるため（2026-12-08 の定期
  // 再生成が index 固定の 2862 で落ち、本番データが古いまま残った）。
  const oita = ozu.find(bus => data.heads[bus.head] === "大分県庁正門前" &&
    bus.scheduled - day.start === 542 * 60);
  assert.ok(oita, "大津駅（南口）の大分行き特急（9:02発）が無い");
  assert.equal(stopsById.get(oita.stopId).name, "大津駅（南口）");
  assert.equal(env.isFirstDeparture(oita, ozuFirst), true,
    "大分行き特急は大津駅（南口）での当日最初の大分行き（旧判定ではバッジが付く）");
  assert.equal(env.startsAtStop(oita), false, "大分行き特急は熊本駅始発なので大津駅始発ではない");
  for (const bus of badged(ozu, ozuFirst)) {
    const origin = data.stops[data.trips[bus.index][0][0]];
    assert.equal(origin.id, bus.stopId, "大津駅（南口）で始発バッジが付く便は大津駅始発だけ");
  }

  // 熊本駅前：真の始発バス停では、当日最初の便にバッジが付く便が残る。
  const kuma = busesFor("熊本駅前");
  const kumaFirst = env.firstDepartures(kuma);
  const kumaBadged = badged(kuma, kumaFirst);
  assert.ok(kumaBadged.length > 0, "熊本駅前では始発バッジが付く便がある");
  for (const bus of kumaBadged) {
    assert.equal(data.stops[data.trips[bus.index][0][0]].id, bus.stopId,
      "熊本駅前で始発バッジが付く便はそのバス停始発");
  }
}

console.log("test-firstbadge OK");
