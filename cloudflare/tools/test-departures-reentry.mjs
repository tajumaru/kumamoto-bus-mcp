// バス停の発車案内（renderDepartures）と paintRtStatus の相互再入で、
// 見出しアイコンや操作ブロックが二重になる不具合の回帰テスト。
// 2026-12-06 実機（熊高正門前）：運行情報の鮮度が切り替わるタイミングで
// バス停を開くと、読み上げアイコンが2つ、「本日の全便を見る」と
// 「絞り込み」のブロックが二重に出た。
// 仕組み：renderDepartures の途中の paintRtStatus(true) が、鮮度の
// 切り替わりを検知すると renderDepartures を呼び戻す。呼び戻し側が
// 画面を描き終えた後も古い世代が描画を続けると、呼び戻し側が付けた
// アイコン・ブロックの上からもう一度付けて二重になる。修正は、
// paintRtStatus の直後で世代が古くなっていたら描画を打ち切ること。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 本体スクリプトは public/js/ へ分割済み。index.html の読み込み順に
// 連結した JS 全文から対象関数を切り出して検証する（他テストと同じ流儀）。
const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

function sliceLine(marker) {
  const start = html.indexOf(marker);
  assert.ok(start >= 0, `${marker} が無い`);
  return html.slice(start, html.indexOf("\n", start) + 1);
}

