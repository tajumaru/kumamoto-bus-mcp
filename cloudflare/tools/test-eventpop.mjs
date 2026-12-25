// 期間限定のイベントポップ（第1弾：深夜バス／第2弾：城下まち
// ナイトライン）のテスト。
// - 同梱データ events.json の形（期間・曜日・時間帯・注記・便の並び）
// - 時刻表データ data.json との照合（案内文だけの1便を除く9便が
//   実在し、12月の金曜・土曜に運行すること。案内文の便は時刻表に
//   無いことを固定する）
// - 画面側の出す条件（eventNowParts／eventInWindow：サービス日で
//   考え、期間内・金曜/土曜・時間帯の時だけ。閉じた日は
//   eventDismissedOn で出さない）
// - ナイトラインは時刻表の便を持たない案内だけのイベントで、
//   深夜バスと同じ12月の金・土に出し、最終便の2:20過ぎまで出す。
//   閉じる記録はイベントごとに効く
// - 配線（置き場・描画・SW・CSS）を index.html・各JS・CSS・sw.js で見る
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pruneEvents } from "./prune-events.mjs";

const eventsJson = JSON.parse(
  await readFile(new URL("../public/events.json", import.meta.url), "utf8"));
const dataJson = JSON.parse(
  await readFile(new URL("../public/data.json", import.meta.url), "utf8"));
const homeSource = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
const simpleSource = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
const departuresSource = await readFile(new URL("../public/js/departures.js", import.meta.url), "utf8");
const coreSource = await readFile(new URL("../public/js/core.js", import.meta.url), "utf8");
const indexSource = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const styleSource = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const swSource = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");

// --- 同梱データの形 ---
const event = eventsJson.events?.[0];
{
  assert.equal(typeof eventsJson.checkedAt, "string", "確認日が無い");
  assert.ok(eventsJson.source.includes("深夜バス"), "出典が深夜バスの案内ではない");
  assert.ok(event, "イベントが無い");
  assert.equal(event.id, "shinya-bus-202612");
  assert.equal(event.title, "深夜バス");
  assert.equal(event.from, "2026-12-01");
  assert.equal(event.to, "2026-12-31");
  assert.deepEqual(event.weekdays, [4, 5], "金曜(4)・土曜(5)だけのはず");
  assert.equal(event.showFromMin, 900, "出すのは15:00からのはず");
  assert.equal(event.showToMin, 1500, "出すのは25:00までのはず");
  assert.ok(event.notes.some(note => note.includes("通常の2倍")), "運賃2倍の注記が無い");
  const items = event.items;
  assert.equal(items.length, 10, "公式案内どおり10便のはず");
  let prev = -1;
  for (const item of items) {
    assert.ok(item.company && item.fromLabel && item.head, `必須項目が欠けている: ${JSON.stringify(item)}`);
    const [h, m] = item.dep.split(":").map(Number);
    assert.equal(item.minutes, h * 60 + m, `dep と minutes が食い違う: ${item.dep}`);
    assert.ok(item.minutes >= prev, "発時刻順に並んでいない");
    prev = item.minutes;
    if (!item.infoOnly) assert.ok(item.stopName, `時刻表につなぐ便に stopName が無い: ${item.head}`);
  }
  const infoOnly = items.filter(item => item.infoOnly);
  assert.equal(infoOnly.length, 1, "案内文だけの便は1便だけのはず");
  assert.equal(infoOnly[0].company, "熊本都市バス");
  assert.equal(infoOnly[0].head, "三山荘");
  assert.ok(infoOnly[0].note.includes("小峯京塚線"), "路線名の注記が無い");
  assert.ok(infoOnly[0].note.includes("12/30〜1/3"), "年末年始の運休注記が無い");
}

