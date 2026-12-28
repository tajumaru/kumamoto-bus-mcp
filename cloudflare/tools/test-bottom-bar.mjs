import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { sliceFunction } from "./source-slice.mjs";

const [startup, html, css, core, route, simple, home, places] = await Promise.all(
  ["js/startup.js", "index.html", "style.css", "js/core.js", "js/route.js", "js/simple.js", "js/home.js", "js/places.js"]
    .map(file => readFile(new URL(`../public/${file}`, import.meta.url), "utf8")),
);
const visualBottomOffset = runInNewContext(`(${sliceFunction(startup, "visualBottomOffset")})`);
assert.equal(visualBottomOffset(812, 0, 812), 0, "通常時");
assert.equal(visualBottomOffset(481, 0, 812), -331, "キーボード表示中");
assert.equal(visualBottomOffset(812, 331, 812), 331, "入力後に上端のずれが残る");
for (const delta of [-1, -0.5, 0.5, 1]) {
  assert.equal(visualBottomOffset(612 + delta, 200, 812), Math.abs(delta) < 1 ? 0 : delta);
}

const settings = html.match(/<main id="settings-view"[^>]*>([\s\S]*?)<\/main>/)?.[1];
assert.match(settings, /<a href="\/support" id="settings-support" target="_blank" rel="noopener"><svg[^>]*>.*<\/svg>サポート・連絡先<\/a>\s*<\/section>/);
assert.match(settings, /<a href="\/gallery" id="settings-gallery"><svg[^>]*>.*<\/svg>のるくまギャラリー<\/a>\s*<\/section>\s*$/);
assert.equal(html.match(/href="\/support"/g)?.length, 1);
const bar = html.match(/<nav id="bottom-bar"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
assert.ok(bar);
const items = [...bar.matchAll(/<button[^>]* id="([^"]+)"([^>]*)>\s*<svg[^>]*>[\s\S]*?<\/svg>\s*<span>([^<]+)<\/span>/g)];
assert.deepEqual(items.map(([, id, , label]) => [id, label]), [
  ["bottom-home", "ホーム"],
  ["bottom-favorites", "お気に入り"],
  ["bottom-create", "送る"],
  ["bottom-return", "自宅に帰る"],
  ["bottom-qr", "QR読み込み"],
  ["bottom-settings-button", "設定"],
]);
const slimRule = css.match(/[^{}]*body:has\(#favorites-view:not\(\[hidden\]\)\) > header[^{]*\{\s*display: none;/)?.[0];
assert.ok(slimRule);
for (const view of ["duty", "settings", "create", "my-route"]) {
  assert.ok(slimRule.includes(`body:not(.simple-mode):has(#${view}-view:not([hidden])) > header`),
    `${view} を開いたときだけ帯の下を隠す`);
}
assert.match(css, /#home-view\.gohome > #departures\s*\{\s*display: none;/,
  "帰宅中は前の停留所が再描画されても発車一覧を隠す");
const returnHeader = "body:not(.simple-mode):has(#home-view.gohome:not([hidden])) > header";
assert.match(css, /#home-view\.gohome \.route-head,\s*#home-view\.gohome \.route-head ~ \.route-step\s*\{\s*display: none;/,
  "自宅に帰る時だけ検索の見出しと手順1を隠す");
assert.ok(slimRule.includes(returnHeader), "自宅に帰る画面では帯の下を隠す");
const returnFooter = "body:has(#home-view.gohome:not([hidden])) footer";
const returnRoad = "body:has(#home-view.gohome:not([hidden])) .road";
assert.ok(slimRule.includes(returnFooter), "自宅に帰る画面ではフッターを隠す");
assert.ok(slimRule.includes(returnRoad), "自宅に帰る画面では道路の帯を隠す");
assert.doesNotMatch(slimRule.replace(returnHeader, "").replace(returnFooter, "").replace(returnRoad, ""), /#home-view/, "ホームでは帯の下も表示する");
assert.match(css, /#bottom-bar\s*\{[^}]*position: fixed/);
assert.match(css, /#bottom-bar\s*\{[^}]*--bottom-bar-gap: calc\(\.75rem \+ env\(safe-area-inset-bottom, 0px\)\);[^}]*bottom: var\(--bottom-bar-gap\);/);
assert.ok(!/#bottom-bar::after/.test(css), "バーの下の帯は置かない（浮いたバーの形に戻す）");
assert.ok(css.includes("body.simple-mode #bottom-bar { grid-template-columns: repeat(4,"));
assert.ok(css.includes("#bottom-bar :is(#bottom-favorites, #bottom-create) { display: none; }"));
assert.ok(css.includes("padding-bottom: var(--bottom-bar-space)"));

const favoritesView = html.match(/<main id="favorites-view" aria-labelledby="favorites-title" hidden>([\s\S]*?)<\/main>/)?.[1];
assert.ok(favoritesView);
assert.match(favoritesView, /<h2 id="favorites-title" tabindex="-1">お気に入り<\/h2>/);
const emptyMessage = favoritesView.match(/<p id="bottom-favorites-status"[^>]*>([^<]*)<\/p>/)?.[1];
assert.equal(emptyMessage, "");
assert.equal([...html.matchAll(/id="place-favs"/g)].length, 1);
assert.match(css, /#bottom-bar button\[aria-current="true"\][^{]*\{[^}]*color:/);

class Control extends EventTarget {
  attributes = new Map();
  scrolls = 0;
  focused = false;
  hidden = true;
  children = [];
  classList = new Set();
  constructor() {
    super();
    this.classList.remove = name => this.classList.delete(name);
  }
  append(child) {
    if (child.parentNode) {
      child.parentNode.children = child.parentNode.children.filter(item => item !== child);
    }
    child.parentNode = this;
    this.children.push(child);
  }
  value = "";
  get childNodes() { return this.children; }
  replaceChildren(...children) { this.children = children; }
  click() { this.dispatchEvent(new Event("click")); }
  focus() { this.focused = true; }
  getAttribute(name) { return this.attributes.get(name); }
  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); }
  scrollIntoView() { this.scrolls++; }
}

const ids = [...items.map(([, id]) => id), "itinerary", "itin-detail", "itinerary-back",
  "route-results", "stop-query", "stop-results", "place-favs", "bottom-favorites-status",
  "home-view", "home-place-favs", "my-route-view", "my-route-title", "favorites-view", "favorites-title", "place-query", "settings-view", "settings-title", "settings-home-title", "duty-view", "duty-title", "create-view", "create-title",
  "delay-record-view", "family-step1", "family-step2", "home-place-modal", "route-panel", "bottom-bar"];
ids.push("places", "nearby", "nearby-heading", "place-status", "place-actions", "route-reset",
  "route-origin-query", "route-origin-results", "route-origin-label", "route-origin-status",
  "route-origin-selected", "route-origin-form", "arrive-by-time", "time-day-today", "time-day-tomorrow");
ids.push("pickup-view", "pickup-title", "send-menu", "send-family", "pickup-search", "pickup-result");
const elements = new Map(ids.map(id => [id, new Control()]));
const $ = id => elements.get(id);
$("my-route-view").hidden = true;
$("delay-record-view").hidden = true;
$("home-view").hidden = false;
$("home-place-favs").append($("place-favs"));
$("bottom-favorites-status").textContent = emptyMessage;
for (const [, id, attrs] of items) {
  for (const [, name, value] of attrs.matchAll(/(aria-[a-z]+)="([^"]+)"/g)) $(id).setAttribute(name, value);
}
$("bottom-bar").querySelectorAll = () => [...elements.values()].filter(el => el.attributes.has("aria-current"));
const toggles = new Map(["font", "romaji"].map(key => [
  `[data-${key}-toggle]`, [...html.matchAll(new RegExp(`<button[^>]+data-${key}-toggle\\b`, "g"))].map(() => new Control()),
]));
for (const controls of toggles.values()) {
  for (const control of controls) {
    const state = {};
    control.querySelector = selector => selector === ".display-state" ? state : null;
  }
}
const dataset = { font: "large", romaji: "on" };
const document = { body: { classList: { contains: () => false } }, documentElement: { dataset }, querySelectorAll: selector => toggles.get(selector) };
const saved = new Map();
const localStorage = { setItem: (key, value) => saved.set(key, value) };
const scrolls = [];
let romajiPaints = 0;
const window = { scrollY: 0, scrollTo: ({ top }) => { scrolls.push(top); window.scrollY = top; } };
let homePlace = null;
const returnCalls = [];
let familyReset = 0;
let scrollLocks = 0;
const backHandler = route.match(/^\$\("itinerary-back"\)\?\.addEventListener\("click", \(\) => \{[\s\S]*?^\}\);/m)?.[0];
assert.ok(backHandler);
const familyWiring = "function closePickup() {}\n" + simple.slice(simple.indexOf("function openFamilyModal()"), simple.indexOf('$("family-form").addEventListener'));
const returnWiring = home.slice(home.indexOf("async function returnHome("), home.indexOf('$("settings-home-edit")?.addEventListener'));
const favoritesRender = places.slice(places.indexOf("function renderPlaceFavorites()"), places.indexOf("// 場所を選んだ時だけ"));
const placeCalls = [];
const renderFavorites = new Function("$", "document", "window", "localStorage", "renderUsual", "paintHomeSettings",
  "resetFamilyForm", "lockBodyScroll", "loadHomePlace", "recordNearby", "element", "button", `
  const simpleCalls = [];
  const loadReturnKeepPlan = () => ({});
  const applySimpleMode = (...args) => simpleCalls.push(args);
  let simpleMode = false;
  const lastStopSearch = null, selection = null, activeBus = null, currentItinerary = null, data = {};
  ${core.slice(core.indexOf('const fontKey = "kumamoto-bus-font";'))}
  ${backHandler}
  ${familyWiring}
  let routeDestination = null, routeOrigin = null, routeRenderGeneration = 0;
  const clearStatusError = () => {};
  const placeRequest = null, timeText = () => "09:00";
  let arriving = false;
  const arriveBySelected = () => arriving;
  const tomorrowSelected = () => $("time-day-tomorrow").getAttribute("aria-pressed") === "true";
  const updatePlaceFavoriteToggle = () => $("place-actions").hidden = !routeDestination;
  const renderRouteResults = () => $("route-results").replaceChildren(...(routeDestination ? [routeDestination.place.label] : []));
  const setTimeMode = value => { arriving = value; renderRouteResults(); };
  function showNearby(place, options = {}) {
    recordNearby(...arguments);
    routeDestination = { place, ...options };
    routeOrigin = { name: "熊本駅" };
    $("route-panel").hidden = false;
    updatePlaceFavoriteToggle();
    renderRouteResults();
  }
  ${route.slice(route.indexOf("let routeTimeChanged"), route.indexOf("function openMyRouteDetails"))}
  ${returnWiring}
  ${favoritesRender}
  let placeFavorites;
  return entries => {
    if (entries === "arrival") {
      $("arrive-by-time").value = "18:30";
      routeTimeChanged = true;
      setTimeMode(true);
      return arriveBySelected;
    }
    if (entries === "clear") return resetRouteSearch();
    if (entries === "manual" || entries === "new") return showNearby({ label: entries === "manual" ? "熊本城" : "熊本駅" });
    if (entries === "simple") { simpleMode = true; return simpleCalls; }
    placeFavorites = entries;
    renderPlaceFavorites();
  };
`)($, document, window, localStorage, () => romajiPaints++, () => {},
  () => familyReset++, () => scrollLocks++, async () => homePlace, (...args) => args.length === 2 ? returnCalls.push(args) : placeCalls.push(args[0]),
  () => new Control(), (_label, onClick) => {
    const chip = new Control();
    chip.addEventListener("click", onClick);
    return chip;
  });

const result = {};
$("route-results").firstChild = result;
for (const id of ["itinerary", "itin-detail"]) $(id).hidden = false;
$("bottom-home").click();
assert.ok($("itinerary").hidden && $("itin-detail").hidden);
assert.equal($("route-results").scrolls, 1);
assert.deepEqual(scrolls, []);
$("bottom-home").click();
assert.deepEqual(scrolls, [0]);

$("bottom-create").click();
assert.equal($("send-menu").hidden, false);
$("send-family").click();
assert.equal($("create-view").hidden, false);
assert.equal($("create-title").focused, true);
assert.equal($("home-view").hidden, true);
assert.equal($("family-step1").hidden, false);
assert.equal($("family-step2").hidden, true);
assert.equal(familyReset, 1);
assert.equal(scrollLocks, 0);
assert.equal($("bottom-create").attributes.get("aria-current"), "true");
$("bottom-home").click();
assert.equal($("create-view").hidden, true);
assert.deepEqual(scrolls.splice(1), [0, 0, 0]);
assert.equal($("home-view").hidden, false);

window.scrollY = 240;
$("stop-query").value = "熊本駅前";
$("stop-results").firstChild = result;
$("itin-detail").hidden = false;
$("itinerary").hidden = true;
$("bottom-settings-button").click();
assert.equal($("settings-view").hidden, false);
assert.equal($("home-view").hidden, true);
assert.equal($("settings-title").focused, true);
assert.equal($("bottom-settings-button").attributes.get("aria-current"), "true");
$("bottom-home").click();
assert.equal($("settings-view").hidden, true);
assert.equal($("home-view").hidden, false);
assert.equal($("bottom-home").attributes.get("aria-current"), "true");
assert.equal($("itin-detail").hidden, false);
assert.equal($("itinerary").hidden, true);
assert.equal($("stop-query").value, "熊本駅前");
assert.equal($("stop-results").firstChild, result);
assert.equal($("route-results").firstChild, result);
assert.equal($("route-results").scrolls, 1);
assert.deepEqual(scrolls, [0, 0, 240]);

window.scrollY = 365;
renderFavorites([]);
$("bottom-favorites").click();
assert.equal($("favorites-view").hidden, false);
assert.equal($("home-view").hidden, true);
assert.equal($("settings-view").hidden, true);
assert.equal($("favorites-title").focused, true);
assert.equal($("bottom-favorites").attributes.get("aria-current"), "true");
assert.equal($("bottom-home").attributes.has("aria-current"), false);
const favorites = $("place-favs");
assert.equal(favorites.parentNode, $("favorites-view"));
assert.equal(favorites.hidden, true);
assert.equal($("bottom-favorites-status").hidden, false);

const place = { name: "熊本城", lat: 32.8, lon: 130.7 };
renderFavorites([place]);
assert.equal(favorites.hidden, false);
assert.equal($("bottom-favorites-status").hidden, true);
const chip = favorites.children[1];
$("bottom-settings-button").click();
assert.equal($("favorites-view").hidden, true);
assert.equal($("settings-view").hidden, false);
$("bottom-favorites").click();
assert.equal($("favorites-view").hidden, false);
assert.equal($("settings-view").hidden, true);
$("bottom-home").click();
assert.equal($("favorites-view").hidden, true);
assert.equal($("home-view").hidden, false);
assert.equal($("bottom-home").attributes.get("aria-current"), "true");
assert.equal(window.scrollY, 365);
assert.equal(favorites.parentNode, $("home-place-favs"));
assert.equal(favorites.children[1], chip);
assert.equal($("itin-detail").hidden, false);
assert.equal($("itinerary").hidden, true);
assert.equal($("stop-query").value, "熊本駅前");
assert.equal($("stop-results").firstChild, result);
assert.equal($("route-results").firstChild, result);

$("bottom-favorites").click();
chip.click();
assert.equal($("favorites-view").hidden, true);
assert.equal($("home-view").hidden, false);
assert.equal($("bottom-home").attributes.get("aria-current"), "true");
assert.equal($("place-query").value, place.name);
assert.deepEqual(placeCalls, [{ ...place, display_name: place.name }]);
assert.equal($("route-panel").scrolls, 1);
renderFavorites([]);
$("bottom-favorites").click();
assert.equal($("bottom-favorites-status").hidden, false);
$("bottom-home").click();

$("itinerary").hidden = false;
$("itin-detail").hidden = true;
$("bottom-settings-button").click();
$("bottom-home").click();
assert.equal($("itinerary").hidden, false);
assert.equal($("itin-detail").hidden, true);

$("bottom-return").click();
await Promise.resolve();
assert.equal($("settings-view").hidden, false);
assert.equal($("settings-home-title").focused, true);
assert.equal($("bottom-settings-button").attributes.get("aria-current"), "true");
assert.equal($("home-place-modal").hidden, true);
assert.deepEqual(returnCalls, []);

renderFavorites("clear");
homePlace = { name: "自宅", lat: 32.8, lon: 130.7 };
$("bottom-return").click();
await Promise.resolve();
assert.equal($("settings-view").hidden, true);
assert.equal($("home-view").hidden, false);
assert.equal($("bottom-return").attributes.get("aria-current"), "true");
assert.ok($("home-view").classList.has("gohome"));
assert.deepEqual(returnCalls, [[{ label: "自宅", lat: 32.8, lon: 130.7 }, { privateHome: true }]]);
assert.equal($("route-panel").scrolls, 2);
assert.equal(romajiPaints, 0);

const isArrival = renderFavorites("arrival");
assert.deepEqual($("route-results").children, ["自宅"]);
$("bottom-home").click();
assert.equal($("route-panel").hidden, true);
assert.equal($("place-actions").hidden, true);
assert.deepEqual($("route-results").children, []);
assert.equal($("home-view").classList.has("gohome"), false, "通常検索に戻ると見出しと手順1を表示する");
assert.equal(isArrival(), false);
assert.equal($("arrive-by-time").value, "09:00");

// 帰る前の検索と、帰る画面で選び直した検索はどちらも残す。
renderFavorites("manual");
renderFavorites("arrival");
$("bottom-return").click();
await Promise.resolve();
$("bottom-home").click();
assert.deepEqual($("route-results").children, ["熊本城"]);
assert.equal(isArrival(), true);
assert.equal($("arrive-by-time").value, "18:30");
$("bottom-return").click();
await Promise.resolve();
renderFavorites("new");
$("bottom-home").click();
assert.deepEqual($("route-results").children, ["熊本駅"]);

for (const [key, on, off, active, inactive] of [
  ["font", "large", "normal", "大きい", "標準"],
  ["romaji", "on", "off", "オン", "オフ"],
]) {
  const controls = toggles.get(`[data-${key}-toggle]`);
  assert.equal(controls.length, 1);
  const check = (value, label, pressed) => {
    assert.equal(dataset[key], value);
    assert.equal(saved.get(`kumamoto-bus-${key}`), value);
    for (const control of controls) {
      assert.equal(control.querySelector(".display-state").textContent, label);
      assert.equal(control.attributes.get("aria-pressed"), pressed);
    }
  };
  check(on, active, "true");
  controls[0].click();
  check(off, inactive, "false");
  controls[0].click();
  check(on, active, "true");
}
assert.equal(romajiPaints, 2);
const simpleCalls = renderFavorites("simple");
$("bottom-return").click();
$("bottom-home").click();
assert.deepEqual(simpleCalls, [[true, false, "return"], [true, false]]);
console.log("下のメニュー・画面切り替え・モーダルと帰宅の接続・表示設定の同期 OK");
