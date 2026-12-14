import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const simple = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

function sourceOf(name) {
  const start = simple.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  return simple.slice(start, simple.indexOf("\n}\n", start) + 3);
}

{
  const handlers = new Map();
  const speech = [];
  const results = { replaceChildren() {}, append() {}, scrollIntoView() {} };
  const context = {
    $: id => ({
      value: "中央病院",
      addEventListener: (_, handler) => handlers.set(id, handler),
      ...(id === "simple-results" ? results : {}),
    }),
    data: {},
    normalize: value => value,
    simpleSearchStops: () => [],
    startSimpleVoiceUnified: text => { context.place = text; },
    element: () => ({ addEventListener() {} }),
    speakSimpleText: text => speech.push(text),
  };
  const listeners = [
    simple.match(/^\$\("simple-form"\).*?^\}\);/ms)[0],
    simple.match(/^\$\("simple-query"\).+$/m)[0],
  ];
  runInNewContext([sourceOf("renderSimpleStopChoices"), sourceOf("renderSimpleResults"), ...listeners].join("\n"), context);
  handlers.get("simple-query")({ type: "input" });
  assert.equal(context.place, undefined);
  assert.equal(speech.length, 0);
  handlers.get("simple-form")({ preventDefault() {} });
  assert.equal(context.place, "中央病院");
  context.place = undefined;
  context.simpleSearchStops = () => [{ name: "中央病院前" }];
  handlers.get("simple-form")({ preventDefault() {} });
  assert.equal(context.place, undefined, "バス停が一致するときは施設検索に進まない");
  assert.equal(speech.length, 0);
}

{
  const speech = [];
  let scrolled = false;
  const context = {
    simpleMode: true,
    simpleView: "duty",
    simpleVoiceRequest: 1,
    placeLabelOf: place => place.name,
    stopsByName: new Map([["出発", [1]]]),
    simpleVoiceDestinationIds: () => new Set([2]),
    ensureStopDepartures: async () => false,
    renderSimpleViews() {},
    speakSimpleText: text => speech.push(text),
    $: () => ({ scrollIntoView() { scrolled = true; } }),
  };
  await runInNewContext(sourceOf("simpleVoiceShowPlace") +
    '\nsimpleVoiceShowPlace({ name: "病院" }, 1, "出発");', context);
  assert.equal(context.simpleView, "voice");
  assert.equal(scrolled, true);
  assert.equal(context.simpleVoicePhase, "message");
  assert.match(speech[0], /読み込めませんでした/);
}

{
  const bus = {};
  let finish;
  const context = {
    bus,
    simpleMode: true,
    simpleView: "departures",
    selection: {},
    showBus: () => new Promise(resolve => { finish = resolve; }),
    renderSimpleViews() { assert.fail("戻った後に詳細を開いた"); },
  };
  const opening = runInNewContext(sourceOf("simpleOpenBus") + "\nsimpleOpenBus(bus);", context);
  context.simpleView = "home";
  context.activeBus = bus;
  finish();
  await opening;
}

for (const selector of [".simple-bousai-main", ".simple-duty-entry button", "#simple-code-close"]) {
  const rule = css.split(`${selector} {`)[1]?.split("}")[0];
  assert.match(rule, /min-height: 44px/, selector);
}

console.log("test-simplereview: OK");
