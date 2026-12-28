import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const read = name => readFile(new URL(`../public/js/${name}.js`, import.meta.url), "utf8");
const [departures, home, simple, detail] = await Promise.all(
  ["departures", "home", "simple", "detail"].map(read));
function fn(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf("\n}", start) + 2);
}

const scheduled = 36000;
const bus = { scheduled, predicted: scheduled, day: { start: 0 }, index: 0, route: 0, head: 0 };
let now, passed, siblings = [];
const nodes = new Map();
function element(tag, label, classes = "") {
  const node = {
    classList: new Set(classes.split(" ")), textContent: label, children: [],
    append(...items) { this.children.push(...items); }, replaceChildren() {},
    addEventListener() {}, setAttribute(key, value) { this[key] = value; },
  };
  if (tag === "time" || classes) nodes.set(classes || tag, node);
  return node;
}
const context = vm.createContext({
  Date: { now: () => now * 1000 }, vehiclePassedStop: () => passed,
  matchingBuses: () => ({ matches: [bus], all: [bus], midnight: 0 }),
  data: { trips: [], routes: ["A"], heads: ["駅"] }, activeBus: bus,
  daySeconds: 86400, selection: { fulldayDirection: "all" }, button: element, directionHeadingsForGroups: () => new Map(), appendFilterArrival() {}, stopsById: new Map(), stopsByName: new Map(),
  fullLoaded: true, fullLoadFailed: false, expressOnly: false, platformFilter: null,
  element, $: () => element(), document: { createDocumentFragment: element },
  stopNameButton: () => element(), stopLabel: String, targetStopIds: () => [],
  busesAtStop: () => siblings,
  ensureStopDeparturesFirst() {}, scheduleRestLoad() {}, kickTripMap() {},
  lastDepartures() {}, isLastDeparture: () => true, simplePositionText() {},
  nextDayPrefix: () => "", timeText: String, countdownText: String,
  busMatchesHeadFilter: () => true, groupBusesByDirection: () => [],
  routeParts: () => ({}), appendServiceBadges() {}, cardStopDiffers() {}, clickableCard() {},
});
vm.runInContext([
  departures.slice(departures.indexOf("const UNCONFIRMED_DEPARTURE_WINDOW_SEC"),
    departures.indexOf("function targetStopIds(")),
  fn(home, "countdownText"), fn(departures, "renderFullday"), fn(home, "appendStopCard"), fn(home, "appendLineCard"),
  fn(home, "paintNearbyHomeCard"), fn(simple, "simpleDepartureBoard"), fn(simple, "renderSimpleDepartures"), fn(departures, "delayText"),
  fn(detail, "boardingStatus"), fn(detail, "updateDetails"), fn(detail, "shareInfoFor"),
].join("\n"), context);

now = scheduled;
passed = false;
for (const [favorite, expected] of [
  [{ route: 0, head: 0 }, ["A ／ 駅行き"]],
  [{ head: 0 }, ["駅行き"]],
  [{ route: 0 }, ["A"]],
  [{}, []],
]) {
  const box = element();
  context.appendLineCard(box, favorite, now);
  const lines = box.children[0].children.filter(child => child.classList.has("line"));
  assert.deepEqual(lines.map(line => line.textContent), expected);
}

for (const [minutes, evidence, visible] of [[30, false, true], [61, false, false], [30, true, false]]) {
  now = scheduled + minutes * 60;
  passed = evidence;
  const scenario = `${minutes}分後・通過証拠${passed}`;
  for (const render of [
    () => context.appendStopCard(element(), "駅", now, true),
    () => context.appendLineCard(element(), bus, now),
    () => context.paintNearbyHomeCard("駅"),
  ]) {
    nodes.clear();
    render();
    if (visible) {
      assert.equal(nodes.has("cd") && nodes.get("cd").textContent === "まもなく", false);
      assert.ok([...nodes.values()].some(node => node.textContent === "定刻経過・現在位置不明"));
    }
    assert.equal(nodes.has("time"), visible, `${scenario} ${render}`);
  }
  nodes.clear();
  context.renderSimpleDepartures();
  if (visible) assert.equal(nodes.get("simple-bus-cd").textContent, "定刻経過・現在位置不明");
  assert.equal(nodes.has("simple-bus"), visible, scenario);
  assert.equal(nodes.has("simple-none"), !visible, scenario);
  nodes.clear();
  context.renderFullday({ buses: [bus] }, null, null, now);
  if (!passed) {
    assert.equal(nodes.get("muted").textContent, "定刻経過・現在位置不明");
    assert.equal(context.boardingStatus(bus, now, false), "定刻経過・現在位置不明");
  }
  const classes = nodes.get("bus fd-card").classList;
  assert.equal(classes.has("fd-passed"), true, scenario);
  assert.equal(classes.has("fd-next"), false, scenario);
}

