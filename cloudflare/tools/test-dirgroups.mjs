// 発車一覧の方面分け（A案・2026-12-09 本人承認）のテスト。
// 両方向の便が時系列に混ざる発車一覧を、「このバス停を出たあとの
// 次の停留所」が同じ便同士で束ね、見出しを付けて分ける。デグレ防止
// として、グループ分け規則・見出し・並び順をここで固定する。
import { strictElements } from "./strict-elements.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const departuresJs = await readFile(new URL("../public/js/departures.js", import.meta.url), "utf8");
const style = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

// 合成データ：バス停0から、街方面（次の停留所1）と逆方向（次の
// 停留所2）へ出る便。桜町行きと水道町行きは次の停留所が同じ＝
// 同じ向きなので同じグループになる想定。
const data = {
  stops: [{ id: "bus:100" }, { id: "bus:201" }, { id: "bus:301" }],
  heads: ["桜町バスターミナル", "水道町", "長嶺団地", "小峯営業所"],
  trips: [
    [[0, 600], [1, 603]], // 0: 桜町行き（次は停留所1）
    [[0, 610], [1, 614]], // 1: 水道町行き（次は停留所1）
    [[0, 590], [2, 594]], // 2: 長嶺団地行き（次は停留所2）
    [[0, 620], [2, 625]], // 3: 小峯営業所行き（次は停留所2）
    [[0, 630]],           // 4: このバス停が終点（次の停留所なし）
  ],
};
const bus = (index, head) => ({ index, head, position: 0 });

const helpers = ["runsOn", "busDirectionKey", "directionHeadLabel", "directionHeadingText",
  "groupBusesByDirection", "directionHeadingsForGroups", "departureDirectionSchedule",
  "departureDirectionItems"];
const factory = new Function("data",
  helpers.map(name => sliceFunction(`${name}(`)).join("\n") +
  `return { ${helpers.join(", ")} };`);
const { busDirectionKey, directionHeadLabel, directionHeadingText, groupBusesByDirection,
  directionHeadingsForGroups, departureDirectionSchedule, departureDirectionItems } = factory(data);

// --- グループ分け規則：次の停留所が同じ便は同じグループ ---
assert.equal(busDirectionKey(bus(0, 0)), "stop:bus:201", "桜町行きは次の停留所で決まる");
assert.equal(busDirectionKey(bus(1, 1)), "stop:bus:201", "水道町行きも次の停留所が同じなら同じキー");
assert.equal(busDirectionKey(bus(2, 2)), "stop:bus:301", "逆方向は別のキー");
assert.equal(busDirectionKey(bus(4, 0)), "head:0", "次の停留所が無い便は行き先キーで独立させる");

// --- 見出しの行き先名：末尾の施設種別は見出しでは落とす ---
assert.equal(directionHeadLabel("桜町バスターミナル"), "桜町");
assert.equal(directionHeadLabel("小峯営業所"), "小峯");
assert.equal(directionHeadLabel("水道町"), "水道町", "短縮対象でない名前はそのまま");

// --- グループ化と並び順：グループは最速便が早い順、内側は時系列 ---
const nagamine = bus(2, 2);   // 17:44 全体で最速（逆方向グループ）
const sakuramachi = bus(0, 0); // 17:47（街方面グループ）
const suidocho = bus(1, 1);    // 17:58（街方面グループ）
const omine = bus(3, 3);       // 18:02（逆方向グループ）
const groups = groupBusesByDirection([nagamine, sakuramachi, suidocho, omine]);
assert.equal(groups.length, 2, "両方向で2グループに分かれる");
assert.deepEqual(groups[0].buses, [nagamine, omine], "最速便（17:44）のあるグループが先・内側は時系列");
assert.deepEqual(groups[1].buses, [sakuramachi, suidocho], "街方面グループは2便を束ねる");
assert.equal(directionHeadingText(groups[0].buses), "長嶺団地・小峯方面", "見出しは行き先を束ねて短縮する");
assert.equal(directionHeadingText(groups[1].buses), "桜町・水道町方面", "見出しは行き先を束ねて短縮する");

// --- 一方向だけのバス停：グループは1つ（見出しは出さない側の条件） ---
assert.equal(groupBusesByDirection([sakuramachi, suidocho]).length, 1, "一方向だけなら1グループ");

// --- 同じ行き先が重なっても見出しでは1回だけ ---
assert.equal(directionHeadingText([sakuramachi, bus(0, 0)]), "桜町方面", "同じ行き先は見出しで重ねない");

