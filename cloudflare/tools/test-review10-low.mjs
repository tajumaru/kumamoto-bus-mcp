// 総点検 round 10「低」8〜12 の回帰テスト。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [core, simple, home, push, departures, sw] = await Promise.all(
  ["js/core", "js/simple", "js/home", "js/push", "js/departures", "sw"].map(path =>
    readFile(new URL(`../public/${path}.js`, import.meta.url), "utf8")),
);

function section(source, from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
}

function functions(source, names) {
  return names.map(name => {
    const start = source.indexOf(`function ${name}(`);
    const end = source.indexOf("\n}\n", start);
    assert.ok(start >= 0 && end > start, name);
    return source.slice(source.slice(start - 6, start) === "async " ? start - 6 : start, end + 3);
  }).join("\n");
}

function declarations(source, names) {
  return names.map(name => {
    const line = source.split("\n").find(line => new RegExp(`^(let|const) ${name} = `).test(line));
    assert.ok(line, name);
    return line;
  }).join("\n");
}

function handler(id) {
  return section(simple, `$("${id}").addEventListener("click"`, "\n});") + "\n});";
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function element(tag, textContent, className) {
  const children = [];
  const listeners = new Map();
  const node = {
    tag, textContent, className, children, hidden: false, disabled: false,
    classList: { add(name) { node.className = [node.className, name].filter(Boolean).join(" "); } },
    setAttribute() {},
    append(...nodes) { children.push(...nodes); },
    replaceChildren() { children.length = 0; },
    addEventListener(type, cb) { listeners.set(type, cb); },
    input() { listeners.get("input")(); },
    click() { if (!this.disabled) return listeners.get("click")(); },
    querySelector() { return { focus() {} }; },
    querySelectorAll(selector) {
      return children.flatMap(child => [
        ...(child.className?.split(" ").includes(selector.slice(1)) ? [child] : []),
        ...child.querySelectorAll(selector),
      ]);
    },
  };
  return node;
}

// 低8・12：測位と番号発行を保留し、実際のクリックハンドラで操作を重ねる。
{
  const nodes = new Map();
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, element("div"));
    return nodes.get(id);
  };
  const locations = [];
  const issues = [];
  const family = new Function("$", "element", "locations", "issues", [
    functions(core, ["makeGenerationGuard"]),
    "const familyHomePlaceGuard = makeGenerationGuard();",
    section(simple, "let familyPicked = ", "\n// 同じ場所かどうか"),
    functions(simple, [
      "familyStopSearchForm", "familyLocateNearbyStops", "familyStopButtonLabel", "familyBoardFor",
      "renderFamilyBoard", "defaultFamilyLabel", "renderFamilyNames", "familyCollectLabels",
      "clearFamilyInputs", "resetFamilyCode", "expireFamilyCode", "showFamilyCode",
      "invalidateFamilyHandoff", "resetFamilyForm", "openFamilyModal",
    ]),
    ...["family-to-names", "family-back", "family-prepare-handoff", "family-make-code"].map(handler),
    `
    const document = { createElement: element };
    const qrMatrixForText = () => null;
    const data = {};
    const familySearchIconSvg = "", familyNearPinSvg = "";
    const currentPosition = () => locations.shift().promise;
    const familyNearbyStops = position => position.stops;
    const lockBodyScroll = () => {}, unlockBodyScroll = () => {};
    const openBottomView = () => {}, showHomeView = () => {};
    const renderFamilyResults = () => {}, renderFamilyPicked = () => {}, renderFamilyHome = () => {};
    const renderFamilyHomePlace = () => {};
    const buildDestLinkUrl = async dests => "https://example.test/#d=" + dests[0].label;
    const createHandoffCode = () => issues.shift().promise;
    const setTimeout = () => 1, clearTimeout = () => {};
    return { qr: () => familyQrUrl, sent: () => familySentDests, open: openFamilyModal, pick: dest => familyPicked.push(dest) };
    `,
  ].join("\n"))($, element, locations, issues);

  const input = () => $("family-names").querySelectorAll(".family-name-input")[0];
  const nearby = () => $("family-names").querySelectorAll(".family-board-near-btn")[0];
  const results = () => $("family-names").querySelectorAll(".family-board-result-btn");
  const pickDestination = () => {
    family.pick({ name: "行き先", lat: 32.79, lon: 130.71 });
    $("family-to-names").click();
  };

  family.open();
  pickDestination();
  const editBoard = () => $("family-names").querySelectorAll(".family-board-clear")[0].click();
  assert.equal(nearby(), undefined);
  editBoard();
  const firstLocation = deferred();
  locations.push(firstLocation);
  const firstSearch = nearby().click();
  input().value = "待っている間に変えた名前";
  firstLocation.resolve({ stops: [{ name: "近くの停留所" }] });
  await firstSearch;
  assert.equal(input().value, "待っている間に変えた名前");
  assert.deepEqual(results().map(node => node.textContent), ["近くの停留所"]);

  const secondLocation = deferred();
  locations.push(secondLocation);
  const secondSearch = nearby().click();
  $("family-back").click();
  $("family-to-names").click();
  assert.equal($("family-step2").hidden, false);
  secondLocation.resolve({ stops: [{ name: "古い検索結果" }] });
  await secondSearch;
  assert.deepEqual(results(), []);
  editBoard();
  assert.equal(nearby().disabled, false);

  await $("family-prepare-handoff").click();
  const makeCode = $("family-make-code");
  const firstIssue = deferred();
  issues.push(firstIssue);
  const oldRequest = makeCode.click();
  assert.equal(makeCode.disabled, true);

  family.open();
  pickDestination();
  await $("family-prepare-handoff").click();
  const secondIssue = deferred();
  issues.push(secondIssue);
  const newRequest = makeCode.click();
  assert.equal(makeCode.disabled, true);

  const expiresAt = Date.now() + 600_000;
  firstIssue.resolve({ code: "1234", expiresAt });
  await oldRequest;
  assert.equal(makeCode.disabled, true);
  assert.equal($("family-code-text").textContent, "");

  secondIssue.resolve({ code: "5678", expiresAt });
  await newRequest;
  assert.equal($("family-code-text").textContent, "5678");
  assert.equal($("family-code-box").hidden, false);
  assert.equal(makeCode.hidden, true);

  input().value = "買い物";
  input().input();
  assert.equal($("family-handoff-options").hidden, true);
  assert.equal($("family-code-text").textContent, "");
  assert.equal(family.qr(), "");
  assert.equal(family.sent(), null);
  await $("family-prepare-handoff").click();
  assert.equal(family.sent()[0].label, "買い物");
  assert.ok(family.qr().endsWith("買い物"));
  $("family-back").click();
  pickDestination();
  assert.equal(input().value, "買い物");
  await $("family-prepare-handoff").click();
  assert.equal(family.sent().length, 2);
}

