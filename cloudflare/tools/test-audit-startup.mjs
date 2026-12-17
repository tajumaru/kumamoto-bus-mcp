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

const source = startup.slice(startup.indexOf("async function start()"), startup.indexOf("function pageVersionMismatch"));
for (const failure of ["data", "render", "push", "map", "both", "empty", "none"]) {
  let failures = 0;
  const noop = () => {};
  const reject = async () => { throw new Error(failure); };
  const status = {};
  let rejectPush;
  function initPush() {
    if (!["push", "both"].includes(failure)) return Promise.resolve();
    const pending = new Promise((resolve, reject) => { rejectPush = reject; });
    // テスト側で未処理の reject を防ぎ、呼び出し元には元の Promise を渡す。
    pending.catch(noop);
    return pending;
  }
  await runInNewContext(source + "\nstart()", {
    getJson: async () => ({}), validLiteData: () => false, validFullData: () => failure !== "data",
    fetchRecoveryTimetable: async () => null, showStartFailure() { failures++; },
    buildStopIndexes: noop, buildRouteCodeIndex: noop, $: () => status,
    renderRecentStops() { if (failure === "render") throw new Error(failure); },
    showDataPeriod: noop, paintServiceType: noop, renderPlaceFavorites: noop,
    finishStartupSplash: async () => {}, timetableChunks: null, buildTripIndexes: noop,
    renderRouteResults: noop, checkDataUpdate: noop, renderUsual: noop, renderSimpleViews: noop,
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
console.log("初期化・画面切り替え・起動失敗の回帰テスト通過");