// --- 描画側の配線：方面分けは通常の発車一覧だけ・2グループ以上で見出し ---
assert.ok(departuresJs.includes('selection.distances ? visible :'),
  "現在地付近の一覧は方面分けの対象外になっている");
assert.ok(departuresJs.includes("groups.length < 2"), "見出しは2グループ以上の時だけ出す");
assert.ok(departuresJs.includes('"dir-heading"'), "方面見出しの要素を描いている");
assert.ok(style.includes(".dir-heading"), "方面見出しのスタイルがある");
assert.ok(style.includes(".dir-heading::before"), "方面見出しに金のダイヤ印がある");

const fulldaySource = sliceFunction("renderFullday(");
assert.ok(fulldaySource.includes("groupBusesByDirection(rows)"));
assert.ok(fulldaySource.includes('element("h3", directionHeading, "dir-heading")'));

function renderDay(buses, now, { allowedHead, nearby = false, direction = "all" } = {}) {
  const frames = [];
  const selection = nearby ? { distances: {} } : {};
  selection.fulldayDirection = direction;
  const list = makeNode();
  const $ = strictElements({ buses: list });
  assert.throws(() => $("unknown"), /未知のID: unknown/);
  let current = true;
  function makeNode(tag, label, classes = "") {
    return {
      tag, label, children: [],
      classList: new Set(classes.split(" ")),
      get firstChild() { return this.children[0]; },
      append(...nodes) {
        this.children.push(...nodes.flatMap(node => node.tag === "fragment" ? node.children : [node]));
      },
      prepend(node) { this.children.unshift(node); },
      contains(node) { return this.children.includes(node); },
      insertBefore(fragment, anchor) {
        const index = this.children.indexOf(anchor);
        assert.ok(index >= 0);
        this.children.splice(index, 0, ...fragment.children);
      },
    };
  }
  const render = new Function("deps", `
    const { $, data, selection, stopsById, expressOnly, platformFilter,
      busMatchesHeadFilter, groupBusesByDirection, directionHeadingsForGroups, element,
      timeText, routeParts, appendServiceBadges, countdownText, cardStopDiffers,
      clickableCard, document, requestAnimationFrame, departureRenderGuard } = deps;
    const appendFilterArrival = () => {};
    const vehiclePassedStop = () => false;
    const button = label => element("button", label);
    const unconfirmedDeparture = () => false;
    ${sliceFunction("keepDeparture(")}
    ${fulldaySource}
    return renderFullday;
  `)({
    $, data, selection, stopsById: new Map(), expressOnly: false,
    platformFilter: null, busMatchesHeadFilter: bus => allowedHead === undefined || bus.head === allowedHead,
    groupBusesByDirection, directionHeadingsForGroups, element: makeNode,
    timeText: String, routeParts: () => ({ chainOnly: true }), appendServiceBadges: () => {},
    countdownText: String, cardStopDiffers: () => false, clickableCard: () => {},
    document: { createDocumentFragment: () => makeNode("fragment") },
    requestAnimationFrame: cb => frames.push(cb),
    departureRenderGuard: { isCurrent: () => current },
  });
  render({ buses }, null, null, now, 1, selection);
  return {
    labels: list.children.filter(node => node.tag === "button").map(node => node.label),
    order: () => list.children.filter(node => ["article", "h3"].includes(node.tag)).map(node =>
      node.tag === "h3" ? node.label : Number(node.firstChild.firstChild.label)),
    next: () => list.children.filter(node => node.classList.has("fd-next"))
      .map(node => Number(node.firstChild.firstChild.label)),
    finish() { while (frames.length) frames.shift()(); },
    cancel() { current = false; },
  };
}

const scheduledBus = (template, scheduled, predicted = scheduled) =>
  ({ ...template, scheduled, predicted });
const day = [scheduledBus(sakuramachi, 4), scheduledBus(nagamine, 2, 3),
  scheduledBus(suidocho, 3), scheduledBus(omine, 1)];