// 低9：データ側キャッシュに旧定義があっても取得時に更新し、失敗時は保存済みを返す。
{
  const origin = "https://example.test";
  const key = origin + "/events.json";
  const cached = new Map([[key, "old"]]);
  const handlers = new Map();
  let online = true;
  const store = {
    async match(url) { return cached.has(url) ? new Response(cached.get(url)) : undefined; },
    async put(url, response) { cached.set(url, await response.text()); },
  };
  new Function("self", "caches", "fetch", sw)({
    location: { origin },
    addEventListener: (name, cb) => handlers.set(name, cb),
  }, {
    async open(name) {
      assert.equal(name, "busdoko-data");
      return store;
    },
  }, async () => {
    if (!online) throw new Error("offline");
    return new Response("new");
  });
  async function visit() {
    let response, update;
    handlers.get("fetch")({
      request: new Request(key + "?test=1"),
      respondWith: promise => { response = promise; },
      waitUntil: promise => { update = promise; },
    });
    const value = await (await response).text();
    await update;
    return value;
  }
  assert.equal(await visit(), "new");
  assert.equal(cached.get(key), "new");
  online = false;
  assert.equal(await visit(), "new");
  cached.clear();
  await assert.rejects(visit(), /network unavailable and no cache/);
}

// 低9：「今日は出さない」の保存が失敗しても、当日の表示判定から外れる。
{
  const event = {
    id: "night-bus", from: "2026-12-08", to: "2026-12-09",
    weekdays: [1, 2], showFromMin: 1200, showToMin: 1380,
  };
  const day1 = Date.parse("2026-12-08T21:00:00+09:00");
  const day2 = Date.parse("2026-12-09T21:00:00+09:00");
  let writes = 0;
  const localStorage = {
    getItem: () => JSON.stringify({ [event.id]: "20261207" }),
    setItem() { writes++; throw new Error("storage unavailable"); },
  };
  const api = new Function("localStorage", "event", "element", [
    declarations(core, ["jst", "daySeconds"]),
    declarations(home, ["eventOpenById", "eventDismissKey", "eventDismissedInMemory"]),
    functions(departures, ["serviceDay"]),
    functions(home, [
      "setEventOpen", "eventNowParts", "eventInWindow", "eventDismissedOn",
      "loadEventDismissed", "dismissEventToday", "currentEventPops", "applyEventAccent", "eventTripCard",
    ]),
    `
    const eventsData = { events: [event] };
    const paintEventPop = () => {}, paintSimpleEventPop = () => {};
    const button = (label, cb) => {
      const node = element("button", label);
      node.addEventListener("click", cb);
      return node;
    };
    return { currentEventPops, eventTripCard };
    `,
  ].join("\n"))(localStorage, event, element);
  const [current] = api.currentEventPops(day1);
  assert.equal(current.event, event);
  const [close] = api.eventTripCard(event, current.parts).querySelectorAll(".event-pop-close");
  assert.equal(close.textContent, "今日は出さない");
  close.click();
  assert.equal(writes, 1);
  assert.deepEqual(api.currentEventPops(day1), []);
  assert.equal(api.currentEventPops(day2)[0].event, event);
}

