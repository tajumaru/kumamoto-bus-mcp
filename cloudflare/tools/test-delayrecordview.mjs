import { strictElements } from "./strict-elements.mjs";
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

// 詳細のボタンから実際の画面切り替えを通して記録を調べる。
{
  const home = readFileSync(new URL("../public/js/home.js", import.meta.url), "utf8");
  const core = readFileSync(new URL("../public/js/core.js", import.meta.url), "utf8");
  const departures = readFileSync(new URL("../public/js/departures.js", import.meta.url), "utf8");
  function extract(js, name) {
    const start = js.indexOf("function " + name + "(");
    assert.ok(start >= 0, name);
    return js.slice(start, js.indexOf("\n}", start) + 2);
  }
  const ids = [
    "home-view", "settings-view", "my-route-view", "favorites-view", "duty-view", "create-view",
    "pickup-view", "bottom-bar", "bottom-home", "delay-record-view", "delay-record-title", "detail-record",
    ...["day", "query", "results", "search", "hour", "to", "time", "run", "status", "sheet", "print", "image", "from", "back"].map(id => "record-" + id),
  ];
  const $ = strictElements(Object.fromEntries(ids.map(id => [id, {
    hidden: id !== "home-view", focus() {},
    replaceChildren(first) { this.value = first?.value; },
    add(option) { this.value ??= option.value; },
  }])));
  stops[3].yomi = "しー";
  const bus = { stopId: "bus:a", index: 2, position: 1, day: { key: "20261217" } };
  const wire = source.slice(source.indexOf('const recordButton = $("detail-record")'), source.indexOf("renderDetailFare(bus);", source.indexOf("const recordButton =")));
  new Function("$", "bus", "data", "tripMap", `
    const simpleMode = false, alightAlarm = null, jst = 32400, daySeconds = 86400;
    const stopsById = new Map(data.stops.map(stop => [stop.id, stop]));
    const stopsByLabel = new Map(), groupKey = stop => stop.name;
    const window = { scrollTo() {} }, leaveReturnView = () => {}, selectBottomTab = () => {};
    let homeScrollTop, generation = 0;
    const recordGuard = { next: () => ++generation, isCurrent: n => n === generation };
    function Option(text, value) { this.value = value; }
    const serviceDay = () => bus.day, serviceDayFromKey = key => key, runsOn = group => group === "weekday";
    const ensureStopDepartures = () => true, ensureTripMap = () => true;
    const fetch = async () => Response.json({ date: bus.day.key, rows: [] });
    ${functions}
    const normalize = String;
    const stopSearch = data.stops.map(stop => ({ stop, nameKey: stop.name, yomiKey: stop.yomi || "" }));
    const button = (label, click) => ({ label, click });
    const listItem = (parent, item) => parent.item = item;
    ${extract(home, "searchMyRouteStops")}
    ${extract(core, "openBottomView")}
    ${extract(departures, "targetStopIds")}
    ${extract(departures, "alightTargetOf")}
    async ${extract(source, "openDelayRecord")}
    ${wire}
  `)($, bus, schedule, keys);
  await $("detail-record").onclick();
  assert.equal($("delay-record-view").hidden, false, "詳細から遅れの記録が開く");
  assert.equal($("home-view").hidden, true);
  assert.equal($("record-to").value, "d");
  assert.equal($("record-time").value, "480");
  assert.equal($("record-hour").value, "8");
  $("record-hour").value = "7";
  $("record-hour").onchange();
  assert.equal($("record-time").value, "449");
  await $("record-run").onclick();
  assert.equal($("record-status").textContent, "記録がありません");

  $("record-query").value = "しー";
  $("record-query").oninput();
  assert.equal($("record-to").value, "");
  assert.equal($("record-run").disabled, true);
  assert.equal($("record-results").item.label, "c（しー）");
  $("record-results").item.click();
  assert.equal($("record-to").value, "c");
  assert.equal($("record-time").value, "449");
  assert.equal($("record-run").disabled, false);

  $("delay-record-view").hidden = true;
  $("home-view").hidden = false;
  bus.index = 99;
  await $("detail-record").onclick();
  assert.equal($("delay-record-view").hidden, false);
  assert.equal($("record-status").textContent, "時刻表を読み込めませんでした。");
  assert.equal($("record-run").disabled, true);
}

// 便詳細の再描画では固定のリンク1件だけを切り替える。
{
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.equal(html.match(/id="detail-delay-map"/g)?.length, 1);
  assert.match(html, /id="detail-delay-map" href="\/delay-map" hidden>この辺りの遅れを地図で見る/);
  const link = {};
  const code = source.slice(source.indexOf("function updateDetailDelayMap("), source.indexOf("function updateDetails("));
  const render = new Function("$", "simpleMode", code + "return updateDetailDelayMap;")(
    id => { assert.equal(id, "detail-delay-map"); return link; }, false);
  for (const delay of [null, 179, 180, 180, 240, undefined, 180, 0]) {
    render(delay);
    assert.equal(link.hidden, !(delay >= 180));
  }
  assert.match(source, /updateDetailDelayMap\(boardingCall.delay\)/);
}

const sheetSource = source.slice(source.indexOf("function renderRecordSheet("), source.indexOf("  sheet.hidden = false;"));
assert.equal(sheetSource.match(/リアルタイム情報/g)?.length, 1);
assert.ok(sheetSource.includes('element("h2", "遅れの記録")'));
assert.ok(sheetSource.includes('element("p", "バス会社の遅延証明書ではありません。提出先によっては受け付けられません。"'));
console.log("delay record view tests passed");
