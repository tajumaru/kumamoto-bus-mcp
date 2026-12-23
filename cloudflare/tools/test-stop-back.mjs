import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const read = path => readFile(new URL("../public/" + path, import.meta.url), "utf8");
const html = await read("index.html");
assert.match(html, /id="departures" hidden>\s*<div class="stop-head">\s*<button type="button" id="stop-back" class="simple-back">← もどる<\/button>\s*<h2 id="stop-title"/);
const source = await read("js/stops.js");
const noop = () => {};
const nodes = new Map();
function $(id) {
  if (!nodes.has(id)) nodes.set(id, {
    classList: { toggle(name, on) { this[name] = on; } },
    hidden: true, focus: noop, replaceChildren: noop, scrollIntoView: noop,
    addEventListener(type, handler) { this[type] = handler; },
  });
  return nodes.get(id);
}
let homeClicks = 0;
$("bottom-home").click = () => homeClicks++;
const window = { scrollY: 120, scrollTo({ top }) { this.scrollY = top; } };
const context = {
  $, window, history: { replaceState: noop }, location: { href: "/", pathname: "/" },
  stopsById: new Map(), stopsByName: new Map([["A", []], ["B", []]]),
  stopSpeech: noop, recordUsual: noop, recordRecent: noop, clearAlightAlarm: noop,
  routeRequest: null, refreshRealtime: noop, sharePath: noop, selectBottomTab: noop,
  renderDepartures() { $("departures").hidden = false; },
  showHomeView() { $("favorites-view").hidden = true; },
  openFavoritesView() { $("favorites-view").hidden = false; window.scrollY = 0; },
};
runInNewContext(source.slice(source.indexOf("let stopReturn"), source.indexOf("\n}\n", source.indexOf("function selectStop(")) + 2), context);
const back = () => $("stop-back").click();
$("stop-search-section").hidden = false;
$("itinerary").hidden = false;
context.selectStop({ stopName: "A" });
assert.equal($("itinerary").hidden, true);
window.scrollY = 550;
context.selectStop({ stopName: "B" });
$("details").hidden = false;
back();
assert.equal($("itinerary").hidden, false);
assert.equal($("details").hidden, true);
assert.equal($("departures").hidden, true);
assert.equal(window.scrollY, 120);
assert.equal(homeClicks, 0);

$("itinerary").hidden = true;
context.selectStop({ stopName: "A" });
$("favorites-view").hidden = false;
window.scrollY = 370;
context.selectStop({ stopName: "B" });
assert.equal($("favorites-view").hidden, true);
back();
assert.equal($("favorites-view").hidden, false);
assert.equal(window.scrollY, 370);

$("favorites-view").hidden = true;
context.selectStop({ stopName: "A" }, false, { shared: true });
context.selectStop({ stopName: "B" });
back();
assert.equal(homeClicks, 1);
const css = await read("style.css");
assert.match(css, /:has\(> #departures\.nearby:not\(\[hidden\]\)\) > :not\(#departures, #details\) \{ display: none;/);
assert.match(css, /#departures \.stop-head\s*\{[^}]*display: grid;[^}]*grid-template-columns:/);
assert.match(css, /#stop-back\s*\{[^}]*grid-column: 1 \/ -1;/);

const nearby = { ids: ["a"], distances: { a: 100 } };
$("route-panel").hidden = false;
window.scrollY = 275;
context.selectStop(nearby, false);
assert.equal($("departures").classList.nearby, true);
window.scrollY = 0;
context.selectStop(nearby, false);
back();
assert.equal($("departures").hidden, true);
assert.equal($("route-panel").hidden, false);
assert.equal(window.scrollY, 275);
context.selectStop({ stopName: "A" });
assert.equal($("departures").classList.nearby, false);
const core = await read("js/core.js");
const start = core.indexOf("function showHomeView(");
context.leaveReturnView = noop;
$("home-view").hidden = false;
runInNewContext(core.slice(start, core.indexOf("\n}\n", start) + 2), context);
context.selectStop(nearby, false);
context.showHomeView({ keepNearby: true });
assert.equal($("departures").hidden, false, "遅れの記録からは一覧に戻る");
context.showHomeView();
assert.equal($("departures").hidden, true, "ホームに戻れば付近の一覧を閉じる");
assert.equal(context.selection, null, "自動更新で一覧が復活しない");
console.log("test-stop-back: OK");
