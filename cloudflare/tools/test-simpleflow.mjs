import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const source = (await Promise.all(["home", "simple"].map(name =>
  readFile(new URL(`../public/js/${name}.js`, import.meta.url), "utf8")))).join("\n");
function extract(name) {
  let start = source.indexOf("function " + name + "(");
  assert.ok(start >= 0, name);
  if (source.slice(start - 6, start) === "async ") start -= 6;
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}

function setup(position = null, stops = []) {
  function element(tag, textContent) {
    return {
      tag, textContent, children: [], value: "",
      replaceChildren() { this.children = []; },
      append(...nodes) { this.children.push(...nodes); },
      addEventListener(event, fn) { this[event] = fn; },
      querySelector(tag) { return this.children.find(n => n.tag === tag); }, focus() {}, setAttribute() {}, scrollIntoView() {},
    };
  }
  const nodes = {};
  const $ = id => nodes[id] ||= element("div");
  const calls = [];
  const ctx = {
    $, element, document: { createElement: element }, fullLoadFailed: false, simpleMode: true, simpleVoiceRequest: 0,
    simpleView: "home", simpleVoicePhase: "idle", simpleVoiceResult: null, simpleVoiceMessage: "",
    applySimpleMode(on, save, view) { ctx.simpleView = view; },
    loadReturnKeepPlan: () => null, loadHomePlace: async () => ({ name: "家", lat: 1 }),
    currentPosition: async () => position, nearestStopNameWide: () => "駅前",
    usualNamesAll: () => [], stopsByName: new Map([["駅前", [1]]]), data: { heads: ["駅"] },
    simpleVoiceDestinationIds: place => place.lat, simpleVoiceStopDestinationIds: name => name,
    placeLabelOf: place => place.label, ensureStopDepartures: () => null,
    directOptions(origin, dest) {
      calls.push([origin, dest]);
      return stops.map(arrStopName => ({ arrStopName, head: 0 }));
    },
    transferOptions: async () => [], simpleSearchStops: q => q === "駅" ? [{ name: "駅前" }] : [],
    normalize: q => q, stopSpeech() {}, speakSimpleText() {}, buildSimpleVoiceSpeech() {},
    buildSimpleReturnSpeech() {}, timeText() {}, dayPrefixOf() {}, countdownText() {},
    renderSimpleViews() { ctx.renderSimpleVoice(); },
  };
  runInNewContext(["renderSimpleStopChoices", "returnHome", "simpleVoiceShowPlace", "simpleVoiceOriginName",
    "simpleVoiceShowReturn", "renderSimpleVoice", "paintSimpleVoiceActions"].map(extract).join("\n"), ctx);
  function all(node) { return [node, ...node.children.flatMap(all)]; }
  function find(label) {
    const node = Object.values(nodes).flatMap(all).find(n => n.textContent === label || n.tag === label);
    assert.ok(node, label);
    return node;
  }
  return { ctx, calls, find, send: () => ctx.simpleVoiceShowPlace({ label: "病院", lat: 2 }, 0) };
}

test("予定なしでも現在地から自宅へ", async () => {
  const { ctx, calls } = setup({ lat: 3, lon: 4 });
  await ctx.returnHome();
  assert.deepEqual(calls, [["駅前", 1]]);
});

test("降り場が複数なら選んだ場所から帰る", async () => {
  const { send, find, calls } = setup({ lat: 3 }, ["東口", "西口", "東口"]);
  await send();
  find("帰る").click();
  assert.equal(calls.length, 1);
  find("西口").click();
  assert.deepEqual(calls[1], ["西口", "駅前"]);
});

test("降り場が同じなら選ばずに帰る", async () => {
  const { send, find, calls } = setup({ lat: 3 }, ["東口", "東口"]);
  await send();
  find("帰る").click();
  assert.deepEqual(calls[1], ["東口", "駅前"]);
});

for (const home of [false, true]) {
  test((home ? "自宅" : "初めて受け取った病院") + "を残して乗るバス停を選ぶ", async () => {
    const { ctx, send, find, calls } = setup();
    if (home) {
      ctx.usualNamesAll = () => ["別の場所"];
      await ctx.returnHome();
    } else await send();
    find("乗るバス停を選ぶ").click();
    const input = find("input");
    input.value = "駅";
    input.input();
    find("駅前").click();
    assert.deepEqual(calls, [["駅前", home ? 1 : 2]]);
  });
}