const overview = renderDay(day, 3, { direction: null });
assert.deepEqual(overview.order(), []);
assert.deepEqual(overview.labels, ["小峯・長嶺団地方面　次便 3", "水道町・桜町方面　次便 3", "全件表示"]);
const expanded = renderDay(day, 3, { direction: groupBusesByDirection([nagamine])[0].key });
assert.deepEqual(expanded.order(), [1, 2]);
assert.deepEqual(expanded.next(), [2]);
const synced = renderDay(day, 3);
assert.deepEqual(synced.order(), ["小峯・長嶺団地方面", 1, 2, "水道町・桜町方面", 3, 4]);
assert.deepEqual(synced.next(), [2]);
const filtered = renderDay(day, 3, { allowedHead: 0 });
assert.deepEqual(filtered.order(), [4]);
assert.deepEqual(filtered.next(), [4]);
assert.deepEqual(renderDay(day, 3, { nearby: true }).order(), [1, 2, 3, 4]);

// 表示順で次の便は250番目（0始まり）。初期範囲の先頭が方面見出しになる。
const evenTimes = Array.from({ length: 230 }, (_, i) => 2 * i);
const oddTimes = evenTimes.map(time => time + 1);
const longDay = evenTimes.flatMap((time, i) => [
  scheduledBus(sakuramachi, time, time === 40 ? 39 : time),
  scheduledBus(nagamine, oddTimes[i]),
]);
const split = renderDay(longDay, 40);
assert.deepEqual(split.next(), [41]);
assert.deepEqual(split.order(), ["長嶺団地方面", ...oddTimes.slice(0, 60)]);
split.finish();
assert.deepEqual(split.order(), ["桜町方面", ...evenTimes, "長嶺団地方面", ...oddTimes]);
assert.deepEqual(split.next(), [41]);

const cancelled = renderDay(longDay, 40);
const initialOrder = cancelled.order();
cancelled.cancel();
cancelled.finish();
assert.deepEqual(cancelled.order(), initialOrder);

// 先頭16本の外に別方面がある。窓がずれても母数は残り全便。
const renderUpcoming = (remaining, schedule = remaining) => {
  const byPrediction = [...remaining].sort((a, b) => a.predicted - b.predicted);
  const visible = byPrediction.slice(0, 16).map((bus, i) => ({ bus, folded: i >= 10 }));
  return departureDirectionItems(byPrediction, visible, schedule);
};
const titles = items => items.flatMap(item => item.heading ? [item.heading] : []);
const city = Array.from({ length: 17 }, (_, i) => scheduledBus(sakuramachi, i + 1));
const other = scheduledBus(nagamine, 20);
assert.deepEqual(titles(renderUpcoming([...city, other])), ["桜町方面"]);
assert.deepEqual(titles(renderUpcoming([...city.slice(1), other])), ["桜町方面"]);
assert.deepEqual(titles(renderUpcoming([...city.slice(2), other])), ["桜町方面", "長嶺団地方面"]);

// 過ぎた最初の便で決まる方面順と、残り便の定刻順で決まる見出し。
// RTで方面間・方面内の予測順を同時に逆転させる。
const early = scheduledBus(sakuramachi, 1);
const remaining = [scheduledBus(omine, 3), scheduledBus(suidocho, 4), scheduledBus(sakuramachi, 5)];
const schedule = [early, ...remaining];
const expected = ["水道町・桜町方面", "小峯方面"];
assert.deepEqual(titles(renderUpcoming(remaining, schedule)), expected);
[remaining[0].predicted, remaining[1].predicted, remaining[2].predicted] = [9, 8, 2];
const afterRt = renderUpcoming(remaining, schedule);
assert.deepEqual(titles(afterRt), expected);
assert.deepEqual(afterRt.flatMap(item => item.bus ? [item.bus.scheduled] : []), [5, 4, 3]);

// 16:39:00には両方面、16:39:01からは片方。1グループになったら
// さらに時刻が進んでも見出しは付かない。
const boundary = 16 * 3600 + 39 * 60;
const boundaryBuses = [early, scheduledBus(nagamine, boundary),
  scheduledBus(suidocho, boundary + 60), scheduledBus(sakuramachi, boundary + 120)];
const at = time => titles(renderUpcoming(boundaryBuses.filter(bus => bus.predicted >= time), boundaryBuses));
assert.deepEqual(at(boundary), ["水道町・桜町方面", "長嶺団地方面"]);
assert.deepEqual(at(boundary + 1), []);
assert.deepEqual(at(boundary + 61), []);

