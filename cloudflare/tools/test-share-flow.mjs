import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const read = path => readFile(new URL("../public/" + path, import.meta.url), "utf8");
const html = await read("index.html");
const source = await read("js/home.js") + "\n" + await read("js/detail.js");
function fn(name) {
  const start = source.search(new RegExp("^(async )?function " + name + "\\(", "m"));
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf("\n}", start) + 2);
}

function screen(...names) {
  const nodes = {};
  function element(tag, textContent = "") {
    return {
      tag, textContent, children: [], classList: { add() {} },
      append(...items) { this.children.push(...items); },
      prepend(item) { this.children.unshift(item); },
      replaceChildren(...items) { this.children = items; },
      setAttribute(key, value) { this[key] = value; },
      querySelector() {}, blur() {}, remove() {},
    };
  }
  const ctx = vm.createContext({
    element, $: id => nodes[id] ??= element(id),
    button: (label, onclick) => Object.assign(element("button", label), { onclick }),
    window: { scrollTo() {} }, simpleMode: false, closePickup() {}, openBottomView() {},
    resetPickupNearby() {}, pickupNearbyGuard: { next() {}, isCurrent: () => true },
    data: { trips: [[[0], [1]]], heads: ["駅"] }, stopSearch: null,
    ensureStopDepartures: async () => true, targetStopIds() {}, callAllowsDrop: () => true,
    estimate: () => ({ predicted: Infinity }), routeParts: () => ({ chainOnly: true }),
    daySeconds: 86400, timeText: String, Date: { now: () => 100000 },
    matchingBuses: () => ({ midnight: 0, matches: [
      { index: 0, position: 0, head: 0, scheduled: 90, predicted: 110, live: true },
      { index: 0, position: 0, head: 0, scheduled: 120, predicted: 120, live: false },
    ] }),
  });
  vm.runInContext(names.map(fn).join("\n"), ctx);
  return ctx;
}

test("UX-02 共有リンクだけ保存せず通常表示で復元する", async () => {
  const ctx = screen("restoreSharedBus", "restorePickup", "openPickup", "openPickupSearch", "submitPickupCode");
  ctx.simpleMode = true;
  ctx.applySimpleMode = (on, save) => {
    assert.equal(save, false);
    ctx.simpleMode = on;
  };
  ctx.stopsById = new Map([["A", { name: "駅" }]]);
  ctx.sharedPickupFromLink = link => ({ stopId: link.stopId });
  ctx.renderPickup = () => assert.equal(ctx.simpleMode, false);
  ctx.syncRtPolling = ctx.ensureTripMap = ctx.refreshRealtime = () => {};
  await ctx.restoreSharedBus(new URLSearchParams());
  assert.equal(ctx.simpleMode, true);
  await ctx.restoreSharedBus(new URLSearchParams("pickup=1&stop=A"));
  assert.equal(ctx.pickup.bus.stopId, "A");
  ctx.simpleMode = true;
  await ctx.restoreSharedBus(new URLSearchParams("pickup=1&stop=missing"));
  assert.equal(ctx.simpleMode, false);
  assert.equal(ctx.$("pickup-search").hidden, false);
  assert.match(ctx.$("pickup-stops").children[0].textContent, /見つかりませんでした/);
  assert.ok(fn("selectSendBus").includes("通常モードの「待つココ」"));
});

test("UX-05 番号取消しはボタンだけで紙を破る", () => {
  const send = fn("selectSendBus");
  assert.ok(send.includes('pickupPaperButton("番号を取り消す", "番号を取り消して便を選び直す"'));
  assert.doesNotMatch(send, /pointerdown|pointermove/);
  assert.match(send, /tearOff\)\);[\s\S]*classList.add\("torn"\)[\s\S]*revokePickupCode\(code\)/);
});

