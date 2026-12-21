import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const core = await readFile(new URL("../public/js/core.js", import.meta.url), "utf8");
const button = html.match(/<button type="button" id="ads-toggle" aria-pressed="false">[\s\S]*?<\/button>/)?.[0];
assert.ok(button?.includes("<span>広告を出さない</span>"));
assert.ok(button.includes('<span class="display-state">オフ</span>'));

const key = "kumamoto-bus-ads-off";
const storage = new Map();
const localStorage = {
  getItem: name => storage.get(name),
  setItem: (name, value) => storage.set(name, value),
};
const init = core.slice(core.indexOf("function initAdsToggle()"), core.indexOf("function initPrivacyVeil()"));
function mount() {
  const state = {};
  const toggle = Object.assign(new EventTarget(), {
    querySelector: selector => selector === ".display-state" ? state : null,
    setAttribute(name, value) { this[name] = value; },
  });
  runInNewContext(init, { localStorage, $: id => id === "ads-toggle" ? toggle : null });
  return {
    click: () => toggle.dispatchEvent(new Event("click")),
    check(on) {
      assert.equal(toggle["aria-pressed"], String(on));
      assert.equal(state.textContent, on ? "オン" : "オフ");
    },
  };
}
let tile = mount();
tile.check(false);
tile.click();
tile.check(true);
assert.equal(storage.get(key), "1");
tile = mount();
tile.check(true);
tile.click();
tile.check(false);
assert.equal(storage.get(key), "0");

const loader = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .find(match => match[1].includes("/js/appbeport-promo.js"))[1];
async function checkLoader(value, simpleMode, expected) {
  const events = [];
  let load;
  runInNewContext(loader, {
    window: { addEventListener(type, fn) { if (type === "load") load = fn; } },
    requestAnimationFrame: fn => fn(),
    simpleMode, $: () => ({ hidden: false }),
    localStorage: { getItem(name) {
      events.push(name);
      if (value instanceof Error) throw value;
      return value;
    } },
    document: {
      createElement(tag) { events.push(tag); return {}; },
      head: { appendChild(script) { events.push(script.src); script.onload(); } },
    },
    AppBePortPromo: { showIfEligible() { events.push("show"); } },
  });
  await load();
  assert.deepEqual(events, expected);
}
await checkLoader("1", false, [key]);
await checkLoader(null, true, []);
for (const value of [null, "0", new Error("storage unavailable")]) {
  await checkLoader(value, false, [key, "script", "/js/appbeport-promo.js", key, "show"]);
}

// 実際の SDK で、広告画像の読み込み中に表示条件が変わる場合を確認する。
const sdk = await readFile(new URL("../public/js/appbeport-promo.js", import.meta.url), "utf8");
for (const change of ["none", "away", "simple", "off", "hidden"]) {
  const home = { hidden: false };
  const events = [];
  storage.clear();
  let load;
  const context = {
    setTimeout, clearTimeout, localStorage,
    addEventListener(type, fn) { if (type === "load") load = fn; },
    requestAnimationFrame: fn => (frame = fn()),
    simpleMode: false, $: () => home,
    document: {
      head: { appendChild(script) { script.onload(); } },
      body: { appendChild() { events.push("modal"); } },
      createElement: () => ({ style: {}, setAttribute() {}, addEventListener() {}, appendChild() {} }),
      getElementById: () => null, addEventListener() {},
    },
    async fetch(url, options) {
      if (options.method === "POST") events.push(url.split("/").pop());
      return { status: 200, json: async () => ({ ad: { imageUrl: "image" }, token: "test" }) };
    },
    Image: class {
      set src(value) {
        events.push("preload");
        if (change === "away") home.hidden = true;
        if (change === "simple") context.simpleMode = true;
        if (change === "off") storage.set(key, "1");
        if (change === "hidden") context.document.hidden = true;
        this.onload();
      }
    },
  };
  let frame;
  context.window = context;
  runInNewContext(sdk + "\n" + loader, context);
  load();
  await frame;
  const shown = change === "none";
  assert.deepEqual(events, shown ? ["preload", "modal", "impression"] : ["preload"], change);
  assert.equal(storage.has("abp_promo_shown_ts_v1"), shown, change);
}
console.log("ads-off OK");