// --- 画面側の純関数（core.js・departures.js・home.js から切り出し） ---
function sliceBetween(source, startMark, endMark) {
  const start = source.indexOf(startMark);
  assert.ok(start >= 0, `${startMark} が無い`);
  const end = source.indexOf(endMark, start);
  assert.ok(end >= 0, `${endMark} が無い`);
  return source.slice(start, end + endMark.length);
}
const NL = String.fromCharCode(10);
const FEND = NL + "}" + NL;
// 初回失敗からの復旧、表示復帰時の描画と再取得、重複する通信の抑制。
{
  let now = 1_700_000_000_000;
  let fetches = 0;
  let paints = 0;
  let simplePaints = 0;
  let tick;
  const listeners = new Map();
  const document = {
    hidden: false,
    addEventListener: (name, fn) => listeners.set(name, fn),
  };
  const window = { addEventListener: document.addEventListener };
  const getJson = async url => {
    assert.equal(url, "./events.json");
    fetches++;
    if (fetches === 1 || fetches === 3) throw new Error("offline");
    return { events: [{ id: `event-${fetches}` }] };
  };
  const run = new Function(
    "document", "window", "getJson", "setInterval", "Date", "simpleMode",
    "paintEventPop", "paintSimpleEventPop", "paintNorukumaHitokoto",
    [
      ...["let eventsData", "let eventsLoading", "let lastEventFetchAt", "const eventFetchCooldownMs"]
        .map(name => sliceBetween(homeSource, name, ";")),
      sliceBetween(homeSource, "async function loadEventPop", FEND),
      homeSource.slice(homeSource.indexOf("function paintEventPops()")),
      "return () => eventsData;",
    ].join(NL),
  );
  const currentData = run(document, window, getJson, (fn, ms) => {
    assert.equal(ms, 5 * 60 * 1000);
    tick = fn;
  }, { now: () => now }, true, () => paints++, () => simplePaints++, () => {});

  listeners.get("DOMContentLoaded")();
  await Promise.resolve();
  assert.equal(currentData(), null);
  now += 5 * 60 * 1000;
  document.hidden = true;
  tick();
  listeners.get("visibilitychange")();
  listeners.get("pageshow")();
  assert.equal(fetches, 1);
  assert.equal(paints, 1);

  document.hidden = false;
  tick();
  await Promise.resolve();
  assert.equal(currentData().events[0].id, "event-2", "5分更新で初回失敗を再試行する");

  now += 30_000;
  listeners.get("visibilitychange")();
  listeners.get("pageshow")();
  assert.equal(paints, 5, "通信を待たずに復帰時に再描画する");
  assert.equal(fetches, 3, "復帰イベントが重なっても取得は1回");
  await Promise.resolve();
  assert.equal(currentData().events[0].id, "event-2", "取得失敗時は前回の定義を使う");

  listeners.get("pageshow")();
  assert.equal(fetches, 3, "直近の取得から30秒以内は追加通信しない");
  now += 30_000;
  listeners.get("pageshow")();
  await Promise.resolve();
  assert.equal(currentData().events[0].id, "event-4", "復帰後に新しい定義に追随する");
  assert.equal(simplePaints, 0, "かんたんホームではイベントを描かない");
}

const clientFactory = new Function(
  [
    sliceBetween(coreSource, "const jst", ";"),
    sliceBetween(coreSource, "const daySeconds", ";"),
    sliceBetween(departuresSource, "function serviceDay", FEND),
    sliceBetween(departuresSource, "function runsOn", FEND),
    sliceBetween(homeSource, "function eventNowParts", FEND),
    sliceBetween(homeSource, "function eventInWindow", FEND),
    sliceBetween(homeSource, "function eventDismissedOn", FEND),
    "return { serviceDay, runsOn, eventNowParts, eventInWindow, eventDismissedOn };",
  ].join(NL),
);
const { serviceDay, runsOn, eventNowParts, eventInWindow, eventDismissedOn } = clientFactory();