// 低10：同じ発車日時でも便番号の変更は再送する。両方同じなら再送しない。
{
  const upcoming = [Date.parse("2026-12-09T08:00:00+09:00")];
  const posts = [];
  const routes = Promise.withResolvers();
  const refill = new Function("upcoming", "posts", "routes", [
    declarations(core, ["jst"]),
    declarations(push, ["pushLeadOptions"]),
    functions(departures, ["serviceDay"]),
    functions(push, ["leadMinutesOf", "samePushStop", "reconcilePushStops", "resolveDailyAnchor", "refillDailyPush"]),
    `
    const fullLoaded = true;
    const pushRegistration = { pushManager: { async getSubscription() {
      return { toJSON: () => ({ endpoint: "https://example.test/push" }) };
    } } };
    const data = { times: { stop: { weekday: [[480, 0, 0, 2]] } }, routes: ["路線"], heads: ["行き先"] };
    const ensureTimesForStops = async () => true;
    let routeInfoReady = false;
    const ensureRouteInfo = async () => {
      await routes;
      routeInfoReady = true;
    };
    const dailyUpcoming = () => {
      if (!routeInfoReady) throw new Error("運行日が未取得");
      return upcoming.slice();
    };
    const savePushStops = () => {};
    const fetch = async (url, options) => {
      posts.push({ url, method: options.method, body: JSON.parse(options.body) });
      return new Response("{}");
    };
    let pushStops;
    return entry => { pushStops = [entry]; return refillDailyPush(); };
    `,
  ].join("\n"))(upcoming, posts, routes.promise);

  const entry = {
    name: "停留所", id: "stop", anchorId: "stop", kind: "daily", minutes: 480,
    routeName: "路線", headName: "行き先", rtTrip: "old-trip", rtStopId: "old-stop",
    rtSeq: 5, upcoming,
  };
  const pending = refill({ ...entry, trip: 1 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(posts.length, 0);
  routes.resolve();
  await pending;
  assert.equal(posts.length, 1);
  const [{ url, method, body: { stop: sent } }] = posts;
  assert.equal(url, "/api/push/subscribe");
  assert.equal(method, "POST");
  assert.deepEqual(sent.upcoming, upcoming);
  for (const key of ["rtTrip", "rtDate", "rtStopId", "rtSeq"]) assert.ok(!(key in sent), key);

  await refill({ ...entry, trip: 2 });
  assert.equal(posts.length, 1);
}

// 低11：表示用の方面分けと見出し挿入の部分を、カードを識別できる疑似DOMで回す。
{
  const arrangement = section(departures, "  const visible = shown.map", "    const card = element(");
  const draw = new Function("shown", "data", "element", "dayNotStarted", [
    functions(departures, ["runsOn", "busDirectionKey", "directionHeadLabel", "directionHeadingText",
      "groupBusesByDirection", "directionHeadingsForGroups", "departureDirectionSchedule",
      "departureDirectionItems"]),
    `
    const midnight = 0, daySeconds = 86400;
    const selection = {};
    const upcoming = shown;
    const all = shown;
    const targetIds = ["origin"];
    const days = [];
    const foldFlags = shown.map(() => false);
    const list = element("div");
    `,
    arrangement,
    `list.append(element("article", bus.label));
    }
    return list.children.map(node => node.textContent);`,
  ].join("\n"));
  const data = {
    heads: ["A", "B"],
    times: {},
    stops: [{ id: "origin" }, { id: "a" }, { id: "b" }],
    trips: [[[0, 0], [1, 1]], [[0, 0], [2, 1]]],
  };
  const todayA = { index: 0, head: 0, position: 0, day: { key: "today" }, scheduled: 80000, label: "当日A" };
  const todayB = { index: 1, head: 1, position: 0, day: { key: "today" }, scheduled: 81000, label: "当日B" };
  const tomorrowA = { ...todayA, scheduled: 86400, label: "翌日A" };
  const tomorrowB = { ...todayB, scheduled: 87000, label: "翌日B" };
  const next = "翌日の始発";
  assert.deepEqual(draw([todayA, todayB, tomorrowA, tomorrowB], data, element), [
    "A方面", "当日A", "B方面", "当日B", next, "A方面", "翌日A", "B方面", "翌日B",
  ]);
  assert.deepEqual(draw([todayA, tomorrowA], data, element), ["当日A", next, "翌日A"]);
  assert.deepEqual(draw([todayA, tomorrowB], data, element), ["当日A", next, "翌日B"]);
  assert.deepEqual(draw([tomorrowA, tomorrowB], data, element), [next, "A方面", "翌日A", "B方面", "翌日B"]);
  assert.deepEqual(draw([todayA, todayB], data, element, true), [
    "本日の始発", "A方面", "当日A", "B方面", "当日B",
  ]);
}

console.log("test-review10-low: OK（総点検 round 10・低8〜12）");
