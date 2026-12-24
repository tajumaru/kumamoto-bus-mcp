import { strictElements } from "./strict-elements.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const core = await readFile(new URL("../public/js/core.js", import.meta.url), "utf8");
function load(elements = {}, fonts = []) {
  const clicks = [];
  elements["bottom-settings-button"] = {
    addEventListener(type, listener, capture) {
      if (type === "click" && !capture) clicks.push(listener);
    },
  };
  const context = {
    $: id => elements[id] || null,
    document: {
      documentElement: { dataset: {} },
      querySelectorAll: selector => selector === "[data-font-toggle]" ? fonts : [],
    },
    window: { scrollY: 0 },
    localStorage: { setItem() {} },
    console: { warn(message, error) { throw error; } },
  };
  runInNewContext(core.slice(core.indexOf("const fontKey =")), context);
  assert.equal(clicks.length, 1);
  return context;
}

const toggle = { addEventListener() {}, setAttribute() {}, querySelector: () => null };
const label = {};
load({}, [toggle, { ...toggle, querySelector: () => label }]);
assert.equal(label.textContent, "標準");

for (const missing of ["veil-toggle", "veil-time", "simple-qr"]) {
  const elements = { "privacy-veil": {}, "veil-toggle": toggle, "veil-time": {}, "simple-qr": {} };
  delete elements[missing];
  load(elements);
}

const home = { hidden: false, classList: { remove() {} } };
const app = load({
  "home-view": home, "my-route-view": { hidden: true }, "favorites-view": {},
  "duty-view": {}, "create-view": {}, "bottom-bar": {}, "settings-title": {},
});
app.openBottomView("settings-view", "bottom-settings-button", "settings-title");
assert.equal(home.hidden, false);

const startup = await readFile(new URL("../public/js/startup.js", import.meta.url), "utf8");
const splashSource = startup.slice(startup.indexOf("async function finishStartupSplash()"), startup.indexOf("function showStartFailure()"));
await runInNewContext(splashSource + "\nfinishStartupSplash()", {
  document: { querySelector: () => null },
});

async function checkSplash(start, delay, firedAt, expectFade) {
  const animation = { ready: Promise.resolve(), currentTime: start };
  const classes = [];
  const splash = {
    getAnimations: () => [animation],
    classList: { add: name => classes.push(name) },
  };
  let timer;
  await runInNewContext(splashSource + "\nfinishStartupSplash()", {
    document: { querySelector: () => splash },
    setTimeout(callback, ms) { timer = { callback, ms }; },
  });
  assert.equal(timer.ms, delay);
  animation.currentTime = firedAt;
  timer.callback();
  assert.deepEqual(classes, expectFade ? ["is-ready"] : []);
}
await checkSplash(0, 650, 650, true);
await checkSplash(200, 450, 910, false);
await checkSplash(750, 0, 909, true);
await checkSplash(1000, 0, 1000, false);