// 先行分はカードだけを描き、全便の停車順が来たら初めて見出しを描く。
// 他の曜日・サービス日専用の便の停車順は待たない。
const service = { key: "20261210", start: 0, weekday: 3 };
const nextService = { key: "20261211", start: 86400, weekday: 4 };
const loaded = schedule.map(item => ({ ...item, day: service }));
data.groups = [
  { start: "20261210", end: "20261211", add: [], rem: [], mask: "0001000" },
  { start: "20261210", end: "20261211", add: [], rem: [], mask: "0000100" },
];
data.times = { "bus:100": { 0: loaded.map(item => [item.scheduled / 60, 0, item.head, item.index]),
  1: [[600, 0, 0, 99]] } };
const directionSchedule = (all, upcoming) =>
  departureDirectionSchedule(["bus:100"], [service, nextService], all, upcoming, 0, 86400);
const firstLoad = loaded.filter(item => item.index !== early.index);
const savedTrip = data.trips[early.index];
delete data.trips[early.index];
assert.equal(directionSchedule(firstLoad, firstLoad), null);
assert.deepEqual(renderUpcoming(firstLoad, null).map(item => item.bus), [...firstLoad].reverse());
data.trips[early.index] = savedTrip;
assert.deepEqual(titles(renderUpcoming(loaded.slice(1), directionSchedule(loaded, loaded.slice(1)))), expected);
data.trips[99] = [[0, 600]];
assert.deepEqual(titles(renderUpcoming(loaded.slice(1), directionSchedule(loaded, loaded.slice(1)))), expected);

// 翌日0時台の便は、暦日が変わっても所属するサービス日の初出順。
const overnight = [early, scheduledBus(omine, 3), scheduledBus(nagamine, 86410),
  scheduledBus(suidocho, 86420)].map(item => ({ ...item, day: service }));
const nextDateSchedule = departureDirectionSchedule(["bus:100"], [service, nextService],
  overnight, overnight.slice(2), 86400, 172800);
assert.deepEqual(titles(renderUpcoming(overnight.slice(2), nextDateSchedule)),
  ["水道町方面", "長嶺団地方面"]);

// 同文の時だけ経由を付ける。先頭16本の外の相手も比較対象。
data.stops[1].name = "水辺プラザ";
data.stops[2].name = "河原町";
const sameHead = scheduledBus(bus(2, 0), 20);
assert.deepEqual(renderDay([city[0], sameHead], 0).order(),
  ["桜町方面（水辺プラザ経由）", 1, "桜町方面（河原町経由）", 20]);
assert.deepEqual(titles(renderUpcoming([...city, sameHead])), ["桜町方面（水辺プラザ経由）"]);
assert.deepEqual(titles(renderUpcoming([...city.slice(2), sameHead])),
  ["桜町方面（水辺プラザ経由）", "桜町方面（河原町経由）"]);
data.stops[2].name = "水辺プラザ";
data.stops.push({ id: "bus:401", name: "辛島町" }, { id: "bus:501", name: "河原町" });
data.trips[0].push([3, 620]);
data.trips[2].push([4, 620]);
assert.deepEqual(renderDay([city[0], sameHead], 0).order(),
  ["桜町方面（辛島町経由）", 1, "桜町方面（河原町経由）", 20]);
data.trips[2][2][0] = 3;
assert.deepEqual(renderDay([city[0], sameHead], 0).order(), ["桜町方面", 1, "桜町方面", 20]);
// 第1段の「四つ角経由」が既にある場合は、同名の次停留所を
// 通る方面の別の停車順から区別できる経由を探す。
data.stops.push({ id: "bus:601", name: "四つ角" }, { id: "bus:701", name: "上在" });
data.trips.push([[0, 600], [5, 602]], [[0, 610], [1, 612], [5, 613]],
  [[0, 620], [1, 622], [6, 623]]);
data.trips[0].pop();
data.trips[2].pop();
const multiVia = [city[0], sameHead, scheduledBus(bus(100, 0), 2),
  scheduledBus(bus(101, 0), 3), scheduledBus(bus(102, 0), 4)];
assert.deepEqual(titles(renderUpcoming(multiVia)),
  ["桜町方面（上在経由）", "桜町方面（四つ角経由）", "桜町方面"]);

const terminal = scheduledBus(bus(4, 0), 30);
assert.deepEqual(renderDay([city[0], terminal], 0).order(),
  ["桜町方面（水辺プラザ経由）", 1, "桜町方面", 30]);
assert.deepEqual(renderDay([city[0], other], 0).order(), ["桜町方面", 1, "長嶺団地方面", 20]);

console.log("test-dirgroups: OK");
