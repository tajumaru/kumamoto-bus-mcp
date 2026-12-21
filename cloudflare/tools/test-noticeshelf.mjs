import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = file => readFileSync(new URL("../public/" + file, import.meta.url), "utf8");
const html = read("index.html").match(/<main id="home-view">([\s\S]*?)<\/main>/)[1];
const shelf = html.match(/^\s*<section id="notice-shelf" aria-label="お知らせ" hidden>([^]*?)<\/section>\s*<!--[^]*?-->\s*<section id="nearby-home-section"/)[1];
assert.deepEqual([...shelf.matchAll(/id="([^"]+)"/g)].map(m => m[1]),
  ["bousai-banner", "shelter-entry", "shelter-panel", "kansui-entry", "alerts", "event-pop"]);
assert.match(html, /<button [^>]*id="poi-cats-toggle"[^>]*aria-expanded="false"[^>]*>カテゴリから選ぶ<\/button>/);
assert.match(html, /class="row poi-cats"[^>]*hidden/);
const stops = html.match(/class="major-stops">([^]*?)<\/section>/)[1];
assert.equal(stops.match(/<a /g).length, 1);
assert.match(stops, /href="\/stop\/">停留所の一覧を見る →<\/a>/);
assert.doesNotMatch(stops, /主な停留所/);

function element(tag, text) {
  return {
    tag, text, hidden: false, children: [], classList: { add() {} },
    append(child) { this.children.push(child); },
    replaceChildren() { this.children = []; },
    setAttribute(key, value) { this[key] = value; },
    addEventListener(type, fn) { this[type] = fn; },
  };
}
const boxes = {};
const $ = id => boxes[id] ?? (boxes[id] = { ...element("div"), hidden: true });
const poi = read("js/poi.js");
const wiring = poi.slice(poi.indexOf("const poiCatsToggle"), poi.indexOf('for (const chip of document.querySelectorAll("[data-poi]")'));
new Function("$", wiring)($);
for (const open of [true, false]) {
  $("poi-cats-toggle").click();
  assert.equal($("poi-cats-toggle")["aria-expanded"], String(open));
  assert.equal($("poi-cats").hidden, !open);
}

const home = read("js/home.js");
function extract(start) {
  const i = home.indexOf(start);
  assert.ok(i >= 0);
  return home.slice(i, home.indexOf("\n}", i) + 2);
}
const currents = [1, 2].map(id => ({ event: { id }, parts: { key: "20261217" } }));
const { paintEventPop, paintKansuiEntry, updateNoticeShelf } = new Function("$", "element", "currents", `
  const button = (text, click) => ({ ...element("button", text), click });
  const bousaiData = {}, kansuiActive = () => true, kansuiSpots = () => [{}, {}];
  const currentEventPops = () => currents, eventTripCard = event => event;
  const currentDutyCardLabel = () => "";
  const dutyDayKeys = () => ({ today: "2026-12-17" });
  const eventPopSignatures = new WeakMap();
  ${extract("function updateNoticeShelf()")}
  ${extract("function prepareEventPop(")}
  ${extract("let eventListOpen")}
  ${extract("function renderEventPop(")}
  ${extract("let kansuiOpen")}
  return { paintEventPop, paintKansuiEntry, updateNoticeShelf };
`)($, element, currents);

const events = $("event-pop");
await paintEventPop();
assert.equal($("notice-shelf").hidden, false);
assert.deepEqual(events.children.map(c => c.text), ["お知らせ 2件"]);
assert.equal(events.children[0]["aria-expanded"], "false");
events.children[0].click();
const toggle = events.children[0];
assert.equal(toggle["aria-expanded"], "true");
await paintEventPop();
assert.equal(events.children[0], toggle);
assert.deepEqual(events.children.slice(1), currents.map(c => c.event));
currents.pop();
await paintEventPop();
assert.deepEqual(events.children, [currents[0].event]);
currents.pop();
await paintEventPop();
assert.ok(events.hidden && $("notice-shelf").hidden);
for (const id of ["alerts", "bousai-banner"]) {
  $(id).hidden = false;
  updateNoticeShelf();
  assert.equal($("notice-shelf").hidden, false);
  $(id).hidden = true;
  updateNoticeShelf();
  assert.ok($("notice-shelf").hidden);
}

const entry = $("kansui-entry");
for (const open of [false, true, false]) {
  paintKansuiEntry();
  const [head, panel] = entry.children;
  assert.equal(head.text, "⚠ 冠水に注意の場所（熊本市内 2件）");
  assert.equal(head["aria-expanded"], String(open));
  assert.equal(panel.hidden, !open);
  assert.equal(panel.children.length, 4);
  head.click();
  assert.equal(panel.hidden, open);
}
console.log("notice shelf OK");