passed = false;
for (const live of [false, true]) {
  now = scheduled + (live ? 60 : -60);
  Object.assign(bus, { live, predicted: now + 60 });
  for (const render of [
    () => context.appendStopCard(element(), "駅", now, true),
    () => context.appendLineCard(element(), bus, now),
    () => context.paintNearbyHomeCard("駅"),
  ]) {
    nodes.clear();
    render();
    assert.equal(nodes.get("cd").textContent, "あと1分");
  }
  context.renderFullday({ buses: [bus] }, null, null, now);
  assert.ok(nodes.get("bus fd-card").classList.has("fd-next"));
  assert.equal(context.boardingStatus(bus, now, false), "あと1分");
  context.renderSimpleDepartures();
  if (live) assert.match(nodes.get("simple-bus-cd").textContent, /^あと1分/);
}
bus.predicted = scheduled;
now = scheduled - 300;
passed = false;
context.countdownText = () => "あと5分";
for (const [live, delay, expected] of [
  [false, null, "時刻表・遅れ不明"], [true, 0, "あと5分・定刻通り"],
  [true, 59, "あと5分・定刻通り"], [true, 60, "あと5分・1分遅れ"],
  [true, -60, "あと5分・1分早い"],
]) {
  Object.assign(bus, { live, delay });
  context.renderSimpleDepartures();
  assert.equal(nodes.get("simple-bus-cd").textContent, expected);
  assert.ok(nodes.get("simple-bus")["aria-label"].includes(expected));
}

// 次の便が実際に通り過ぎたら、位置不明の前の便は消える。次の便も
// 位置不明なら証拠は無く、60分の猶予のまま残る。
{
  Object.assign(bus, { live: false, predicted: scheduled, delay: null });
  passed = false;
  now = scheduled + 30 * 60;
  const sibling = (offset, extra = {}) => ({
    route: 0, head: 0, index: 9, day: bus.day, stopId: bus.stopId,
    scheduled: scheduled + offset, predicted: scheduled + offset, live: false, ...extra,
  });
  for (const [rows, dropped] of [
    [[], false],
    // 次の便が運行情報つきで予測時刻を過ぎた（通過済み）→ 消える
    [[sibling(2700, { live: true, predicted: now - 60 })], true],
    // 次の便が運行情報つきでまだ来ていない → 残る
    [[sibling(2700, { live: true, predicted: now + 600 })], false],
    // 次の便も位置不明 → 残る
    [[sibling(2700)], false],
    // 次の便は位置不明でも、その次の便が通過済み → 消える
    [[sibling(1800), sibling(2700, { live: true, predicted: now - 60 })], true],
    // 路線が違う便が通過しても消えない
    [[sibling(2700, { route: 1, live: true, predicted: now - 60 })], false],
    // 行き先が違う便が通過しても消えない
    [[sibling(2700, { head: 1, live: true, predicted: now - 60 })], false],
    // 定刻が前の便が通過しても消えない
    [[sibling(-600, { live: true, predicted: now - 60 })], false],
  ]) {
    siblings = rows;
    assert.equal(context.unconfirmedDeparture(bus, now), !dropped,
      `後続便${rows.length}件・消える=${dropped}`);
  }
  // 車両位置が停留所より先を示す次の便でも消える（対象便自身は未通過）
  siblings = [sibling(2700)];
  context.vehiclePassedStop = other => other === siblings[0];
  assert.equal(context.unconfirmedDeparture(bus, now), false);
  context.vehiclePassedStop = () => passed;
  // 描画でも消える（次の便が通過済みのケース）
  siblings = [sibling(2700, { live: true, predicted: now - 60 })];
  nodes.clear();
  context.appendStopCard(element(), "駅", now, true);
  assert.equal(nodes.has("time"), false);
  siblings = [];
}

// 描画・共有の依存関数を用意しなくても、停車順が無ければ手前で戻る。
assert.doesNotThrow(() => context.updateDetails());
assert.equal(context.shareInfoFor(bus), undefined);

// 定刻経過3件。実況更新で先頭が入れ替わっても読み上げと画面が一致する。
{
  now = scheduled;
  passed = false;
  const rows = [-900, -600, -300, 120, 240].map((offset, index) => ({
    ...bus, index, scheduled: now + offset, predicted: now + offset, live: false, head: index,
  }));
  const list = element();
  list.replaceChildren = () => { list.children = []; };
  let spoken;
  Object.assign(context, {
    simpleView: "departures", simpleMode: true, simpleVoiceRequest: 0, simpleVoiceFailures: 0,
    data: { heads: ["A", "B", "港", "駅", "城"] }, realtime: { alerts: [] },
    $: id => id === "simple-buses" ? list : element(),
    matchingBuses: () => ({ matches: rows, all: rows, midnight: 0 }),
    ensureStopDepartures() {}, ensureTripMap() {}, tripMap: { 3: [["a"]] },
    refreshRealtime() { Object.assign(rows[2], { live: true, predicted: now + 60, delay: 360 }); },
    speakSimpleText(text) { spoken = text; }, speechDelayText: String, speechTimeText: String,
    dayPrefixOf: () => "", speechCountdownText: String,
  });
  vm.runInContext(fn(simple, "simpleNextSpeech") + "\nasync " + fn(simple, "simpleVoiceSituation"), context);
  assert.equal(context.renderSimpleDepartures(), rows[3]);
  assert.equal(list.children.at(-1).children.length, 4);
  await context.simpleVoiceSituation(false);
  assert.equal(list.children[0].children[2].textContent, "港行き");
  assert.match(spoken, /次の便は港行き、36060発/);
  assert.equal(context.simpleDepartureBoard({ matches: rows.slice(0, 2), all: rows }, now).upcoming[0], rows[2]);
}
console.log("test-departure-visibility: OK");
