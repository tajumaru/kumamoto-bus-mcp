import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const core = await readFile(new URL("../public/js/core.js", import.meta.url), "utf8");
const storage = new Map();
function load(reducedMotion = false) {
  const elements = new Map();
  function $(id) {
    if (!elements.has(id)) {
      elements.set(id, Object.assign(new EventTarget(), {
        hidden: true,
        setAttribute(name, value) { this[name] = value; },
      }));
    }
    return elements.get(id);
  }
  const document = new EventTarget();
  const veil = $("privacy-veil");
  const img = {};
  veil.querySelector = selector => selector === "img" ? img : null;
  const toggle = $("veil-toggle");
  const state = {};
  toggle.querySelector = selector => selector === ".display-state" ? state : null;
  const time = $("veil-time");
  let now = 0;
  const timers = new Map();
  let observeQr;
  runInNewContext(core.slice(core.indexOf("function initPrivacyVeil()"), core.indexOf("const romajiKey")), {
    $, document,
    window: { matchMedia: query => ({ matches: reducedMotion && query === "(prefers-reduced-motion: reduce)" }) },
    Math: { floor: Math.floor, random: () => 0.6 },
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    setTimeout(fn, ms) { timers.set(fn, now + ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    MutationObserver: class {
      constructor(fn) { observeQr = fn; }
      observe(target) { assert.equal(target, $("simple-qr")); }
    },
  });
  function advance(ms) {
    now += ms;
    for (const [fn, due] of timers) {
      if (due <= now) {
        timers.delete(fn);
        fn();
      }
    }
  }
  function qr(open) {
    const panel = $("simple-qr");
    const oldValue = panel.hidden ? "" : null;
    panel.hidden = !open;
    observeQr([{ oldValue }]);
  }
  return { $, document, veil, toggle, time, advance, qr };
}

function fire(target, type) {
  return target.dispatchEvent(new Event(type, { cancelable: true }));
}
const first = load();
assert.equal(first.toggle.querySelector(".display-state").textContent, "オフ");
assert.equal(first.toggle["aria-pressed"], "false");
assert.equal(first.time.value, "60");
first.advance(300000);
assert.ok(first.veil.hidden);
fire(first.toggle, "click");
first.time.value = "10";
fire(first.time, "change");
assert.deepEqual(JSON.parse(storage.get("kumamoto-bus-veil")), { on: true, sec: 10 });

const reduced = load(true);
reduced.advance(10000);
assert.equal(reduced.veil.querySelector("img").src, "/cover-blue.webp");
assert.notEqual(reduced.veil.querySelector("img").className, "v-wave");

const { $, document, veil, toggle, time, advance, qr } = load();
assert.equal(toggle.querySelector(".display-state").textContent, "オン");
assert.equal(toggle["aria-pressed"], "true");
assert.equal(time.value, "10");
const page = $("departures");
page.hidden = false;
page.scrollTop = 123;
for (const event of ["pointerdown", "click", "scroll"]) {
  advance(9999);
  assert.ok(veil.hidden);
  fire(document, event);
}
advance(9999);
assert.ok(veil.hidden);
advance(1);
assert.equal(veil.hidden, false);
assert.equal(veil.querySelector("img").className, "v-wave");
page.textContent = "あと3分";
assert.equal(fire(veil, "touchstart"), false);
assert.ok(veil.hidden);
assert.equal(page.hidden, false);
assert.equal(page.scrollTop, 123);
assert.equal(page.textContent, "あと3分");

document.activeElement = { matches: selector => selector.includes("input") };
fire(document, "focusin");
advance(60000);
assert.ok(veil.hidden);
document.activeElement = null;
fire(document, "focusout");
advance(10000);
assert.equal(veil.hidden, false);
assert.equal(fire(veil, "click"), false);
assert.ok(veil.hidden);
qr(true);
advance(60000);
assert.ok(veil.hidden);
qr(false);
advance(9999);
assert.ok(veil.hidden);
advance(1);
assert.equal(veil.hidden, false);
fire(veil, "click");
advance(9000);
document.hidden = true;
fire(document, "visibilitychange");
advance(60000);
assert.ok(veil.hidden);
document.hidden = false;
fire(document, "visibilitychange");
advance(9999);
assert.ok(veil.hidden);
advance(1);
assert.equal(veil.hidden, false);
fire(veil, "click");
fire(toggle, "click");
const off = load();
assert.equal(off.toggle["aria-pressed"], "false");
assert.equal(off.time.value, "10");
off.advance(60000);
assert.ok(off.veil.hidden);
console.log("のぞき見防止カバーの表示・解除・入力・QR・復帰・設定保存 OK");

const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const cover = html.match(/<div id="privacy-veil"[^>]*>([\s\S]*?)<\/div>/)[1];
assert.match(cover, /<img src="\/cover-blue\.webp"/);
assert.match(cover, /くまもとバスどこ？/);
assert.match(css, /#privacy-veil\s*\{[^}]*background: #101014/);
assert.match(css, /@supports [^{]+\{\s*#privacy-veil\s*\{[^}]*backdrop-filter: blur\(18px\) saturate\(\.7\)/);
assert.match(css, /#privacy-veil > img\s*\{[^}]*animation: veil-wait 8s ease-in-out infinite/);
assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*#privacy-veil > img\s*\{\s*animation: none/);
console.log("カバー画像・すりガラス・ゆらゆら・視差効果軽減 OK");

// バリエーション: ソースに全種の絵が入り、実ファイルもある
import { access } from "node:fs/promises";
for (const name of ["cover-blue.webp", "cover-wave.webp", "cover-bus.webp"]) {
  assert.ok(core.includes("/" + name), "core.js に " + name);
  await access(new URL("../public/" + name, import.meta.url));
}
assert.match(css, /#privacy-veil > img\.v-wave/);
assert.match(css, /#privacy-veil > img\.v-bus/);
console.log("カバーのバリエーション（ランダム） OK");