const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
for (const motion of ["arrive", "bob", "spin"]) {
  const rule = css.split("animation: startup-" + motion + " ")[1];
  assert.match(rule, /^\.6s [^;]+ \.05s both;/);
}
assert.match(css, /animation: startup-fill \.65s ease both;/);
assert.match(css, /animation: startup-fade \.18s ease forwards;/);
assert.match(css, /animation: startup-timeout 1s ease forwards;/);
assert.match(css, /@keyframes startup-timeout \{ 0%, 91% /);

const source = startup.slice(startup.indexOf("async function start()"), startup.indexOf("function pageVersionMismatch"));
const versionCheck = startup.slice(startup.indexOf("function pageVersionMismatch"), startup.indexOf("if (!reloadForVersion) start();") + "if (!reloadForVersion) start();".length);
const versionKey = "kumamoto-bus-version-reload";
function checkVersion(page, marker, missing) {
  const events = [];
  const notice = { hidden: true };
  let click;
  const elements = {
    "version-notice": notice,
    "version-reload": { addEventListener(type, listener) { if (type === "click") click = listener; } },
  };
  delete elements[missing];
  runInNewContext(versionCheck, {
    APP_VERSION: 2,
    document: {
      querySelector: selector => selector === 'meta[name="busdoko-app-version"]' ? { content: page } : null,
      getElementById: id => elements[id],
    },
    sessionStorage: {
      getItem(key) {
        if (marker === "blocked") throw new Error("保存不可");
        return key === versionKey ? marker : null;
      },
      setItem: (key, value) => events.push(["set", key, value]),
      removeItem: key => events.push(["remove", key]),
    },
    location: { reload: () => events.push("reload") },
    start: () => events.push("start"),
  });
  return { hidden: notice.hidden, events, click };
}
const normal = { hidden: true, events: ["start"], click: undefined };
assert.deepEqual(checkVersion("2", "2"), normal);
assert.deepEqual(checkVersion("1", null), {
  hidden: true, events: [["set", versionKey, "2"], "reload"], click: undefined,
});
const retry = checkVersion("1", "2");
assert.equal(retry.hidden, false);
assert.deepEqual(retry.events, ["start"]);
retry.click();
assert.deepEqual(retry.events, ["start", ["remove", versionKey], "reload"]);
assert.deepEqual(checkVersion("1", "blocked"), normal);
assert.deepEqual(checkVersion("1", "2", "version-notice"), normal);
assert.deepEqual(checkVersion("1", "2", "version-reload"), normal);

for (const failure of ["data", "render", "push", "map", "both", "empty", "none"]) {
  let failures = 0;
  const noop = () => {};
  const reject = async () => { throw new Error(failure); };
  const status = {};
  const $ = strictElements({
    status, "simple-stop-voice-button": {}, "stop-query": {}, "voice-button": {},
    "place-query": {}, "place-voice-button": {}, "route-voice-button": {}, "geo-button": {},
  });
  assert.throws(() => $("unknown"), /未知のID: unknown/);
  let rejectPush;
  function initPush() {
    if (!["push", "both"].includes(failure)) return Promise.resolve();
    const pending = new Promise((resolve, reject) => { rejectPush = reject; });
    // テスト側で未処理の reject を防ぎ、呼び出し元には元の Promise を渡す。
    pending.catch(noop);
    return pending;
  }
  await runInNewContext(source + "\nstart()", {
    getJson: async () => ({}), validLiteData: candidate => !!candidate?.version,
    fetchRecoveryLite: async () => failure === "data" ? {} : { version: "v" }, ensureRouteInfo: noop, ensureGeo: noop, showStartFailure() { failures++; },
    buildStopIndexes: noop, buildRouteCodeIndex: noop, $,
    renderRecentStops() { if (failure === "render") throw new Error(failure); },
    showDataPeriod: noop, paintServiceType: noop, renderPlaceFavorites: noop,
    finishStartupSplash: async () => {}, timetableChunks: null, buildTripIndexes: noop,
    renderRouteResults: noop, checkDataUpdate: noop, renderUsual: noop, renderSimpleViews: noop, watchHomeVisibility: noop,
    selection: null, initPush,
    URLSearchParams, location: { search: "" }, selectStop: noop, refreshRealtime: async () => {},
    syncRtPolling: noop, setInterval: () => 1, clearInterval: noop,
    ensureRouteMap: ["map", "both"].includes(failure) ? reject : async () => failure === "empty" ? null : true,
  });
  if (["push", "both"].includes(failure)) {
    rejectPush(new Error("起動後のプッシュ初期化失敗"));
    await Promise.resolve();
  }
  assert.equal(failures, ["data", "render", "map", "both"].includes(failure) ? 1 : 0, failure);
  if (failure === "empty") assert.equal(status.textContent, "路線の対応データを取得できませんでした。");
  if (failure === "push") assert.equal(status.textContent, undefined);
}

// 設定・共有停留所・かんたんモードでは通常ホームの初回取得を保留する。
{
  const source = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
  const nodes = { "home-view": { hidden: true }, departures: { hidden: true } };
  const calls = [];
  let sync;
  const context = {
    $: strictElements(nodes), simpleMode: false,
    document: { documentElement: {}, addEventListener() {} },
    MutationObserver: class {
      constructor(callback) { sync = callback; }
      observe() {}
    },
    renderNearbyHome() { calls.push("nearby"); },
    paintEventPop() { calls.push("events"); },
    paintTempLine() { calls.push("temperature"); },
    loadWeather() { calls.push("weather"); },
    refreshDelayMapEntry() { calls.push("map"); },
  };
  runInNewContext(source.slice(source.indexOf("let homeReady"), source.indexOf("async function renderNearbyHome")) +
    "\nwatchHomeVisibility();", context);
  nodes["home-view"].hidden = false;
  nodes.departures.hidden = false;
  sync();
  nodes.departures.hidden = true;
  context.simpleMode = true;
  sync();
  assert.deepEqual(calls, []);
  context.simpleMode = false;
  sync();
  sync();
  assert.deepEqual(calls, ["nearby", "events", "temperature", "weather", "map"]);
}

console.log("初期化・画面切り替え・起動失敗の回帰テスト通過");