test("UX-06 読込中も失敗後もバス停を選び直せる", async () => {
  const ctx = screen("selectPickupStop");
  ctx.fullLoaded = true;
  ctx.fullLoadFailed = false;
  const pending = Promise.withResolvers();
  ctx.loadPickupCalls = () => pending.promise;
  ctx.openPickup = () => {};
  const loading = ctx.selectPickupStop("駅");
  const panel = ctx.$("pickup-result");
  const back = panel.children.find(node => node.textContent === "バス停を選び直す");
  assert.equal(back?.onclick, ctx.openPickup);
  pending.reject(new Error());
  await loading;
  assert.ok(panel.children.includes(back));
  assert.equal(panel.children[0].textContent, "時刻表を読み込めませんでした");
});

test("UX-07 分類した予測時刻と定刻を区別する", async () => {
  const ctx = screen("selectSendStop");
  await ctx.selectSendStop("駅");
  const section = ctx.$("pickup-result").children.find(node => node.tag === "section");
  const [heading, live, scheduled] = section.children;
  assert.equal(heading.textContent, "これからの便");
  assert.equal(live.children[0].children[0].textContent, "110");
  assert.ok(live.children[0].children.some(n => n.tag === "small" && /定刻 90/.test(n.textContent)));
  assert.match(scheduled.children[0].children[0].textContent, /定刻 120/);
});

test("UX-08 一覧より前に戻る操作を置く", async () => {
  const ctx = screen("selectSendStop");
  await ctx.selectSendStop("駅");
  assert.equal(ctx.$("pickup-result").children[1].textContent, "バス停を選び直す");
  assert.match(html, /id="itin-detail-back"[\s\S]*id="itin-detail-list"/);
  assert.match(fn("selectSendBus"), /button\("便を選び直す"[^;]*, list\)/);
});

test("UX-09 使用済みと未登録を区別する", async () => {
  const ctx = screen("submitPickupCode");
  ctx.$("pickup-code").value = "1234";
  for (const [reason, expected] of [
    ["used", "使用済みです。新しい番号を作ってもらってください"],
    ["not_found", "番号がちがうようです。確かめてください。"],
  ]) {
    ctx.claimPickupCode = async () => ({ reason });
    await ctx.submitPickupCode({ preventDefault() {} });
    assert.equal(ctx.$("pickup-stops").children[0].textContent, expected);
  }
});

test("UX-11 送る・待つココで検索欄の表示を切り替える", () => {
  const ctx = screen("openPickupSearch", "submitPickupCode");
  for (const sending of [true, false]) {
    ctx.openPickupSearch(sending);
    const query = ctx.$("pickup-query");
    assert.equal(query.placeholder, sending ? "乗ったバス停" : "待つバス停");
    assert.equal(query.placeholder, query["aria-label"]);
  }
  const nearby = html.match(/id="pickup-nearby"[\s\S]*?<\/button>/)[0];
  assert.match(nearby, /近くのバス停から選ぶ/);
  assert.doesNotMatch(nearby, /現在地から近い順/);
});

test("同じ行き先の隣り合う便は異なる途中停留所を降車地選択にも渡す", async () => {
  const ctx = screen("selectSendStop");
  ctx.data.stops = ["出発", "共通", "東口", "西口", "駅"].map(name => ({ name }));
  ctx.data.trips = [[[0], [1], [2], [4]], [[0], [1], [3], [4]]];
  const schedule = ctx.matchingBuses();
  schedule.matches[1].index = 1;
  ctx.matchingBuses = () => schedule;
  let selected;
  ctx.selectSendBus = (_, __, via) => { selected = via; };
  await ctx.selectSendStop("出発");
  const [, first, second] = ctx.$("pickup-result").children.find(node => node.tag === "section").children;
  assert.equal(first.children[1].textContent, "経由：東口");
  assert.equal(second.children[1].textContent, "経由：西口");
  second.onclick();
  assert.equal(selected, "西口");
  assert.match(fn("selectSendBus"), /timeText\(bus.scheduled\).*"経由：" \+ via/);
});
