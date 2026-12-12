import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [html, css, core, route, simple, home] = await Promise.all(
  ["index.html", "style.css", "js/core.js", "js/route.js", "js/simple.js", "js/home.js"]
    .map(file => readFile(new URL(`../public/${file}`, import.meta.url), "utf8")),
);
const bar = html.match(/<nav id="bottom-bar"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
assert.ok(bar);
const items = [...bar.matchAll(/<button[^>]* id="([^"]+)"([^>]*)>\s*<svg[^>]*>[\s\S]*?<\/svg>\s*<span>([^<]+)<\/span>/g)];
assert.deepEqual(items.map(([, id, , label]) => [id, label]), [
  ["bottom-home", "ホーム"],
  ["bottom-favorites", "お気に入り"],
  ["bottom-create", "行き先を作る"],
  ["bottom-return", "自宅に帰る"],
  ["bottom-settings-button", "設定"],
]);
assert.match(css, /#bottom-bar\s*\{[^}]*position: fixed/);
assert.match(css, /body\.simple-mode #bottom-bar\s*\{ display: none; \}/);
assert.match(css, /body:not\(\.simple-mode\)\s*\{[^}]*padding-bottom: var\(--bottom-bar-space\)/);

class Control extends EventTarget {
  attributes = new Map();
  scrolls = 0;
  focused = false;
  hidden = true;
  click() { this.dispatchEvent(new Event("click")); }
  focus() { this.focused = true; }
  getAttribute(name) { return this.attributes.get(name); }
  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); }
  scrollIntoView() { this.scrolls++; }
}

const ids = [...items.map(([, id]) => id), "itinerary", "itin-detail", "itinerary-back",
  "route-results", "stop-query", "stop-results", "place-favs", "bottom-favorites-status",
  "home-view", "settings-view", "settings-title", "settings-home-title", "family-modal",
  "family-step1", "family-step2", "home-place-modal", "route-panel", "bottom-bar"];
const elements = new Map(ids.map(id => [id, new Control()]));
const $ = id => elements.get(id);
$("home-view").hidden = false;
for (const [, id, attrs] of items) {
  for (const [, name, value] of attrs.matchAll(/(aria-[a-z]+)="([^"]+)"/g)) $(id).setAttribute(name, value);
}
$("bottom-bar").querySelectorAll = () => [...elements.values()].filter(el => el.attributes.has("aria-current"));
const toggles = new Map(["font", "romaji"].map(key => [
  `[data-${key}-toggle]`, [...html.matchAll(new RegExp(`<button[^>]+data-${key}-toggle\\b`, "g"))].map(() => new Control()),
]));
const dataset = { font: "large", romaji: "on" };
const document = { documentElement: { dataset }, querySelectorAll: selector => toggles.get(selector) };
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
const familyWiring = simple.slice(simple.indexOf("function openFamilyModal()"), simple.indexOf('$("family-close").addEventListener'));
const returnWiring = home.slice(home.indexOf("async function returnHome("), home.indexOf('$("settings-home-edit")?.addEventListener'));
new Function("$", "document", "window", "localStorage", "renderUsual", "paintHomeSettings",
  "resetFamilyForm", "lockBodyScroll", "loadHomePlace", "showNearby", `
  const lastStopSearch = null, selection = null, activeBus = null, data = {};
  ${core.slice(core.indexOf('const fontKey = "kumamoto-bus-font";'))}
  ${backHandler}
  ${familyWiring}
  ${returnWiring}
`)($, document, window, localStorage, () => romajiPaints++, () => {},
  () => familyReset++, () => scrollLocks++, async () => homePlace, (...args) => returnCalls.push(args));

const result = {};
$("route-results").firstChild = result;
for (const id of ["itinerary", "itin-detail"]) $(id).hidden = false;
$("bottom-home").click();
assert.ok($("itinerary").hidden && $("itin-detail").hidden);
assert.equal($("route-results").scrolls, 1);
assert.deepEqual(scrolls, []);
$("bottom-home").click();
assert.deepEqual(scrolls, [0]);

$("itinerary").hidden = false;
$("bottom-favorites").click();
assert.equal($("bottom-favorites-status").hidden, false);
assert.match($("bottom-favorites-status").textContent, /まだありません/);
assert.equal($("bottom-favorites-status").scrolls, 1);
$("place-favs").hidden = false;
$("bottom-favorites").click();
assert.equal($("bottom-favorites-status").hidden, true);
assert.equal($("place-favs").scrolls, 1);
assert.equal($("bottom-favorites").attributes.get("aria-current"), "true");

$("bottom-create").click();
assert.equal($("family-modal").hidden, false);
assert.equal($("family-step1").hidden, false);
assert.equal($("family-step2").hidden, true);
assert.equal(familyReset, 1);
assert.equal(scrollLocks, 1);
assert.equal($("bottom-create").attributes.has("aria-current"), false);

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

homePlace = { name: "自宅", lat: 32.8, lon: 130.7 };
$("bottom-return").click();
await Promise.resolve();
assert.equal($("settings-view").hidden, true);
assert.equal($("home-view").hidden, false);
assert.equal($("bottom-return").attributes.get("aria-current"), "true");
assert.deepEqual(returnCalls, [[{ label: "自宅", lat: 32.8, lon: 130.7 }, { privateHome: true }]]);
assert.equal($("route-panel").scrolls, 1);
assert.equal(romajiPaints, 0);

for (const [key, on, off, active, inactive] of [
  ["font", "large", "normal", "文字：大", "文字：標準"],
  ["romaji", "on", "off", "ローマ字：オン", "ローマ字：オフ"],
]) {
  const controls = toggles.get(`[data-${key}-toggle]`);
  assert.equal(controls.length, 1);
  const check = (value, label, pressed) => {
    assert.equal(dataset[key], value);
    assert.equal(saved.get(`kumamoto-bus-${key}`), value);
    for (const control of controls) {
      assert.equal(control.textContent, label);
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
console.log("下のメニュー・画面切り替え・モーダルと帰宅の接続・表示設定の同期 OK");