// 家族の行き先と声の検索で共通の結果画面。便ごとに実際の降り場から案内する。
test("直通と乗り換えの各降り場から共有先が公開施設のときだけ図を開ける", async () => {
  const render = extract("renderSimpleVoice");
  const segments = [];
  const result = { place: { name: "中央病院", lat: 32, lon: 130 }, placeLabel: "中央病院", direction: "out",
    directs: [{ arrStopName: "東口" }, { arrStopName: "西口" }], transfers: [] };
  const env = {
    simpleVoicePhase: "result", simpleVoiceResult: result, data: { heads: [] },
    $: () => ({ replaceChildren() {}, append() {} }),
    element: () => ({ append() {} }), dayPrefixOf() {}, timeText() {}, countdownText() {},
    paintSimpleVoiceActions() {}, transferCautionText() {},
    loadPoiData: async () => ({ hospital: [["中央病院", 32, 130]] }),
    walkDiagramPoint: (lat, lon) => [lat, lon], walkDiagramAlightPoint: () => [32.01, 130],
    itineraryGuideSteps: () => [{ leg: {} }], itineraryLegBus: () => null,
    addLazyWalkDiagramButton: (_, row, button, segment) => segments.push(segment),
  };
  const draw = new Function(...Object.keys(env), render + "\nrenderSimpleVoice();");
  async function renderCards() {
    draw(...Object.values(env));
    await new Promise(resolve => setImmediate(resolve));
  }
  const hospital = result.place;
  for (const place of [
    { name: "親戚の家", lat: 32.01, lon: 130.02 },
    { ...hospital, name: "親戚の家" },
    { ...hospital, lon: 130.00001, publicFacility: true },
  ]) {
    result.place = place;
    await renderCards();
    assert.equal(segments.length, 0);
  }
  result.place = hospital;
  await renderCards();
  assert.deepEqual(segments[0].to, [32, 130]);
  assert.deepEqual(segments.map(s => s.fromName), ["東口", "西口"]);
  result.directs = [];
  result.transfers = [{ arrStopName: "南口" }];
  await renderCards();
  assert.equal(segments[2].fromName, "南口");
  result.goingHome = true;
  await renderCards();
  assert.equal(segments.length, 3);
});

test("ホームの大小の「あ」と設定画面のモード切替が連動する", async () => {
  const nodes = {};
  function $(id) {
    if (!nodes[id]) nodes[id] = {
      addEventListener(event, fn) { this[event] = fn; },
      setAttribute(key, value) { this[key] = value; },
    };
    return nodes[id];
  }
  const ctx = {
    $, simpleMode: false, simpleView: "home", simpleVoiceRequest: 0, simpleDutyRequest: 0,
    stopVoiceSession() {}, resetSimpleDeleteModes() {}, selectBottomTab() {}, showHomeView() {},
    document: { documentElement: { dataset: {} }, body: { classList: { toggle() {} } } },
    window: { scrollTo() {} }, renderSimpleViews() { $("simple-home").hidden = false; },
  };
  runInNewContext(extract("applySimpleMode") + source.slice(
    source.indexOf('$("mode-simple").addEventListener'),
    source.indexOf('$("simple-home-edit").addEventListener')), ctx);
  function check(on) {
    assert.equal(ctx.simpleMode, on);
    assert.equal($("mode-simple")["aria-pressed"], String(on));
    assert.equal($("mode-normal")["aria-pressed"], String(!on));
  }
  $("mode-normal").click();
  assert.equal(ctx.simpleVoiceRequest, 0);
  $("mode-simple").click();
  check(true);
  $("mode-simple").click();
  assert.equal(ctx.simpleVoiceRequest, 1);
  $("mode-normal").click();
  check(false);
  $("settings-simple").click();
  check(true);
  $("simple-normal").click();
  check(false);
  const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
  assert.match(css, /\.mode-switch button\[aria-pressed="true"\] \{ background: var\(--accent\)/);
});