// ホームゲームの表示期間と、取得済み・次回デプロイのデータからの除去。
const match = eventsJson.events.find(({ id }) => id === "roasso-kanazawa-20261213");
{
  assert.equal(match.kind, "notice");
  assert.equal(match.style, "matchday");
  assert.ok(eventsJson.events.filter(event => event !== match).every(event => event.style === undefined));
  assert.equal(match.expiresOn, match.to);
  assert.match(match.accent ?? "", /^#[0-9a-f]{6}$/i, "ロアッソ戦にはチームカラーの差し色が付いている");
  const readEvents = new Function("eventsData", "eventNowParts", "eventInWindow",
    "eventDismissedOn", [
      "const loadEventDismissed = () => ({});",
      sliceBetween(homeSource, "function currentEventPops", FEND),
      "return currentEventPops;",
    ].join(NL));
  const loaded = structuredClone(eventsJson);
  const current = readEvents(loaded, eventNowParts, eventInWindow, eventDismissedOn);
  for (const [iso, visible, retained] of [
    ["2026-12-10T02:59:59+09:00", false, true],
    ["2026-12-10T03:00:00+09:00", true, true],
    ["2026-12-13T13:00:00+09:00", true, true],
    ["2026-12-14T02:59:59+09:00", true, true],
    ["2026-12-14T03:00:00+09:00", false, false],
  ]) {
    const now = Date.parse(iso);
    assert.equal(current(now).some(({ event }) => event.id === match.id), visible, iso);
    assert.equal(loaded.events.some(({ id }) => id === match.id), retained, iso);
    const deployed = pruneEvents(eventsJson, now);
    assert.deepEqual(deployed, retained ? eventsJson.events : eventsJson.events.filter(event => event !== match));
  }
  // オフライン時に取得される旧版の定義も翌運行日に再表示しない。
  loaded.events = structuredClone(eventsJson.events);
  // 試合終了後の翌運行日にはホームに告知が出ない。
  assert.deepEqual(current(Date.parse("2026-12-14T03:00:00+09:00")), []);
  assert.ok(!loaded.events.some(({ id }) => id === match.id));
}

// --- 出す条件の境界 ---
{
  const at = text => Date.parse(text);
  const visible = text => eventInWindow(event, eventNowParts(at(text)));
  // 金曜 2026-12-11：15:00 から出す。
  assert.equal(visible("2026-12-11T14:59:00+09:00"), false, "金曜14:59では出さないはず");
  assert.equal(visible("2026-12-11T15:00:00+09:00"), true, "金曜15:00で出すはず");
  assert.equal(visible("2026-12-11T23:59:00+09:00"), true, "金曜23:59で出すはず");
  // 0時台は前日のサービス日（金曜分）として扱い、25:00で消える。
  assert.equal(visible("2026-12-12T00:30:00+09:00"), true, "土曜0:30は金曜分として出すはず");
  assert.equal(visible("2026-12-12T00:59:00+09:00"), true, "土曜0:59は金曜分として出すはず");
  assert.equal(visible("2026-12-12T01:00:00+09:00"), false, "25:00で消えるはず");
  // 土曜の夕方も出す。日曜0時台は土曜分として出す。
  assert.equal(visible("2026-12-12T15:00:00+09:00"), true, "土曜15:00で出すはず");
  assert.equal(visible("2026-12-13T00:30:00+09:00"), true, "日曜0:30は土曜分として出すはず");
  assert.equal(visible("2026-12-13T15:00:00+09:00"), false, "日曜の昼は出さないはず");
  // 平日・期間外は出さない。
  assert.equal(visible("2026-12-10T15:00:00+09:00"), false, "木曜は出さないはず");
  assert.equal(visible("2026-12-07T15:00:00+09:00"), false, "月曜は出さないはず");
  assert.equal(visible("2026-12-30T15:00:00+09:00"), false, "年末の水曜は出さないはず");
  assert.equal(visible("2026-11-27T15:00:00+09:00"), false, "期間前（11月の金曜）は出さないはず");
  assert.equal(visible("2027-01-01T15:00:00+09:00"), false, "期間後（1月の金曜）は出さないはず");
  assert.equal(visible("2026-12-25T15:00:00+09:00"), true, "12/25（金）で出すはず");
  assert.equal(visible("2026-12-26T15:00:00+09:00"), true, "12/26（土）で出すはず");
  // サービス日の切り替えそのもの。
  const parts = eventNowParts(at("2026-12-12T00:30:00+09:00"));
  assert.equal(parts.key, "20261211", "0時台は前日のサービス日のはず");
  assert.equal(parts.weekday, 4, "金曜のはず");
  assert.equal(parts.minutes, 1470, "24:30 は 1470 分のはず");
  const evening = eventNowParts(at("2026-12-11T15:00:00+09:00"));
  assert.equal(evening.key, "20261211");
  assert.equal(evening.minutes, 900);
  // 閉じた日は出さない（記録はサービス日単位）。
  assert.equal(eventDismissedOn({ "shinya-bus-202612": "20261211" }, event, "20261211"), true,
    "閉じた日は出さないはず");
  assert.equal(eventDismissedOn({ "shinya-bus-202612": "20261211" }, event, "20261212"), false,
    "翌日はまた出すはず");
  assert.equal(eventDismissedOn(null, event, "20261211"), false);
  assert.equal(eventDismissedOn({}, null, "20261211"), false);
}

// --- 第2弾：城下まちナイトライン（案内だけのイベント） ---
const nightline = eventsJson.events?.[1];
{
  assert.ok(nightline, "2件目のイベントが無い");
  assert.equal(nightline.id, "nightline-202612");
  assert.equal(nightline.kind, "notice", "案内だけのイベントのはず");
  assert.equal(nightline.title, "城下まちナイトライン");
  assert.equal(nightline.from, "2026-12-01");
  assert.equal(nightline.to, "2026-12-31");
  assert.deepEqual(nightline.weekdays, [4, 5], "金曜(4)・土曜(5)だけのはず");
  assert.equal(nightline.showFromMin, 900, "出すのは15:00からのはず");
  assert.equal(nightline.showToMin, 1590, "最終便（2:20）の過ぎまで出すはず");
  assert.ok(!nightline.items?.length, "時刻表の便は持たないはず（案内のみ）");
  assert.ok(nightline.entryLabel.includes("ナイトライン"), "入り口の文言が無い");
  assert.ok(nightline.heading.includes("城下まちナイトライン"), "案内の見出しが無い");
  const texts = (nightline.lines ?? []).map(line => line.text);
  assert.ok(texts.some(t => t.includes("乗合タクシー") && t.includes("一律1,500円")),
    "乗合タクシーと運賃の説明が無い");
  assert.ok(texts.some(t => t.includes("健軍方面") && t.includes("0:35〜2:20")),
    "健軍方面の目安が無い");
  assert.ok(texts.some(t => t.includes("戸島西方面") && t.includes("0:30〜2:15")),
    "戸島西方面の目安が無い");
  assert.ok(texts.some(t => t.includes("乗れるのは通町筋だけ")),
    "「乗れるのは通町筋だけ」の一文が無い");
  assert.ok(nightline.notes.some(note => note.includes("黄色い看板")),
    "乗り場の目印の注記が無い");

  // 出す条件：深夜バスと同じ12月の金・土（サービス日基準）。
  const at = text => Date.parse(text);
  const nVisible = text => eventInWindow(nightline, eventNowParts(at(text)));
  assert.equal(nVisible("2026-12-11T14:59:00+09:00"), false, "金曜14:59では出さないはず");
  assert.equal(nVisible("2026-12-11T15:00:00+09:00"), true, "金曜15:00で出すはず");
  assert.equal(nVisible("2026-12-12T00:30:00+09:00"), true, "土曜0:30は金曜分として出すはず");
  assert.equal(nVisible("2026-12-12T15:00:00+09:00"), true, "土曜15:00で出すはず");
  assert.equal(nVisible("2026-12-13T00:30:00+09:00"), true, "日曜0:30は土曜分として出すはず");
  // 深夜バスが消える25:00を過ぎても、最終便の2:20までは出す。
  assert.equal(nVisible("2026-12-13T01:30:00+09:00"), true, "日曜1:30（土曜分）でも出すはず");
  assert.equal(nVisible("2026-12-13T02:20:00+09:00"), true, "日曜2:20（土曜分）でも出すはず");
  assert.equal(nVisible("2026-12-13T02:30:00+09:00"), false, "26:30で消えるはず");
  // 平日・期間外は出さない。
  assert.equal(nVisible("2026-12-10T15:00:00+09:00"), false, "木曜は出さないはず");
  assert.equal(nVisible("2026-12-07T15:00:00+09:00"), false, "月曜は出さないはず");
  assert.equal(nVisible("2026-11-27T15:00:00+09:00"), false, "期間前（11月の金曜）は出さないはず");
  assert.equal(nVisible("2027-01-01T15:00:00+09:00"), false, "期間後（1月の金曜）は出さないはず");
  // 閉じる記録はイベントごとに効く（深夜バスを閉じても出る）。
  assert.equal(eventDismissedOn({ "nightline-202612": "20261211" }, nightline, "20261211"), true,
    "閉じた日は出さないはず");
  assert.equal(eventDismissedOn({ "nightline-202612": "20261211" }, nightline, "20261212"), false,
    "翌日はまた出すはず");
  assert.equal(eventDismissedOn({ "shinya-bus-202612": "20261211" }, nightline, "20261211"), false,
    "深夜バスを閉じてもナイトラインは出すはず");
}

// --- 時刻表データとの照合 ---
{
  const stopIdsByName = new Map();
  dataJson.stops.forEach((stop, index) => {
    if (!stopIdsByName.has(stop.name)) stopIdsByName.set(stop.name, []);
    stopIdsByName.get(stop.name).push(stop.id);
  });
  const dayOf = key => serviceDay(Date.parse(
    `${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6, 8)}T00:00:00+09:00`) / 1000);
  const friday = dayOf("20261211");
  const saturday = dayOf("20261212");
  const matchingGroups = item => {
    const groups = new Set();
    for (const stopId of stopIdsByName.get(item.stopName) ?? []) {
      for (const [group, rows] of Object.entries(dataJson.times[stopId] ?? {})) {
        for (const [minutes, , head] of rows) {
          if (minutes === item.minutes && dataJson.heads[head] === item.head) groups.add(Number(group));
        }
      }
    }
    return [...groups];
  };
  for (const item of event.items) {
    if (item.infoOnly) {
      // 都市バスの三山荘行き24:00発は、時刻表データに便が無い
      // （先行調査で確認済み）。データ側に便が入ったら、案内文
      // 扱いをやめて時刻表につなぐよう、この固定が気づかせる。
      const ids = stopIdsByName.get("桜町バスターミナル") ?? [];
      let found = false;
      for (const stopId of ids) {
        for (const rows of Object.values(dataJson.times[stopId] ?? {})) {
          for (const [minutes, , head] of rows) {
            if (minutes === item.minutes && dataJson.heads[head] === item.head) found = true;
          }
        }
      }
      assert.equal(found, false, "三山荘行き24:00発が時刻表に入った。infoOnly を見直すこと");
      continue;
    }
    const groups = matchingGroups(item);
    assert.ok(groups.length, `時刻表に便が無い: ${item.company} ${item.dep} ${item.head}行き`);
    assert.ok(groups.some(g => runsOn(dataJson.groups[g], friday)),
      `金曜に運行しない: ${item.company} ${item.dep} ${item.head}行き`);
    assert.ok(groups.some(g => runsOn(dataJson.groups[g], saturday)),
      `土曜に運行しない: ${item.company} ${item.dep} ${item.head}行き`);
  }
}

// --- 一覧を作り直す条件（通常） ---
{
  function element(tag, text) {
    return {
      tag,
      text,
      children: [],
      style: { props: {}, setProperty(k, v) { this.props[k] = v; } },
      classList: { add() {} },
      setAttribute(key, value) { this[key] = value; },
      addEventListener(_type, handler) { this.click = handler; },
      append(child) { this.children.push(child); },
      replaceChildren() { this.children.length = 0; },
    };
  }
  const duty = element("button");
  const boxes = { "event-pop": element("div"), "header-duty": duty,
    "nightbus-modal": element("div"), "nightbus-content": element("div"),
    "nightbus-title": element("p"), "nightbus-close": element("button") };
  boxes["nightbus-modal"].hidden = true;
  const normal = boxes["event-pop"];
  const label = new Function([
    sliceBetween(departuresSource, "const jpHolidays", "]);"),
    sliceBetween(homeSource, "function dutyCardLabel", FEND),
    "return dutyCardLabel;",
  ].join(NL))();
  let localTime = new Date("2026-12-15T12:00");
  let dutyOpened = false;
  let available = false;
  const renderers = new Function("availableDutyData", "currentDutyCardLabel", "openDutyEntry", "$", "element", "button", "readCurrents", "localStorage",
    "eventDirectionsButton", "openEventDirections", "lockBodyScroll", "unlockBodyScroll", "openEventTrip", [
    "let nightBusOpener = null;",
    "let eventListOpen = false; function updateNoticeShelf() {}",
    "const eventOpenById = {};",
    "const eventDismissKey = 'dismissed';",
    homeSource.match(/^const eventDismissedInMemory = .*;$/m)[0],
    "const currentEventPops = readCurrents;",
    sliceBetween(homeSource, "function eventIsOpen", FEND),
    sliceBetween(homeSource, "function setEventOpen", FEND),
    sliceBetween(homeSource, "function eventDetailsOpen", FEND),
    sliceBetween(homeSource, "function setEventDetailsOpen", FEND),
    sliceBetween(homeSource, "function loadEventDismissed", FEND),
    sliceBetween(homeSource, "function dismissEventToday", FEND),
    sliceBetween(homeSource, "function eventPopRow", FEND),
    sliceBetween(homeSource, "const eventPopSignatures", ";"),
    sliceBetween(homeSource, "function prepareEventPop", FEND),
    'const dutyDayKeys = () => ({ today: "2026-12-18" });',
    "const homeVisible = () => true;",
    sliceBetween(homeSource, "let dutyCardDay", FEND),
    sliceBetween(homeSource, "function renderEventPop", FEND),
    sliceBetween(homeSource, "function applyEventAccent", FEND),
    sliceBetween(homeSource, "function eventTripCard", FEND),
    sliceBetween(homeSource, "function openNightBus", FEND),
    sliceBetween(homeSource, "function closeNightBus", FEND),
    sliceBetween(homeSource, "function eventNoticeCard", FEND),
    sliceBetween(homeSource, "function eventMatchdayCard", FEND),
    sliceBetween(homeSource, "function eventNoticePanel", FEND),
    sliceBetween(homeSource, "function appendEventOfficialLink", FEND),
    "return paintEventPop;",
  ].join(NL));
  let definition = event;
  let now = Date.parse("2026-12-11T15:00:00+09:00");
  const stored = new Map();
  const testButton = (label, handler) => {
    const node = element("button", label);
    node.addEventListener("click", handler);
    return node;
  };
  let searched;
  let tripOpened;
  const paint = renderers(async () => available, () => label(localTime), () => { dutyOpened = true; }, id => boxes[id], element, testButton, () => {
    const parts = eventNowParts(now);
    const dismissed = JSON.parse(stored.get("dismissed") ?? "{}");
    return [definition].flat()
      .filter(candidate => eventInWindow(candidate, parts)
        && !eventDismissedOn(dismissed, candidate, parts.key))
      .map(candidate => ({ event: candidate, parts }));
  }, {
    getItem: key => stored.get(key),
    setItem: (key, value) => stored.set(key, value),
  }, destination => element("button", destination.name), destination => { searched = destination; },
  () => {}, () => {}, item => { tripOpened = item; });

  paint();
  // 深夜バス：通常側の顔は帯だけ。帯を押すとポップアップに便が並び、
  // 行を押すとポップアップが閉じて便につながる。
  const [band, bandDismiss] = normal.children[0].children;
  assert.equal(band.tag, "button");
  assert.equal(bandDismiss.text, "今日は出さない");
  const nightModal = boxes["nightbus-modal"];
  assert.equal(nightModal.hidden, true);
  band.click();
  assert.equal(nightModal.hidden, false, "帯を押すとポップアップが開く");
  const nightList = boxes["nightbus-content"].children[0];
  assert.equal(nightList.children.length, event.items.length, "ポップアップに便が並ぶ");
  nightList.children[0].click();
  assert.equal(tripOpened, event.items[0], "行を押すと便につながる");
  assert.equal(nightModal.hidden, true, "行を押すとポップアップが閉じる");
  const [card] = normal.children;
  now += 5 * 60 * 1000;
  definition = structuredClone(event);
  paint();
  assert.equal(normal.children[0], card, "通常側のカードを残す");

  definition.items[0].head = "変更後";
  paint();
  assert.notEqual(normal.children[0], card, "通常側も定義の変更を反映する");
  normal.children[0].children[1].click();
  assert.equal(normal.hidden, true);
  assert.equal(normal.children.length, 0);
  now = Date.parse("2026-12-12T15:00:00+09:00");
  paint();
  assert.equal(normal.hidden, false, "次の対象日には通常側が再表示される");
  now = Date.parse("2026-12-13T01:00:00+09:00");
  paint();
  assert.equal(normal.hidden, true, "終了時刻で通常側が消える");

  definition = match;
  now = Date.parse("2026-12-13T13:00:00+09:00");
  paint();
  const matchCard = normal.children[0];
  const [main, foot] = matchCard.children;
  assert.equal(main.tag, "button");
  const [content, chip] = main.children;
  // 顔に出るのは見出し4点だけ。詳細は開くまで出さない（試作A）。
  assert.deepEqual(content.children.map(child => child.text), [
    "ホームゲーム開催！", match.heading, match.lines[0].text.split("｜")[0],
    match.destination.name,
  ]);
  assert.equal(chip.tag, "span");
  assert.equal(chip.text, "タップで行き方を調べる");
  const [more, dismiss] = foot.children;
  assert.equal(more.text, "くわしく見る");
  assert.equal(dismiss.tag, "button");
  assert.equal(dismiss.text, "今日は出さない");
  assert.equal(searched, undefined);
  main.click();
  assert.equal(searched, match.destination);
  // 「くわしく見る」で詳細（残りの行・注意・公式リンク）が開く。
  more.click();
  const openCard = normal.children[0];
  assert.notEqual(openCard, matchCard, "開くとカードを作り直す");
  assert.equal(openCard.children.length, 3);
  const detailsBox = openCard.children[1];
  assert.deepEqual(detailsBox.children.slice(0, -1).map(child => child.text), [
    ...match.lines.slice(1).map(line => line.text), ...match.notes,
  ]);
  assert.equal(detailsBox.children.at(-1).children[0].tag, "a");
  assert.equal(detailsBox.children.at(-1).children[0].href, match.officialUrl);
  assert.equal(openCard.children[2].children[0].text, "閉じる");

  for (const [lines, expected] of [
    [undefined, []],
    [[{}], []],
    [[{ text: "キックオフのみ" }], ["キックオフのみ"]],
    [[{ text: "｜会場のみ" }], ["会場のみ"]],
    [[{ text: "キックオフ｜会場" }], ["キックオフ", "会場"]],
  ]) {
    definition = { ...match, title: "試合名", heading: undefined, destination: undefined,
      lines, notes: undefined, officialUrl: undefined };
    paint();
    const [main, foot] = normal.children[0].children;
    assert.equal(main.tag, "div");
    assert.equal(main.children.length, 1);
    assert.deepEqual(main.children[0].children.map(child => child.text),
      ["ホームゲーム開催！", "試合名", ...expected]);
    assert.equal(foot.children.length, 1, "詳細が無い定義では「くわしく見る」を出さない");
    assert.equal(foot.children[0].text, "今日は出さない");
  }
  definition = match;
  paint();
  let stopped = false;
  normal.children[0].children.at(-1).children.at(-1)
    .click({ stopPropagation() { stopped = true; } });
  assert.ok(stopped);
  assert.ok(normal.hidden);
  assert.equal(JSON.parse(stored.get("dismissed"))[match.id], "20261213");
  now = Date.parse("2026-12-14T15:00:00+09:00");
  definition = ["a", "b"].map(id => ({ ...match, id, style: "christmas",
    from: "2026-12-14", to: "2026-12-25", expiresOn: "2026-12-25", weekdays: [0],
    showFromMin: 0, showToMin: 1440 }));
  paint();
  assert.equal(normal.children.length, 1);
  normal.children[0].click();
  assert.equal(normal.children.length, definition.length + 1);
  localTime = new Date("2026-12-18T17:00");
  await paint();
  assert.equal(normal.children.length, definition.length + 1);
  assert.equal(duty.hidden, true);
  const firstEvent = normal.children[1];
  available = true;
  await paint();
  assert.equal(normal.children.length, definition.length + 1);
  assert.equal(normal.children[1], firstEvent, "当番医の表示でイベントを作り直さない");
  assert.equal(duty.hidden, false);
  assert.equal(duty.textContent, "＋ 週末の\n当番医");
  assert.equal(duty["aria-label"], "週末の当番医");
  normal.children[0].click();
  assert.equal(normal.children.length, 1);
  duty.onclick();
  assert.ok(dutyOpened);
  available = false;
  await paint();
  assert.equal(duty.hidden, true);
  assert.equal(normal.children.length, 1, "受付終了後はお知らせだけ残す");
  available = true;

  definition = [];
  for (const [time, expected] of [
    ["2026-12-18T16:59", ""],
    ["2026-12-18T17:00", "週末の当番医"],
    ["2026-12-19T00:00", "週末の当番医"],
    ["2026-12-20T23:59", "週末の当番医"],
    ["2026-12-22T12:00", ""],
    ["2026-11-03T12:00", "当番医"],
    ["2026-12-30T12:00", "年末年始の当番医"],
    ["2027-01-01T17:00", "年末年始の当番医"],
    ["2027-01-03T23:59", "年末年始の当番医"],
    ["2027-01-04T00:00", ""],
  ]) {
    localTime = new Date(time);
    await paint();
    assert.equal(normal.hidden, true, time);
    assert.equal(normal.children.length, 0, time);
    assert.equal(duty.hidden, !expected, time);
    if (expected) {
      assert.equal(duty["aria-label"], expected, time);
      assert.equal(duty.textContent, expected === "当番医" ? "＋ 当番医" : `＋ ${expected.slice(0, -3)}\n当番医`, time);
    }
  }
}

// --- 配線と文言 ---
{
  const header = indexSource.match(/<header>([^]*?)<\/header>/)[1];
  assert.match(header, /<div class="temp-row">[^]*?<button type="button" id="header-duty" hidden><\/button>\s*<\/div>/);
  assert.ok(indexSource.includes('id="event-pop"'), "通常モードの置き場が無い");
  assert.doesNotMatch(indexSource, /id="simple-event"/);
  assert.ok(indexSource.includes('id="nightbus-modal"'), "深夜バスのポップアップが無い");
  assert.ok(indexSource.includes('id="nightbus-content"'), "深夜バスのポップアップの中身の置き場が無い");
  for (const name of ["event-night", "event-night-band", "event-night-title",
    "event-night-lead", "event-night-chip", "event-night-close"]) {
    assert.ok(styleSource.includes(`.${name}`), `${name} のCSSが無い`);
  }
  // 色つきカードのボタンは全体の button:hover（ベージュ）を打ち消す。
  // クラス名は home.js で実際に使っている名前と突き合わせる
  // （v304 で名前を取り違えて空振りした教訓）。
  for (const name of ["event-matchday-main", "event-matchday-more", "event-matchday-close",
    "event-night-band", "event-night-close"]) {
    assert.ok(styleSource.includes(`.${name}:hover`), `${name} の hover 打ち消しが無い`);
    assert.ok(homeSource.includes(name), `${name} が home.js で使われていない`);
  }
  assert.ok(homeSource.includes('getJson("./events.json")'), "events.json の読み込みが無い");
  assert.ok(homeSource.includes("function paintEventPop"), "通常モードの描画が無い");
  assert.doesNotMatch(homeSource, /paintSimpleEventPop|simple-event/);
  assert.ok(homeSource.includes("function openEventTrip"), "便へのつなぎが無い");
  assert.ok(homeSource.includes("function currentEventPops"), "複数イベントの選出が無い");
  assert.ok(homeSource.includes('event.kind === "notice"'), "案内イベントの振り分けが無い");
  assert.ok(homeSource.includes("function eventNoticeCard"), "通常モードの案内カードが無い");
  for (const name of ["event-matchday", "event-matchday-main", "event-matchday-content", "event-matchday-label",
    "event-matchday-heading", "event-matchday-kickoff", "event-matchday-venue",
    "event-matchday-detail", "event-matchday-chip", "event-matchday-close", "event-matchday-official",
    "event-matchday-details", "event-matchday-more", "event-matchday-foot"]) {
    assert.ok(styleSource.includes(`.${name}`), `${name} のCSSが無い`);
  }
  assert.ok(styleSource.includes(".event-notice-panel"), "案内枠のCSSが無い");
  assert.ok(styleSource.includes(".event-notice-entry"), "案内の入り口のCSSが無い");
  assert.ok(homeSource.includes("今日は出さない"), "閉じる操作の文言が無い");
  assert.ok(homeSource.includes("kumamoto-bus-event-dismissed"), "閉じた日の記録先が無い");
  assert.doesNotMatch(simpleSource, /paintSimpleEventPop|simple-event/);
  assert.ok(styleSource.includes(".event-pop-row {"), "ポップのCSSが無い");
  assert.ok(swSource.includes('"/events.json"'), "SW のデータ一覧に events.json が無い");
}

console.log("test-eventpop: ok");
