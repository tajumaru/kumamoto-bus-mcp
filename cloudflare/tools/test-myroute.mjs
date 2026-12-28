import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [home, departures, places, realtime, route, core] = await Promise.all(
  ["home", "departures", "places", "realtime", "route", "core"]
    .map(name => readFile(new URL(`../public/js/${name}.js`, import.meta.url), "utf8")),
);
const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
assert.match(html, /<button type="button" id="my-route-clear"[^>]* hidden>消す<\/button>/);
assert.match(html, /<form id="my-route-form" hidden>\s*<div id="my-route-search">/);

function fn(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, name);
  return source.slice(start, source.indexOf("\n}\n", start) + 2);
}

const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
assert.match(css, /:has\(#my-route-view:not\(\[hidden\]\)\)[^{]*\{ padding-bottom: var\(--bottom-bar-space\);/);
assert.doesNotMatch(css, /my-route-form-open/);
assert.match(css, /#my-route-search-results button\s*\{[^}]*width: 100%;[^}]*min-height: 48px;/);
assert.match(html, /<main id="my-route-view" aria-labelledby="my-route-title" hidden>\s*<div class="my-route-head">\s*<h2 id="my-route-title" tabindex="-1">いつものバスを登録する<\/h2>\s*<button type="button" id="my-route-cancel">キャンセル<\/button>\s*<\/div>\s*<form id="my-route-form"/);

let focused;
class Node extends EventTarget {
  constructor(text = "") {
    super();
    this.textContent = text;
  }
  children = [];
  style = {};
  prepend(child) {
    child.parentNode = this;
    this.children.unshift(child);
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
    this.parentNode = null;
  }
  hidden = false;
  classes = new Set();
  classList = {
    add: name => this.classes.add(name),
    contains: name => this.classes.has(name),
    toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name),
  };
  append(...children) {
    for (const child of children) if (child instanceof Node) child.parentNode = this;
    this.children.push(...children);
  }
  replaceChildren(...children) { this.children = children; }
  attributes = {};
  setAttribute(name, value) { this.attributes[name] = String(value); }
  get firstElementChild() { return this.children.find(child => child instanceof Node); }
  get lastElementChild() { return this.children.at(-1); }
  focus() { focused = this; }
  blur() { focused = null; }
  scrollIntoView(options) { this.scrollOptions = options; }
  click() {
    const event = new Event("click");
    for (let node = this; node; node = node.parentNode) {
      node.dispatchEvent(event);
      if (event.cancelBubble) break;
    }
  }
}

const ids = new Map();
const $ = id => {
  if (!ids.has(id)) ids.set(id, new Node());
  return ids.get(id);
};
const element = (_tag, text) => new Node(text);
const button = (text, action) => {
  const node = new Node(text);
  node.addEventListener("click", action);
  return node;
};
const storage = new Map([["favorites", JSON.stringify(["A", { t: "line", sid: "a", rid: 0, hid: 0 }])]]);
const localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
};

let now = Date.parse("2026-12-13T11:08:00Z") / 1000;
const FakeDate = class extends Date { static now() { return now * 1000; } };
const stops = [{ id: "a", name: "A" }, { id: "b", name: "B" }, { id: "c", name: "C" }];
const data = {
  stops, routes: ["R"], heads: ["桜町", "県庁"],
  groups: [{ start: "20261213", end: "20261213", mask: "1111111", add: [], rem: [] },
    { start: "20261214", end: "20261218", mask: "1111100", add: [], rem: [] }],
  trips: [
    [[0, 1214], [1, 1234]],
    [[0, 1219], [1, 1229]],
    [[1, 1218], [0, 1228]],
    [[0, 1211], [2, 1219]], // 別の行き先
    [[0, 1207], [1, 1217]], // 定刻は過ぎたが遅れて来る
    [[0, 1212], [1, 1222, 1]], // 降車できない
    [[0, 1215], [1, 1235]],
    [[0, 450], [1, 475]],
    [[1, 450], [2, 475]], // B → C は平日のみ
  ],
  times: {
    a: { 1: [[1215, 0, 0, 6], [450, 0, 0, 7]], 0: [[1214, 0, 0, 0], [1219, 0, 0, 1], [1211, 0, 0, 3], [1207, 0, 0, 4], [1212, 0, 0, 5]] },
    b: { 1: [[450, 0, 0, 8]], 0: [[1218, 0, 0, 2]] },
    c: {},
  },
};

const openDetails = [];
const create = new Function("$", "element", "button", "localStorage", "data", "Date", "openMyRouteDetails", `
  const jst = 9 * 3600, daySeconds = 86400;
  const jpHolidays = new Set();
  const fullLoaded = true, fullLoadFailed = false;
  const stopsByName = new Map(data.stops.map(stop => [stop.name, [stop.id]]));
  const stopsById = new Map(data.stops.map(stop => [stop.id, stop]));
  const routeInfoReady = true;
  const ensureStopDepartures = () => window.pending;
  const refreshRealtime = () => {};
  const vehiclePassedStop = () => false;
  const predictionsLive = () => true;
  const timeText = seconds => new Date((seconds + jst) * 1000).toISOString().slice(11, 16);
  const dayPrefixOf = () => "";
  const listItem = (box, child) => box.append(child);
  const appendStopCard = (box, name) => box.append(element("article", name));
  const renderUsual = () => renderFavoritesView();
  const stopSearch = data.stops.map(stop => ({ stop, search: stop.name, nameKey: stop.name, yomiKey: "" }));
  const normalize = text => text.trim();
  const document = { body: $("body") };
  const window = { scrollTo() {}, scrollY: 0, stopSearch };
  let homeScrollTop, selection;
  const leaveReturnView = () => {};
  ${fn(core, "showHomeView")}
  ${fn(core, "openBottomView")}
  const simpleMode = false;
  const lockBodyScroll = () => {};
  const unlockBodyScroll = () => {};
  ${core.slice(core.indexOf("let pendingMyRouteExit"))}
  const selectBottomTab = tab => { window.selectedTab = tab; };
  const tripMap = [[["t0"]], [], [], [], [["t4"]]];
  const realtime = { trips: {} };
  let placeFavorites = [{ name: "熊本城", lat: 32.8, lon: 130.7 }];
  ${home.slice(0, home.indexOf("function toggleFavorite("))}
  ${home.slice(home.indexOf("const favOrderKey"), home.indexOf("function removeUsual("))}
  ${fn(home, "countdownText")}
  ${["serviceDay", "runsOn", "currentTrip", "eventPosition", "estimate",
    "unconfirmedDeparture", "departurePassedEvidence", "nextDeparturePassed",
    "busesAtStop", "delayText"].map(name => fn(departures, name)).join("\n")}
  ${departures.match(/^const UNCONFIRMED_DEPARTURE_WINDOW_SEC = .*;$/m)[0]}
  ${realtime.match(/^const RT_PASSED_SETTLE_SEC = .*;$/m)[0]}
  ${fn(realtime, "recentRtDeparture")}
  ${fn(places, "renderPlaceFavorites")}
  ${fn(route, "myRouteGuideSub")}
  return {
    window, myRouteGuideSub, renderFavoritesView, renderPlaceFavorites, loadFavorites, myRouteRealtimeBuses, realtime,
    orderedFavoriteCards, myRouteFavorites, showHomeView, openBottomView, stopsByName,
  };
`);
const app = create($, element, button, localStorage, data, FakeDate, (...args) => openDetails.push(args));
$("my-route-view").hidden = true;
$("my-route-confirm").hidden = true;
app.renderPlaceFavorites();
app.renderFavoritesView();

for (const close of [
  () => $("my-route-cancel").click(),
  () => app.showHomeView(),
  () => app.openBottomView("settings-view", "bottom-settings-button", "settings-title"),
]) {
  app.openBottomView("favorites-view", "bottom-favorites", "favorites-title");
  $("my-route-add").click();
  assert.equal($("my-route-view").hidden, false);
  assert.equal($("favorites-view").hidden, true);
  assert.equal($("my-route-form").hidden, false);
  assert.equal(app.window.selectedTab, $("bottom-favorites"));
  assert.equal(focused, $("my-route-query"));
  $("my-route-query").value = "保田窪";
  close();
  assert.equal($("my-route-view").hidden, true);
  assert.equal($("my-route-query").value, "");
  assert.equal($("my-route-form").hidden, true);
}
app.openBottomView("favorites-view", "bottom-favorites", "favorites-title");

{
  const query = $("my-route-query");
  const results = $("my-route-search-results");
  const type = value => {
    query.value = value;
    query.dispatchEvent(new Event("input"));
  };
  $("my-route-add").click();
  assert.match(html.split('id="my-route-search"')[1].split("<ul")[0], /検索/);
  const clear = $("my-route-clear");
  assert.equal(clear.hidden, true);
  const entries = app.window.stopSearch;
  const initial = entries.length;
  const add = (name, yomiKey = "", district) => entries.push({ stop: { name, district }, nameKey: name, yomiKey });
  add("上保田窪");
  add("保田窪入口（東）");
  add("保田窪一丁目");
  add("保田窪入口（西）");
  for (let i = 2; i <= 5; i++) add("保田窪" + i);
  add("保田窪5");
  type("保田窪");
  assert.equal($("my-route-more").textContent, "");
  assert.equal(results.lastElementChild.textContent, "上保田窪");
  add("保田窪");
  type("保田窪");
  assert.equal(results.children.length, 8);
  assert.deepEqual(results.children.slice(0, 4).map(el => el.textContent),
    ["保田窪", "保田窪入口", "保田窪入口", "保田窪一丁目"]);
  assert.equal(results.children[2].firstElementChild.textContent, "（西）");
  assert.equal($("my-route-more").textContent, "先頭8件を表示中。続きを入力すると絞れます");
  add("甲", "かかか", "東区");
  add("甲", "かか", "西区");
  add("乙", "あか");
  add("丙", "か");
  type("か");
  assert.deepEqual(results.children.map(el => el.textContent), ["丙", "甲", "乙"]);
  assert.equal(results.children[1].firstElementChild.textContent, " 東区・西区");
  assert.equal(clear.hidden, false);
  results.querySelector = () => results.firstElementChild;
  $("my-route-form").dispatchEvent(new Event("submit"));
  assert.equal(focused, results.firstElementChild);
  assert.equal(focused.scrollOptions.block, "nearest");
  assert.equal(results.children.length, 3);
  clear.click();
  assert.equal(query.value, "");
  assert.equal(focused, query);
  assert.equal(results.children.length, 0);
  assert.equal(clear.hidden, true);
  entries.length = initial;
  type("A");
  assert.equal(results.firstElementChild.textContent, "A");
  $("my-route-cancel").click();
  assert.equal($("favorites-view").hidden, false);
  assert.equal(focused, $("my-route-add"));

  assert.equal($("my-route-confirm").hidden, true);

  let finish;
  app.window.pending = new Promise(resolve => { finish = resolve; });
  $("my-route-add").click();
  type("A");
  results.firstElementChild.click();
  type("B");
  assert.match(results.children[0], /読み込んでいます/);
  type("C");
  finish(true);
  await app.window.pending;
  delete app.window.pending;
  assert.equal(results.firstElementChild.textContent, "C");
  const confirm = $("my-route-confirm");
  const candidate = results.firstElementChild;
  for (const id of ["my-route-cancel", "bottom-favorites", "bottom-create", "bottom-return", "bottom-settings-button", "bottom-home"]) {
    $(id).click();
    assert.equal(confirm.hidden, false, id);
    assert.equal(focused, $("my-route-continue"));
    assert.equal($("my-route-view").hidden, false);
    assert.equal(app.window.selectedTab, $("bottom-favorites"));
    $("my-route-continue").click();
    assert.equal(confirm.hidden, true);
    assert.equal(query.value, "C");
    assert.equal(results.firstElementChild, candidate);
  }
  $("my-route-cancel").click();
  $("my-route-discard").click();
  assert.equal(confirm.hidden, true);
  assert.equal(query.value, "");
  assert.equal($("favorites-view").hidden, false);
  assert.equal(focused, $("my-route-add"));


  $("my-route-add").click();
  type("C");
  results.firstElementChild.click();
  type("A"); // A → C はあるが、C → A はない
  assert.equal(results.children[0], "該当するバス停が見つかりませんでした。");
  $("bottom-home").click();
  assert.equal($("home-view").hidden, true);
  $("my-route-discard").click();
  assert.equal($("home-view").hidden, false);
  assert.equal(app.window.selectedTab, $("bottom-home"));
  $("bottom-favorites").click();

  $("my-route-add").click();
  type("A");
  const first = results.firstElementChild;
  let focusedBeforeRemoval = false;
  query.focus = () => { focusedBeforeRemoval = results.firstElementChild === first; };
  first.click();
  delete query.focus;
  assert.equal(focusedBeforeRemoval, true);
  assert.equal(query.value, "");
  assert.equal(results.children.length, 0);
  type("B");
  assert.equal(results.firstElementChild.textContent, "B");
  $("my-route-cancel").click();
  $("my-route-discard").click();
}

function register(from, to, choose) {
  $("my-route-add").click();
  for (const name of [from, to]) {
    const query = $("my-route-query");
    for (const value of [name + "X", "", name]) {
      query.value = value;
      query.dispatchEvent(new Event("input"));
      const results = $("my-route-search-results").children;
      if (!value) assert.equal(results.length, 0);
      else if (value === name) assert.equal(results[0].textContent, name);
      else assert.equal(results[0], "該当するバス停が見つかりませんでした。");
    }
    $("my-route-search-results").children[0].click();
  }
  if (choose) choose();
  $("my-route-save").click();
  assert.equal($("my-route-confirm").hidden, true);
  assert.equal($("my-route-view").hidden, true);
  assert.equal($("favorites-view").hidden, false);
  assert.equal($("my-route-form").hidden, true);
  assert.equal($("my-route-add").hidden, false);
}

register("A", "B", () => {
  $("my-route-minutes").children[0].click();
  $("my-route-no-time").click();
});

assert.deepEqual(app.loadFavorites(), ["A", { t: "line", sid: "a", rid: 0, hid: 0 },
  { t: "my-route", from: "A", to: "B" }]);
const routeCards = () => $("my-route-cards").children;
const card = routeCards()[0];
const [title, times, actions] = card.children;
assert.equal(title.textContent, "A → B");
assert.deepEqual(times.children[0].children.map(node => node.textContent), ["あと 6 分", "20:14 発"]);
assert.equal(times.children[1].textContent, "その次 20:19 発");
assert.deepEqual(app.myRouteRealtimeBuses(now).map(bus => bus.index), [0, 1, 4]);

app.realtime.trips.t0 = { date: "20261213", delay: 120 };
app.realtime.trips.t4 = { date: "20261213", delay: 240 };
app.renderFavoritesView();
assert.deepEqual(times.children[0].children.map(node => node.textContent), ["あと 3 分", "20:11 発（4分遅れ）"]);
assert.equal(times.children[1].textContent, "その次 20:16 発");
app.stopsByName.delete("B");
card.click();
assert.equal(openDetails.length, 0);
app.stopsByName.set("B", ["b"]);
card.click();
assert.equal(openDetails.at(-1)[2].bus.index, 4);
assert.equal(openDetails.at(-1)[2].alightPosition, 1);

actions.children[0].click();
assert.equal(openDetails.length, 1);
assert.equal(title.textContent, "B → A");
assert.equal(times.children[0].children[1].textContent, "20:18 発");
assert.equal(app.loadFavorites().at(-1).from, "A");
actions.children[0].click();
assert.equal(title.textContent, "A → B");

register("B", "C");
assert.deepEqual(routeCards()[1].scrollOptions, { block: "center" });
assert.equal(routeCards()[1].children[1].children[0].textContent, "本日の残りの便はありません。");
$("my-route-edit").click();
routeCards()[1].click();
routeCards()[1].children[3].children[0].click();
assert.equal(openDetails.length, 1);
assert.equal(routeCards()[0].children[0].textContent, "B → C");
const saveItem = localStorage.setItem;
localStorage.setItem = () => { throw new Error("保存失敗"); };
routeCards()[0].children[3].children[2].click();
assert.match($("favorites-edit-status").textContent, /保存できません/);
assert.equal(routeCards().length, 2);
localStorage.setItem = saveItem;
routeCards()[0].children[3].children[2].click();
assert.equal(routeCards().length, 1);
assert.equal($("favorites-edit-status").textContent, "");
assert.equal(app.loadFavorites().length, 3);
assert.deepEqual(app.orderedFavoriteCards().map(card => card.kind), ["stop", "line"]);
assert.equal($("favorites-stops").children[0].textContent, "A");
assert.equal($("place-favs").children[1].textContent, "熊本城");
$("my-route-edit").click();
data.routes.push("K4-3：県庁");
data.trips.push([[0, 425], [1, 455]], [[0, 1215], [1, 1240]]);
data.times.a[1].push([425, 1, 1, 9], [1215, 1, 1, 10]);
register("A", "B", () => {
  const minutes = $("my-route-minutes");
  const choices = () => minutes.children.map(node => node.textContent);
  assert.deepEqual(choices(), ["15"]);
  $("my-route-hours").children[0].click();
  assert.equal($("my-route-hour").textContent, "7");
  assert.deepEqual(choices(), ["05", "30"]);
  minutes.children[0].click();
  assert.equal(minutes.children[0].attributes["aria-pressed"], "true");
  assert.equal($("my-route-selection").textContent, "7:05　K4-3　県庁行き");
  $("my-route-no-time").click();
  assert.equal(minutes.children[0].attributes["aria-pressed"], "false");
  $("my-route-hours").children[1].click();
  minutes.children[0].click();
  const rides = $("my-route-rides").children;
  assert.deepEqual(rides.map(node => node.textContent), ["20:15　R　桜町行き", "20:15　K4-3　県庁行き"]);
  assert.equal($("my-route-save").disabled, true);
  rides[1].click();
  assert.equal($("my-route-save").disabled, false);
  assert.equal($("my-route-selection").textContent, "20:15　K4-3　県庁行き");
  $("my-route-hours").children[1].click();
  assert.match($("my-route-selection").textContent, /20:15/);
  $("my-route-hours").children[0].click();
  assert.match($("my-route-selection").textContent, /20:15/);
});
assert.deepEqual(app.loadFavorites().at(-1), {
  t: "my-route", from: "A", to: "B", minute: 1215, routeHint: "K4-3：県庁",
});
data.routes.pop();
data.trips.splice(9);
data.times.a[1].splice(2);
assert.deepEqual(actions.children.map(node => node.textContent), ["⇅ 帰りを見る"]);
assert.equal(routeCards()[1].children.length, 2);
let timedCard = routeCards()[1];
let timedTitle = timedCard.children[0];
const timed = () => routeCards()[1].children.at(-1);
assert.equal(timed().children[0].textContent, "いつもの便");
// 日曜は定刻20:14が最寄り。実況では2分遅れ。
assert.deepEqual(timed().children[1].children.map(node => node.textContent),
  ["あと 8 分", "20:14 発（2分遅れ）"]);
assert.equal(timed().children[2].textContent, "次のバス 20:19 発");
assert.equal(timed().children[2].children.length, 0);
data.routes[0] = "K4-3：桜町→県庁";
data.routes.push("L6-3/T2-1：小島→県庁");
const followingRow = data.times.a[0][1];
followingRow[1] = 1;
app.renderFavoritesView();
assert.equal(timedCard.children[0].children[0].textContent, "K4-3");
assert.equal(timedCard.children[1], timedTitle);
assert.equal(timed().children[1].children.length, 2);
assert.equal(timed().children[2].children[0].textContent, "L6-3/T2-1");
const guide = app.myRouteGuideSub("L6-3/T2-1 ／ 県庁行き に乗ります", 1);
assert.equal(guide.children[0].textContent, "L6-3/T2-1");
assert.equal(guide.children[1], " 県庁行き に乗ります");
data.routes[0] = "桜町K4-3：県庁";
app.renderFavoritesView();
assert.equal(timed().children[1].children.length, 2);
assert.equal(timedCard.children[0], timedTitle);
followingRow[1] = 0;
data.routes[0] = "R";
data.routes.pop();
const entry = app.myRouteFavorites().find(card => card.entry.minute === 1215).entry;
for (const [nearest, direction] of [[1207, -1], [1219, 1]]) {
  entry.minute = nearest + direction * 60;
  app.renderFavoritesView();
  assert.equal(timed().children[0].textContent, "いつもの便");
  entry.minute = nearest + direction * 61;
  app.renderFavoritesView();
  assert.equal(timed().children[0].textContent, "今日はいつもの便はありません");
  assert.equal(timed().children[1].children[1].textContent, "20:11 発（4分遅れ）");
  assert.equal(timed().children[2].textContent, "その次 20:16 発");
}
entry.minute = 1215;
app.renderFavoritesView();
timedCard = routeCards()[1];
timedTitle = timedCard.children[0];
data.routes[0] = "K4-3：桜町→県庁";
now += 9 * 60;
app.renderFavoritesView();
assert.equal(timed().children[0].textContent, "今日のいつもの便は出ました");
assert.equal(timed().children[1].textContent, "次のバス 20:19 発");
assert.equal(timedCard.children[0], timedTitle);
assert.equal(timed().children[1].children[0].textContent, "K4-3");
assert.ok(timedCard.classList.contains("is-departed"));
assert.ok(!timedCard.classList.contains("is-clickable"));
assert.equal(timedTitle.tabIndex, -1);
const enter = () => timedTitle.dispatchEvent(Object.assign(new Event("keydown"), { key: "Enter" }));
const before = openDetails.length;
timedCard.click();
enter();
assert.equal(openDetails.length, before);
delete app.realtime.trips.t0;
app.renderFavoritesView();
assert.equal(timed().children[0].textContent, "定刻経過・現在位置不明");
assert.equal(timed().children[1].textContent, "次のバス 20:19 発");
app.realtime.trips.t0 = { date: "20261213", delay: 120 };
now -= 9 * 60;
app.renderFavoritesView();
assert.ok(!timedCard.classList.contains("is-departed"));
assert.ok(timedCard.classList.contains("is-clickable"));
assert.equal(timedTitle.tabIndex, 0);
assert.equal(timedCard.children[0].children[0].textContent, "K4-3");
timedCard.click();
enter();
assert.equal(openDetails.length, before + 2);
console.log("test-myroute: ok");