// --- 最小の疑似 DOM（renderDepartures が触る範囲だけ） ---
class FakeElement {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.attrs = {};
    this.classes = new Set();
    this.ownText = "";
    this.hidden = false;
    this.disabled = false;
    this.classList = {
      add: (...names) => names.forEach(name => this.classes.add(name)),
      toggle: (name, force) => {
        if (force === undefined ? !this.classes.has(name) : force) this.classes.add(name);
        else this.classes.delete(name);
      },
      contains: name => this.classes.has(name),
    };
  }
  set className(value) {
    this.classes = new Set(String(value).split(/\s+/).filter(Boolean));
  }
  get className() {
    return [...this.classes].join(" ");
  }
  set textContent(value) {
    this.ownText = String(value);
    this.children = [];
  }
  get textContent() {
    if (!this.children.length) return this.ownText;
    return this.children.map(child => child.textContent ?? "").join("");
  }
  set innerHTML(value) { this.ownHtml = value; }
  get innerHTML() { return this.ownHtml ?? ""; }
  get childElementCount() { return this.children.length; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren() { this.children = []; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  addEventListener() {}
  querySelector() { return null; }
}

const countByClass = (el, name) =>
  el.children.filter(child => child.classes?.has(name)).length;

const factory = new Function(
  "document", "window", "realtime", "stopsById", "stopsByName", "data",
  [
    // 実物の部品（core.js / departures.js から切り出し）
    sliceFunction("element"),
    sliceFunction("button"),
    sliceLine("const RT_PREDICTION_TTL"),
    sliceFunction("predictionsLive"),
    "let rtState = \"live\";",
    "const rtStatusText = () => \"状態文\";",
    sliceLine("let rtPainted"),
    sliceLine("let rtFreshPainted"),
    sliceLine("const FILTER_CHIP_LIMIT"),
    sliceFunction("visibleFilterKeys"),
    // 世代管理は共通部品（core.js の makeGenerationGuard）に一本化された
    sliceFunction("makeGenerationGuard"),
    sliceLine("const departureRenderGuard"),
    sliceFunction("nearbyWalkMinutes"),
    sliceFunction("nearbyCatchable"),
    sliceFunction("orderNearbyBuses"),
    sliceLine("const nextDayCardLimit"),
    sliceFunction("nextDayFoldFlags"),
    sliceFunction("busDirectionKey"),
    sliceFunction("directionHeadLabel"),
    sliceFunction("directionHeadingText"),
    sliceFunction("groupBusesByDirection"),
    sliceFunction("directionHeadingsForGroups"),
    sliceFunction("departureDirectionSchedule"),
    sliceFunction("departureDirectionItems"),
    // 状態とスタブ
    "let selection = null;",
    "let fullLoaded = true;",
    "let fullLoadFailed = false;",
    "let fulldayMode = false;",
    "let expressOnly = false;",
    "let headFilter = null;",
    "let platformFilter = null;",
    "let filtersOpen = false;",
    "let headChipsExpanded = false;",
    "let platformChipsExpanded = false;",
    "let speechBuses = [];",
    "let speechSpeaking = false;",
    "let activeBus = null;",
    "const fares = { flat: {} };",
    "const daySeconds = 86400;",
    "const boxes = {};",
    "for (const id of [\"departures\", \"stop-title\", \"stop-notice\", \"stop-head-icons\", \"stop-actions\", \"buses\", \"bus-status\"]) boxes[id] = document.createElement(\"div\");",
    "const $ = id => boxes[id] ?? null;",
    "const kickTripMap = () => {};",
    // 終バス後の取得停止（rtQuietHours）は test-rtquiet が守る。ここでは
    // 常に停止しない側に倒し、再入の固定だけを見る。
    "const rtQuietHours = () => false;",
    "const stopLabel = stop => stop.name;",
    "const romajiNode = () => null;",
    "const shareStop = () => {};",
    "const toggleSpeech = () => {};",
    "const favoriteIconButton = () => { const b = element(\"button\"); b.classList.add(\"icon-btn\", \"fav-icon\"); return b; };",
    "const targetStopIds = () => [\"s1\"];",
    "const ensureStopDepartures = () => null;",
    "const ensureStopDeparturesFirst = () => null;",
    "const scheduleRestLoad = () => {};",
    "const refreshRealtime = async () => {};",
    "const skeletonCard = () => element(\"div\");",
    // ベルの後付け（push.js の renderPushAction と同じ位置・同じ形）
    "const renderPushAction = () => { const bell = element(\"button\"); bell.classList.add(\"icon-btn\", \"push-icon\"); $(\"stop-head-icons\").append(bell); };",
    "let detailUpdates = 0;",
    "const updateDetails = () => { detailUpdates++; };",
    "const renderUsual = () => {};",
    // 便データは固定の2本（行き先違いで絞り込み行も出る形）
    "const nowSec = Date.now() / 1000;",
    "const midnight = Math.floor(nowSec / 86400) * 86400;",
    "const fakeBuses = [0, 1].map(i => ({ index: i, stopId: \"s1\", route: 0, head: i, day: { key: 0 }, scheduled: nowSec + 600 + i * 900, predicted: nowSec + 600 + i * 900, live: false, delay: 0 }));",
    "const matchingBuses = () => ({ matches: fakeBuses, midnight, all: fakeBuses, days: [] });",
    "const fulldayBuses = () => null;",
    "const lastDepartures = () => [];",
    "const firstDepartures = () => [];",
    "const routeBadge = () => null;",
    "const busPlatform = () => \"\";",
    "const headsServedByPlatform = () => new Set();",
    "const platformsServedByHead = () => new Set();",
    "const busMatchesHeadFilter = () => true;",
    "const countdownText = () => \"あと10分\";",
    "const timeText = () => \"07:05\";",
    "const nextDayPrefix = () => \"\";",
    "const delayText = () => \"定刻\";",
    "const appendServiceBadges = () => {};",
    "const routeParts = () => ({ rawRoute: \"H1-1\", routeName: \"H1-1\", via: \"\", chainOnly: false });",
    "const trendNote = () => null;",
    "const cardStopDiffers = () => false;",
    "const clickableCard = () => {};",
    "const showBus = () => {};",
    "const renderFullday = () => {};",
    // 実物
    sliceLine("const UNCONFIRMED_DEPARTURE_WINDOW_SEC"),
    sliceFunction("unconfirmedDeparture"),
    sliceFunction("paintRtStatus"),
    sliceFunction("emptyDayMessage"),
    sliceLine("const jst ="),
    html.slice(html.indexOf("const stopNotice ="), html.indexOf("function stopNoticeVisible")),
    sliceFunction("stopNoticeVisible"),
    sliceFunction("renderDepartures"),
  ].join("\n") +
  "\nreturn { renderDepartures, paintRtStatus, boxes, detailUpdates: () => detailUpdates, select: () => { selection = { stopId: \"s1\" }; } };",
);

function makeEnv() {
  const nowSec = Math.floor(Date.now() / 1000);
  const realtime = { trips: {}, generatedAt: nowSec, feedAt: nowSec, alerts: [] };
  const documentStub = { hidden: false, createElement: tag => new FakeElement(tag) };
  const stopsById = new Map([["s1", { id: "s1", name: "熊高正門前", pf: "" }]]);
  const stopsByName = new Map([["熊高正門前", ["s1"]]]);
  const data = { heads: ["行き先A", "行き先B"], times: {} };
  const env = factory(documentStub, { speechSynthesis: {} }, realtime, stopsById, stopsByName, data);
  env.select();
  return { env, realtime };
}

function assertSingleRender(env, label) {
  const icons = env.boxes["stop-head-icons"];
  assert.equal(countByClass(icons, "fav-icon"), 1, `${label}：☆が1つ`);
  assert.equal(countByClass(icons, "share-icon"), 1, `${label}：共有が1つ`);
  assert.equal(countByClass(icons, "push-icon"), 1, `${label}：ベルが1つ`);
  assert.equal(countByClass(icons, "speech-icon"), 1, `${label}：読み上げが1つだけ（二重に出ない）`);
  const actions = env.boxes["stop-actions"];
  assert.equal(countByClass(actions, "sub-actions"), 1, `${label}：「本日の全便を見る」の行が1つだけ`);
  assert.equal(countByClass(actions, "filters"), 1, `${label}：「絞り込み」のブロックが1つだけ`);
  assert.equal(countByClass(env.boxes["buses"], "bus"), 2, `${label}：バスカードが便の本数どおり`);
}

// --- 1) 鮮度が切り替わらない通常の描画：そのまま1回分 ---
{
  const { env } = makeEnv();
  env.paintRtStatus(); // 定期呼び出しで鮮度フラグを確定させておく
  env.renderDepartures();
  assert.equal(env.detailUpdates(), 0, "鮮度が変わらなければ割り込み描画は走らない");
  assertSingleRender(env, "通常描画");
  assert.equal(env.boxes["stop-notice"].hidden, true, "対象外の停留所 s1 では非停車案内を表示しない");
}

// --- 2) 描画の途中で鮮度が切れる（paintRtStatus が呼び戻す）：二重にならない ---
{
  const { env, realtime } = makeEnv();
  env.paintRtStatus(); // 鮮度ありでフラグ確定
  realtime.feedAt = Math.floor(Date.now() / 1000) - 1000; // フィードが止まって鮮度が切れる
  env.renderDepartures(); // 途中の paintRtStatus が切り替わりを検知して呼び戻す
  assert.equal(env.detailUpdates(), 1, "鮮度の切り替わりで割り込み描画が1回走った");
  assertSingleRender(env, "再入描画");
}

console.log("test-departures-reentry: ok");
