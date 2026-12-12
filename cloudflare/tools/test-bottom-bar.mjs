import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [html, css, core, route] = await Promise.all(
  ["index.html", "style.css", "js/core.js", "js/route.js"]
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
  hidden = true;
  click() { this.dispatchEvent(new Event("click")); }
  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); }
  scrollIntoView() { this.scrolls++; }
}

const ids = [...items.map(([, id]) => id), "itinerary", "itin-detail", "itinerary-back",
  "route-results", "place-favs", "bottom-favorites-status", "family-dest-open",
  "home-return", "bottom-settings", "bottom-bar"];
const elements = new Map(ids.map(id => [id, new Control()]));
const $ = id => elements.get(id);
for (const [, id, attrs] of items) {
  for (const [, name, value] of attrs.matchAll(/(aria-[a-z]+)="([^"]+)"/g)) $(id).setAttribute(name, value);
}
$("bottom-bar").querySelectorAll = () => [...elements.values()].filter(el => el.attributes.has("aria-current"));
const dialog = $("bottom-settings");
dialog.showModal = () => { dialog.open = true; };
const toggles = new Map(["font", "romaji"].map(key => [
  `[data-${key}-toggle]`, [...html.matchAll(new RegExp(`<button[^>]+data-${key}-toggle\\b`, "g"))].map(() => new Control()),
]));
const dataset = { font: "large", romaji: "on" };
const document = { documentElement: { dataset }, querySelectorAll: selector => toggles.get(selector) };
const saved = new Map();
const localStorage = { setItem: (key, value) => saved.set(key, value) };
let topScrolls = 0;
let romajiPaints = 0;
const window = { scrollTo: options => { assert.deepEqual(options, { top: 0 }); topScrolls++; } };
const backHandler = route.match(/^\$\("itinerary-back"\)\?\.addEventListener\("click", \(\) => \{[\s\S]*?^\}\);/m)?.[0];
assert.ok(backHandler);
new Function("$", "document", "window", "localStorage", "renderUsual", `
  const lastStopSearch = null, selection = null, activeBus = null;
  ${core.slice(core.indexOf('const fontKey = "kumamoto-bus-font";'))}
  ${backHandler}
`)($, document, window, localStorage, () => romajiPaints++);

const result = {};
$("route-results").firstChild = result;
for (const id of ["itinerary", "itin-detail"]) $(id).hidden = false;
$("bottom-home").click();
assert.ok($("itinerary").hidden && $("itin-detail").hidden);
assert.equal($("route-results").scrolls, 1);
assert.equal(topScrolls, 0);
$("bottom-home").click();
assert.equal(topScrolls, 1);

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

for (const [id, target] of [["bottom-create", "family-dest-open"], ["bottom-return", "home-return"]]) {
  let calls = 0;
  $(target).addEventListener("click", () => calls++);
  $(id).click();
  assert.equal(calls, 1);
}
assert.equal($("bottom-create").attributes.has("aria-current"), false);
assert.equal($("bottom-return").attributes.get("aria-current"), "true");

$("bottom-settings-button").click();
assert.ok(dialog.open);
assert.equal($("bottom-settings-button").attributes.get("aria-expanded"), "true");
dialog.open = false;
dialog.dispatchEvent(new Event("close"));
assert.equal($("bottom-settings-button").attributes.get("aria-expanded"), "false");
assert.equal($("itinerary").hidden, false);
assert.equal($("route-results").firstChild, result);
assert.equal($("route-results").scrolls, 1);
assert.equal(topScrolls, 1);
assert.equal(romajiPaints, 0);

for (const [key, on, off, active, inactive] of [
  ["font", "large", "normal", "文字：大", "文字：標準"],
  ["romaji", "on", "off", "ローマ字：オン", "ローマ字：オフ"],
]) {
  const controls = toggles.get(`[data-${key}-toggle]`);
  assert.equal(controls.length, 2);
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
  controls[1].click();
  check(on, active, "true");
}
assert.equal(romajiPaints, 2);
console.log("下のメニュー・既存ボタンへの接続・表示設定の同期 OK");
