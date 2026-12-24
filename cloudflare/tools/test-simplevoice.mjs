// かんたんモードの音声アシスタントのテスト。音声認識そのものは
// 自動テストできないため、認識後の流れを検証する：声の候補から
// 行き先が定まるか（定まらなければ大きな候補ボタンへ）、出発地の
// 決め方（現在地の最寄り→いつものバス停）、行き先側のバス停ID群、
// 読み上げ文、そして声で聞いた語から結果表示までの流れ。
// 声の入口はマイク1つに統一され、解決はバス停→場所の順
// （startSimpleVoiceUnified）であることもここで検証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 本体スクリプトは public/js/ へ分割済み。検査対象は index.html と、
// <script src> の読み込み順に連結した JS 全文とする（他のテストと同方式）。
const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const simpleJs = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");

function sliceFunction(name) {
  let start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  // async 関数は接頭辞ごと切り出す（await が構文エラーになるため）。
  if (html.slice(start - 6, start) === "async ") start -= 6;
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

const categoryStart = html.indexOf("const poiCategoryWords =");
assert.ok(categoryStart >= 0);
const categoryKey = new Function(
  html.slice(categoryStart, html.indexOf("\n};", categoryStart) + 3) +
  sliceFunction("poiCategoryWordMatch") + sliceFunction("poiCategoryKeyForQuery") +
  "return poiCategoryKeyForQuery;"
)();

const place = (label, tier, lat = 32.8, lon = 130.7) =>
  ({ name: label, label, display_name: label, lat, lon, matchTier: tier });

// 依存（$・検索・現在地・発車計算・描画・読み上げ）をモックし、
// かんたん音声の関数群を切り出して評価するハーネス。
function makeHarness(overrides = {}) {
  const calls = { spoken: [], renders: 0, openedStops: [], resultsRendered: 0, placeSearches: 0 };
  const nodes = {};
  const mocks = {
    $: id => nodes[id] ??= {
      scrollIntoView() { calls.target = id; },
      replaceChildren() { this.children = []; },
      append(child) { this.children.push(child); },
    },
    element: (tag, label, className) => ({
      tag, label, className, addEventListener(type, fn) { this[type] = fn; },
    }),
    loadSimpleDests: overrides.loadSimpleDests ?? (() => []),
    normalize: text => text,
    placeSupplements: () => new Map(),
    stopSpeech() {},
    searchLocalPlaces: async (...args) => {
      calls.placeSearches++;
      return (overrides.searchLocalPlaces ?? (async () => []))(...args);
    },
    withLocalDeadline: async promise => {
      try { return (await promise) ?? null; } catch { return null; }
    },
    currentPosition: overrides.currentPosition ?? (async () => null),
    ensureStopDepartures: () => null,
    directOptions: overrides.directOptions ?? (() => []),
    transferOptions: overrides.transferOptions ?? (async () => []),
    usualNames: overrides.usualNames ?? (() => []),
    // 出発地フォールバックは記録全体版（usualNamesAll）を使う。
    // 既存ケースは usualNames の指定をそのまま流用する。
    usualNamesAll: overrides.usualNamesAll ?? overrides.usualNames ?? (() => []),
    nearestStopNameWide: overrides.nearestStopNameWide ?? (() => null),
    renderSimpleViews: () => { calls.renders++; },
    renderSimpleResults: () => { calls.resultsRendered++; },
    speakSimpleText: text => { calls.spoken.push(text); },
    timeText: () => "8:05", dayPrefixOf: () => "",
    voicePlaceQuery: overrides.voicePlaceQuery ?? (text => text),
    poiCategoryKeyForQuery: categoryKey,
    categoryWordCandidates: overrides.categoryWordCandidates ?? (async () => []),
    simpleStopVoiceChoice: overrides.simpleStopVoiceChoice ?? (() => ({ pick: null, candidates: [] })),
    simpleOpenStop: name => { calls.openedStops.push(name); },
  };
  const factory = new Function(
    ...Object.keys(mocks),
    "let fullLoadFailed = false; let data = null; let stopsByName = new Map(); let simpleMode = true; let simpleView = 'home';\n" +
    "let simpleVoicePhase = 'idle'; let simpleVoiceMessage = ''; let simpleVoiceCandidates = [];\n" +
    "let simpleVoiceResult = null; let simpleVoiceRequest = 0; let simpleVoiceFailures = 0, simpleVoiceIsStop = false;\n" +
    sliceFunction("placeShortLabel") +
    sliceFunction("placeLabelOf") +
    sliceFunction("distanceMeters") +
    sliceFunction("mergeCategoryWordResults") +
    sliceFunction("dedupePlaces") +
    sliceFunction("placeNameOf") +
    sliceFunction("placeNameKeys") +
    sliceFunction("samePlaceByName") +
    sliceFunction("placePreferredOver") +
    sliceFunction("voiceRoutePick") +
    sliceFunction("speechTimeText") +
    sliceFunction("speechCountdownText") +
    sliceFunction("simpleVoiceChoice") +
    sliceFunction("simpleVoiceDestinationIds") +
    sliceFunction("simpleVoiceOriginName") +
    sliceFunction("buildSimpleVoiceSpeech") +
    sliceFunction("simpleVoiceStopDestinationIds") +
    sliceFunction("buildSimpleReturnSpeech") +
    sliceFunction("renderSimpleVoice") +
    sliceFunction("simpleVoiceOffer") +
    sliceFunction("simpleVoiceAsk") +
    sliceFunction("simpleVoiceAnswer") +
    sliceFunction("simpleVoiceRetry") +
    sliceFunction("startSimpleVoiceUnified") +
    sliceFunction("startSimpleVoiceRoute") +
    sliceFunction("simpleVoiceShowPlace") +
    sliceFunction("simpleVoiceShowReturn") +
    sliceFunction("simpleVoiceShowOutbound") +
    "\nreturn { renderSimpleVoice, answer: simpleVoiceAnswer, disable() { simpleMode = false; }, startSimpleVoiceUnified, startSimpleVoiceRoute, simpleVoiceChoice, simpleVoiceDestinationIds," +
    " simpleVoiceOriginName, buildSimpleVoiceSpeech, buildSimpleReturnSpeech, simpleVoiceStopDestinationIds," +
    " failLoad: () => { fullLoadFailed = true; }," +
    " showPlace: (place, goingHome = false) => simpleVoiceShowPlace(place, ++simpleVoiceRequest, null, goingHome)," +
    " showReturn: () => simpleVoiceShowReturn(++simpleVoiceRequest)," +
    " showOutbound: () => simpleVoiceShowOutbound()," +
    " setData(d, sbn) { data = d; stopsByName = sbn; }," +
    " state: () => ({ phase: simpleVoicePhase, message: simpleVoiceMessage," +
    " candidates: simpleVoiceCandidates, result: simpleVoiceResult, view: simpleView }) };",
  );
  const api = factory(...Object.values(mocks));
  function click(label) {
    api.renderSimpleVoice();
    const buttons = nodes["simple-voice-candidates"].children;
    assert.deepEqual(buttons.map(b => b.label), ["はい", "ちがう"]);
    assert.ok(buttons.every(b => b.className === "simple-stop-btn"));
    assert.equal(nodes["simple-voice-message"].textContent, calls.spoken.at(-1));
    buttons.find(b => b.label === label).click();
  }
  return { api, calls, click };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0));
};

// --- 行き先の決め方（simpleVoiceChoice） ---
{
  const { api } = makeHarness();
  const target = place("熊本城", 0);
  const choice = api.simpleVoiceChoice([target]);
  assert.equal(choice.pick, target, "強い一致1件はそのまま確定する");
  assert.deepEqual(choice.candidates, [], "確定したら候補ボタンは出さない");
}
{
  const { api } = makeHarness();
  const choice = api.simpleVoiceChoice([place("イオン熊本", 0), place("イオン大津", 0)]);
  assert.equal(choice.pick, null, "同段の候補が複数あると確定しない");
  assert.equal(choice.candidates.length, 2, "あいまいな時は候補ボタンの一覧にする");
}
{
  const { api } = makeHarness();
  const choice = api.simpleVoiceChoice([place("桜町", 2)]);
  assert.equal(choice.pick, null, "部分一致だけでは確定しない");
  assert.equal(choice.candidates.length, 1, "部分一致1件は候補ボタンで確認する");
}
{
  const { api } = makeHarness();
  const choice = api.simpleVoiceChoice([]);
  assert.equal(choice.pick, null);
  assert.deepEqual(choice.candidates, [], "候補が無ければ候補ボタンも無い");
}
{
  // 同じ場所の重複（同名・近接）は1件にまとめてから候補にする。
  const { api } = makeHarness();
  const choice = api.simpleVoiceChoice([
    place("マックスバリュ", 2, 32.8000, 130.7000),
    place("マックスバリュ", 2, 32.8001, 130.7001),
  ]);
  assert.equal(choice.candidates.length, 1, "同名・近接の重複は候補1件にまとまる");
}

// --- 行き先側のバス停ID群（simpleVoiceDestinationIds） ---
{
  const { api } = makeHarness();
  const stops = [
    { id: "s:a1", name: "甲", lat: 32.8005, lon: 130.7000 },
    { id: "s:a2", name: "甲", lat: 32.8006, lon: 130.7000 },
    { id: "s:b1", name: "乙", lat: 32.8030, lon: 130.7000 },
    { id: "s:c1", name: "丙", lat: 32.8200, lon: 130.7000 },
    { id: "s:e1", name: "戊", lat: 32.8300, lon: 130.7000 },
    { id: "s:f1", name: "己", lat: 32.8400, lon: 130.7000 },
    { id: "s:g1", name: "庚", lat: 32.8500, lon: 130.7000 },
    { id: "s:h1", name: "辛", lat: 32.8600, lon: 130.7000 },
    { id: "s:x1", name: "無座標", lat: NaN, lon: NaN },
  ];
  const stopsByName = new Map(stops.map(stop => [stop.name, [stop.id]]));
  stopsByName.set("甲", ["s:a1", "s:a2"]);
  api.setData({ stops, heads: [] }, stopsByName);
  const ids = api.simpleVoiceDestinationIds({ lat: 32.8000, lon: 130.7000 });
  for (const id of ["s:a1", "s:a2", "s:b1", "s:c1", "s:e1", "s:f1"]) {
    assert.ok(ids.has(id), `最寄り5件（同名含む）の ${id} が入る`);
  }
  assert.ok(!ids.has("s:g1") && !ids.has("s:h1"), "6件目以降の遠いバス停は入れない");
  assert.ok(!ids.has("s:x1"), "座標の無いバス停は入れない");
}

// --- 出発地の決め方（simpleVoiceOriginName） ---
{
  const { api } = makeHarness({
    nearestStopNameWide: () => "最寄りバス停",
    usualNames: () => ["いつものバス停"],
  });
  assert.equal(api.simpleVoiceOriginName({ lat: 32.8, lon: 130.7 }), "最寄りバス停",
    "現在地があれば最寄りのバス停から出発する");
}
{
  const { api } = makeHarness({ usualNames: () => ["いつものバス停"] });
  assert.equal(api.simpleVoiceOriginName(null), "いつものバス停",
    "現在地が取れなければいつものバス停に倒す");
}
{
  const { api } = makeHarness({
    nearestStopNameWide: () => null,
    usualNames: () => ["いつものバス停"],
  });
  assert.equal(api.simpleVoiceOriginName({ lat: 32.8, lon: 130.7 }), "いつものバス停",
    "最寄りが決まらなくてもいつものバス停に倒す");
}
{
  const { api } = makeHarness();
  assert.equal(api.simpleVoiceOriginName(null), null,
    "どちらも無ければ決まらない（null）");
}

// --- 読み上げ文（buildSimpleVoiceSpeech） ---
{
  const { api } = makeHarness();
  api.setData({ stops: [], heads: ["桜町バスターミナル", "熊本駅前"] }, new Map());
  const now = Date.now() / 1000;
  const direct = api.buildSimpleVoiceSpeech("熊本城", "水前寺公園前",
    [{ dep: now + 27 * 60, head: 0 }], []);
  assert.ok(direct.includes("熊本城への次のバスは、水前寺公園前から、"), direct);
  assert.ok(direct.includes("桜町バスターミナル行きばい"), direct);
  assert.ok(!/NaN|undefined/.test(direct), direct);
  const transfer = api.buildSimpleVoiceSpeech("熊本城", "水前寺公園前", [],
    [{ dep1: now + 10 * 60, head1: 1, transferName: "市役所前", destArrival: now + 40 * 60 }]);
  assert.ok(transfer.includes("乗り換えがあるよ"), transfer);
  assert.ok(transfer.includes("市役所前で乗り換えると"), transfer);
  assert.ok(!/NaN|undefined/.test(transfer), transfer);
  const none = api.buildSimpleVoiceSpeech("熊本城", "水前寺公園前", [], []);
  assert.equal(none, "熊本城へ行くバスは、今日はもうなかよ。");
}

// 時刻の変換に異なる値を渡し、先頭以外の便が混ざらないことも確かめる。
{
  const read = new Function("data", "speechTimeText", "speechCountdownText", "dayPrefixOf",
    "const Date = { now: () => 100000 };" + sliceFunction("buildSimpleVoiceSpeech") + "return buildSimpleVoiceSpeech;")(
    { heads: ["駅", "港"] }, value => String(value), () => "あと5分", () => "");
  const text = read("病院", "市役所", [
    { dep: 99, arr: 200, head: 1 }, { dep: 101, arr: 203, head: 0 }, { dep: 304, arr: 405, head: 1 },
  ], []);
  assert.match(text, /病院.*市役所.*101発.*駅行き.*あと5分.*203に着く/);
  assert.doesNotMatch(text, /304|405|港/);
}

// 認識後から実況更新、回答まで。先に出る別便を検索の先頭と取り違えない。
async function askSituation(text, delay, passed = false, view = "voice", alert = false) {
  const makeBus = (index, scheduled) => ({
    index, scheduled, predicted: scheduled, head: 0, position: 1, day: { start: 0 }, route: 2,
  });
  const all = [makeBus(1, passed ? 900 : 1060), makeBus(2, 1300), makeBus(3, 2200)];
  const status = { scrollIntoView() {} };
  let spoken, refreshed;
  const env = {
    simpleMode: true, simpleView: view, simpleVoicePhase: "result", simpleVoiceRequest: 0,
    simpleVoiceFailures: 0, simpleVoiceMessage: "", simpleVoiceResult: { originName: "県庁",
      directs: [{ index: 2, dep: 1300, head: 0, route: 2, arrStopName: "病院" }], transfers: [] },
    data: { heads: ["駅"] }, stopsByName: new Map([["病院", ["h"]]]),
    $: () => status, renderSimpleViews() {}, speakSimpleText(value) { spoken = value; },
    Date: { now: () => 1000000 }, targetStopIds: () => ["a"], ensureStopDepartures: () => null,
    matchingBuses(filter) {
      assert.equal(filter.route, 2);
      assert.ok(filter.destinations.has("h"));
      return { all, matches: all };
    },
    ensureTripMap() {}, tripMap: { 2: [["trip"]] }, refreshRealtime(ids) { refreshed = ids; },
    estimate(bus) {
      assert.deepEqual(refreshed, ["trip"]);
      return bus.index === 2 ? { delay, live: delay != null, predicted: 1300 + (delay ?? 0) } : {};
    },
    vehiclePassedStop: bus => passed && bus.index === 2, eventPosition: () => -1, currentTrip() {},
    realtime: { alerts: alert ? [{ routes: ["r"], header: "運休" }] : [] }, routeMap: { 2: ["r"] },
    timeText: value => ({ 1300: "8:05", 2200: "8:20" })[value], dayPrefixOf: () => "",
  };
  const ask = new Function(...Object.keys(env),
    ["speechTimeText", "speechCountdownText", "speechDelayText", "simpleNextSpeech", "simpleSituationSpeech",
      "simpleVoiceSituation", "startSimpleVoiceUnified"].map(sliceFunction).join("\n") +
      "return startSimpleVoiceUnified;")(...Object.values(env));
  await ask(text);
  return spoken;
}
assert.match(await askSituation("遅れてる？", 180), /8時5分.*3分遅れ.*あと8分.*次の便.*8時20分.*あと20分/);
assert.match(await askSituation("あと何分", null), /遅れは分かりません.*時刻表ではあと5分.*次の便.*8時20分/);
assert.match(await askSituation("ぜんぜんバス来ない", null, false, "voice", true), /運休.*次の便.*8時20分/);
assert.match(await askSituation("もう行った？", null, true), /もう出発.*次の便.*8時20分/);
assert.match(await askSituation("市電遅れてる？", 180), /市電は時刻表だけ.*遅れは分かりません.*次の便の時刻は分かりません/);
assert.equal(await askSituation("ぜんぜん来ない", null, false, "home"), "どのバス停で待ってる？");

// 自宅にいる時は帰宅の案内を表示して読み上げる。
{
  const { api, calls } = makeHarness({
    currentPosition: async () => ({ lat: 32.8, lon: 130.7 }),
  });
  await api.showPlace({ name: "自宅", label: "自宅", lat: 32.8, lon: 130.7 }, true);
  assert.equal(api.state().phase, "message");
  assert.equal(api.state().message, "もう自宅に着いています");
  assert.ok(calls.spoken.includes("もう自宅に着いています"));
}
// 自宅から離れている時は到着の案内を出さない。
{
  const { api } = makeHarness({
    currentPosition: async () => ({ lat: 32.9, lon: 130.7 }),
  });
  await api.showPlace({ name: "自宅", label: "自宅", lat: 32.8, lon: 130.7 }, true);
  assert.notEqual(api.state().message, "もう自宅に着いています");
}

// --- 認識後の流れ（startSimpleVoiceRoute） ---
const routeData = {
  stops: [{ id: "s:d1", name: "目的地前", lat: 32.8000, lon: 130.7000 }],
  heads: ["桜町バスターミナル"],
};
const routeStopsByName = new Map([["目的地前", ["s:d1"]]]);

// 定まる場合：現在地の最寄りから組み立て、結果表示＋読み上げまで進む。
{
  const now = Date.now() / 1000;
  const { api, calls } = makeHarness({
    searchLocalPlaces: async () => [place("熊本城", 0, 32.8000, 130.7000)],
    currentPosition: async () => ({ lat: 32.81, lon: 130.71 }),
    nearestStopNameWide: () => "最寄りバス停",
    directOptions: () => [{ dep: now + 600, arr: now + 1800, head: 0, index: 0, arrStopName: "目的地前" }],
  });
  api.setData(routeData, routeStopsByName);
  await api.startSimpleVoiceRoute("熊本城");
  assert.equal(api.state().phase, "confirm");
  assert.equal(api.state().message, "熊本城で合ってる？");
  assert.equal(api.state().result, null);
  api.answer(true);
  await flush();
  const state = api.state();
  assert.equal(state.view, "voice", "声の結果画面へ移る");
  assert.equal(state.phase, "result", "定まれば結果表示になる");
  assert.equal(state.result.originName, "最寄りバス停", "出発地は現在地の最寄り");
  assert.equal(state.result.directs.length, 1, "次のバスが組み立てられる");
  assert.ok(calls.spoken.some(text => text.includes("熊本城への次のバスは")),
    "結果が読み上げられる");
}
// あいまいな場合：候補ボタンを出し、勝手に行き方へ進まない。
{
  const { api, calls } = makeHarness({
    searchLocalPlaces: async () => [place("イオン熊本", 0), place("イオン大津", 0)],
  });
  api.setData(routeData, routeStopsByName);
  await api.startSimpleVoiceRoute("イオン");
  await flush();
  const state = api.state();
  assert.equal(state.phase, "candidates", "あいまいな時は候補ボタンになる");
  assert.equal(state.candidates.length, 2);
  assert.equal(state.result, null, "候補の段階では行き方を組み立てない");
  assert.ok(calls.spoken.some(text => text === "イオン熊本ですか？"), "候補の案内が読み上げられる");
}
// 見つからない場合：理由と次の行動を大きな案内（message）で出す。
{
  const { api, calls } = makeHarness({ searchLocalPlaces: async () => [] });
  api.setData(routeData, routeStopsByName);
  await api.startSimpleVoiceRoute("そらとぶバス");
  await flush();
  const state = api.state();
  assert.equal(state.view, "home");
  assert.ok(state.message.includes("行き先が見つからなかったよ"), state.message);
  assert.ok(calls.spoken.includes(state.message), "見つからない案内も読み上げる");
}
// 業種の言葉（設計書A1）：「近くの温泉」の声でカテゴリ一覧が大きな
// 候補ボタンになる。自動確定はせず、必ず選んでもらう。
{
  const onsenA = place("日帰り温泉の宿", undefined, 32.8010, 130.7010);
  const onsenB = place("山の湯", undefined, 32.8050, 130.7050);
  const { api, calls, click } = makeHarness({
    usualNames: () => ["熊本駅"],
    searchLocalPlaces: async () => [],
    categoryWordCandidates: async key => (key === "onsen" ? [onsenA, onsenB] : []),
  });
  api.setData(routeData, routeStopsByName);
  await api.startSimpleVoiceUnified("近くの温泉");
  await flush();
  const state = api.state();
  assert.equal(state.phase, "candidates", "業種の言葉は候補ボタンになる");
  assert.deepEqual(state.candidates, [onsenA, onsenB], "カテゴリ一覧が近い順のまま候補になる");
  assert.equal(state.result, null, "カテゴリ候補では自動で行き方へ進まない");
  assert.equal(calls.spoken.at(-1), "日帰り温泉の宿ですか？");
  click("ちがう");
  assert.equal(api.state().message, "山の湯ですか？");
  click("はい");
  assert.equal(api.state().message, "山の湯で合ってる？");
  assert.equal(calls.spoken.at(-1), api.state().message);
  assert.equal(api.state().result, null);
  click("はい");
  await flush();
  assert.equal(api.state().result.placeLabel, "山の湯");
}
// 業種名と同じバス停があっても登録済みの病院から聞き返す。
{
  const { api, calls, click } = makeHarness({
    voicePlaceQuery: text => text.replace(/に行きたい$/, ""),
    simpleStopVoiceChoice: () => ({ pick: { name: "病院" }, candidates: [] }),
    loadSimpleDests: () => [{ name: "中央病院", lat: 32.82, lon: 130.72, boardName: "目的地前" }],
    categoryWordCandidates: async key => key === "hospital" ? [place("東病院")] : [],
  });
  api.setData(routeData, routeStopsByName);
  await api.startSimpleVoiceUnified("病院に行きたい");
  assert.equal(api.state().message, "中央病院ですか？");
  click("はい");
  assert.equal(api.state().message, "中央病院で合ってる？");
  assert.equal(api.state().result, null);
  click("はい");
  await flush();
  assert.equal(api.state().result.originName, "目的地前");
  assert.deepEqual(calls.openedStops, []);
}
// 完全一致があっても業種の言葉なら聞き返す。
{
  const exact = place("湯らっくす", 0, 32.8000, 130.7000);
  const { api } = makeHarness({
    searchLocalPlaces: async () => [exact],
    categoryWordCandidates: async () => [place("山の湯", undefined, 32.8050, 130.7050)],
    currentPosition: async () => null,
    usualNames: () => ["いつものバス停"],
    directOptions: () => [],
    transferOptions: async () => [],
  });
  api.setData(routeData, routeStopsByName);
  await api.startSimpleVoiceRoute("温泉");
  await flush();
  const state = api.state();
  assert.equal(state.message, "湯らっくすですか？");
  api.answer(true);
  api.answer(false);
  assert.equal(api.state().message, "山の湯ですか？");
}
// 出発地が決まらない場合：行き方は組み立てず、理由を出す。
{
  const { api } = makeHarness({
    searchLocalPlaces: async () => [place("熊本城", 0, 32.8000, 130.7000)],
    currentPosition: async () => null,
    usualNames: () => [],
  });
  api.setData(routeData, routeStopsByName);
  await api.startSimpleVoiceRoute("熊本城");
  assert.equal(api.state().phase, "confirm");
  assert.equal(api.state().message, "熊本城で合ってる？");
  assert.equal(api.state().result, null);
  api.answer(true);
  await flush();
  const state = api.state();
  assert.equal(state.phase, "message");
  assert.ok(state.message.includes("出発するバス停が決まらなかったよ"), state.message);
  assert.equal(state.result.pendingPlace.label, "熊本城", "乗る場所が決まるまで行き先を残す");
}
// 現在地が取れない時は、いつものバス停を出発地にして結果まで進む。
{
  const { api } = makeHarness({
    searchLocalPlaces: async () => [place("熊本城", 0, 32.8000, 130.7000)],
    currentPosition: async () => null,
    usualNames: () => ["いつものバス停"],
    directOptions: () => [],
    transferOptions: async () => [],
  });
  api.setData(routeData, routeStopsByName);
  await api.startSimpleVoiceRoute("熊本城");
  assert.equal(api.state().phase, "confirm");
  assert.equal(api.state().message, "熊本城で合ってる？");
  assert.equal(api.state().result, null);
  api.answer(true);
  await flush();
  const state = api.state();
  assert.equal(state.phase, "result");
  assert.equal(state.result.originName, "いつものバス停", "いつものバス停が出発地になる");
}

// --- 統合解決の流れ（startSimpleVoiceUnified：バス停→場所の順） ---
// バス停名に一致すれば、場所を探さずそのバス停を開く。
{
  const { api, calls } = makeHarness({
    simpleStopVoiceChoice: () => ({ pick: { name: "桜町バスターミナル" }, candidates: [] }),
    searchLocalPlaces: async () => [place("熊本城", 0)],
  });
  api.setData(routeData, routeStopsByName);
  await api.startSimpleVoiceUnified("桜町バスターミナル");
  await flush();
  assert.deepEqual(calls.openedStops, []);
  assert.equal(api.state().message, "桜町バスターミナルで合ってる？");
  api.answer(true);
  assert.deepEqual(calls.openedStops, ["桜町バスターミナル"], "バス停が定まればそのバス停を開く");
  assert.equal(calls.placeSearches, 0, "バス停が定まれば場所は探さない");
  assert.equal(api.state().phase, "idle", "行き方の流れには進まない");
}
// バス停に定まらず、場所として定まれば行き方の結果まで進む。
{
  const now = Date.now() / 1000;
  const { api, calls } = makeHarness({
    simpleStopVoiceChoice: () => ({ pick: null, candidates: [] }),
    searchLocalPlaces: async () => [place("熊本城", 0, 32.8000, 130.7000)],
    currentPosition: async () => ({ lat: 32.81, lon: 130.71 }),
    nearestStopNameWide: () => "最寄りバス停",
    directOptions: () => [{ dep: now + 600, arr: now + 1800, head: 0, index: 0, arrStopName: "目的地前" }],
  });
  api.setData(routeData, routeStopsByName);
  await api.startSimpleVoiceUnified("熊本城");
  assert.equal(api.state().phase, "confirm");
  assert.equal(api.state().message, "熊本城で合ってる？");
  assert.equal(api.state().result, null);
  api.answer(true);
  await flush();
  assert.deepEqual(calls.openedStops, [], "バス停は開かない");
  assert.equal(api.state().phase, "result", "場所が定まれば行き方の結果になる");
}
// 場所の候補があいまいな時は、バス停候補より先に場所の候補ボタンを出す。
{
  const { api, calls } = makeHarness({
    simpleStopVoiceChoice: () => ({ pick: null, candidates: [{ name: "イオン前" }] }),
    searchLocalPlaces: async () => [place("イオン熊本", 0), place("イオン大津", 0)],
  });
  api.setData(routeData, routeStopsByName);
  await api.startSimpleVoiceUnified("イオン");
  await flush();
  const state = api.state();
  assert.equal(state.view, "voice", "場所の候補は声の画面で出す");
  assert.equal(state.phase, "candidates");
  assert.equal(state.candidates.length, 2);
  assert.equal(calls.resultsRendered, 0, "バス停候補の一覧には戻さない");
}
// 場所として見つからず、バス停の候補が残っていれば一件ずつ聞き返す。
{
  const { api, calls } = makeHarness({
    simpleStopVoiceChoice: () => ({ pick: null, candidates: [{ name: "桜町バスターミナル" }, { name: "桜町北" }] }),
    searchLocalPlaces: async () => [],
  });
  api.setData(routeData, routeStopsByName);
  await api.startSimpleVoiceUnified("さくらまち");
  await flush();
  const state = api.state();
  assert.equal(state.message, "桜町バスターミナルですか？");
  api.answer(false);
  assert.equal(api.state().message, "桜町北ですか？");
  api.answer(true);
  assert.deepEqual(calls.openedStops, []);
  api.answer(true);
  assert.deepEqual(calls.openedStops, ["桜町北"]);
}
// 全候補を断っても一回。三回目はボタン一覧へ戻る。
{
  const { api, calls } = makeHarness({
    searchLocalPlaces: async q => q === "店" ? [place("東店", 2), place("西店", 2)] : [],
  });
  await api.startSimpleVoiceUnified("店");
  api.answer(false);
  api.answer(false);
  assert.equal(calls.target, "simple-form");
  const first = calls.spoken.at(-1);
  await api.startSimpleVoiceUnified("不明");
  assert.notEqual(calls.spoken.at(-1), first);
  assert.equal(calls.target, "simple-form");
  await api.startSimpleVoiceUnified("不明");
  assert.equal(api.state().view, "home");
  assert.equal(calls.target, "simple-dests");
  assert.equal(calls.spoken.at(-1), "ボタンで選ぶ画面にしますね");
  assert.equal(api.state().result, null);
  assert.deepEqual(calls.openedStops, []);
}
{
  const { api, calls } = makeHarness();
  api.disable();
  await api.startSimpleVoiceUnified("病院");
  assert.equal(calls.placeSearches, 0);
  assert.equal(calls.renders, 0);
  assert.deepEqual(calls.spoken, []);
}

// --- 帰りの組み立て（simpleVoiceShowReturn／行きと帰りの入れ替わり） ---
const returnData = {
  stops: [
    { id: "s:o1", name: "最寄りバス停", lat: 32.8100, lon: 130.7100 },
    { id: "s:d1", name: "目的地前", lat: 32.8000, lon: 130.7000 },
  ],
  heads: ["桜町バスターミナル"],
};
const returnStopsByName = new Map([["最寄りバス停", ["s:o1"]], ["目的地前", ["s:d1"]]]);

// 行きの結果には、帰りの出発点（実際に降りるバス停）が入る。
{
  const now = Date.now() / 1000;
  const { api } = makeHarness({
    searchLocalPlaces: async () => [place("熊本城", 0, 32.8000, 130.7000)],
    currentPosition: async () => ({ lat: 32.81, lon: 130.71 }),
    nearestStopNameWide: () => "最寄りバス停",
    directOptions: () => [{ dep: now + 600, arr: now + 1800, head: 0, index: 0, arrStopName: "目的地前" }],
  });
  api.setData(returnData, returnStopsByName);
  await api.startSimpleVoiceRoute("熊本城");
  assert.equal(api.state().phase, "confirm");
  assert.equal(api.state().message, "熊本城で合ってる？");
  assert.equal(api.state().result, null);
  api.answer(true);
  await flush();
  const result = api.state().result;
  assert.equal(result.direction, "out", "行きの結果には向き（out）が付く");
  assert.equal(result.destStopName, "目的地前", "帰りの出発点は行きで降りるバス停になる");
}
// 「帰る」：行き先側のバス停から出て、行きで乗ったバス停へ戻る。
// 行きの結果は outbound に控えられ、「行きを見る」でそのまま戻る。
{
  const now = Date.now() / 1000;
  const optionCalls = [];
  const { api, calls } = makeHarness({
    searchLocalPlaces: async () => [place("熊本城", 0, 32.8000, 130.7000)],
    currentPosition: async () => ({ lat: 32.81, lon: 130.71 }),
    nearestStopNameWide: () => "最寄りバス停",
    directOptions: (originName, destinationIds) => {
      optionCalls.push({ originName, destinationIds });
      if (originName === "最寄りバス停") {
        return [{ dep: now + 600, arr: now + 1800, head: 0, index: 0, arrStopName: "目的地前" }];
      }
      if (originName === "目的地前") {
        return [{ dep: now + 3600, arr: now + 5400, head: 0, index: 0, arrStopName: "最寄りバス停" }];
      }
      return [];
    },
  });
  api.setData(returnData, returnStopsByName);
  await api.startSimpleVoiceRoute("熊本城");
  assert.equal(api.state().phase, "confirm");
  assert.equal(api.state().message, "熊本城で合ってる？");
  assert.equal(api.state().result, null);
  api.answer(true);
  await flush();
  const outbound = api.state().result;
  await api.showReturn();
  await flush();
  const state = api.state();
  assert.equal(state.phase, "result", "帰りも結果表示になる");
  assert.equal(state.result.direction, "back", "帰りの結果には向き（back）が付く");
  assert.equal(state.result.originName, "目的地前", "帰りは行き先側のバス停から出る");
  const returnCall = optionCalls.find(call => call.originName === "目的地前");
  assert.ok(returnCall, "帰りの組み立てが行き先側のバス停を起点に呼ばれる");
  assert.ok(returnCall.destinationIds.has("s:o1"), "帰りの行き先は行きで乗ったバス停（の周辺）になる");
  assert.equal(state.result.outbound, outbound, "行きの結果が outbound に控えられる");
  assert.ok(calls.spoken.some(text => text.includes("帰りのバスは、目的地前から")),
    "帰りの結果が読み上げられる");
  api.showOutbound();
  const restored = api.state().result;
  assert.equal(restored, outbound, "「行きを見る」で控えた行きの結果がそのまま戻る");
  assert.equal(restored.direction, "out");
  assert.equal(restored.originName, "最寄りバス停", "出発と行き先が元に戻る");
}
// 行きの便が無い時は、帰りの出発点は行き先の最寄りのバス停に倒れる。
{
  const { api, calls } = makeHarness({
    searchLocalPlaces: async () => [place("熊本城", 0, 32.8000, 130.7000)],
    currentPosition: async () => ({ lat: 32.81, lon: 130.71 }),
    nearestStopNameWide: (lat, lon) => (lat === 32.8000 ? "目的地前" : "最寄りバス停"),
    directOptions: () => [],
    transferOptions: async origin => { if (origin === "目的地前") api.failLoad(); return []; },
  });
  api.setData(returnData, returnStopsByName);
  await api.startSimpleVoiceRoute("熊本城");
  assert.equal(api.state().phase, "confirm");
  assert.equal(api.state().message, "熊本城で合ってる？");
  assert.equal(api.state().result, null);
  api.answer(true);
  await flush();
  assert.equal(api.state().result.destStopName, "目的地前",
    "便が無ければ行き先の最寄りのバス停が帰りの出発点になる");
  await api.showReturn();
  assert.match(calls.spoken.at(-1), /発車時刻のデータを読み込めませんでした/);
  assert.equal(api.state().message, calls.spoken.at(-1));
}

// --- 帰りの行き先ID群（simpleVoiceStopDestinationIds） ---
{
  const { api } = makeHarness();
  api.setData(returnData, returnStopsByName);
  const ids = api.simpleVoiceStopDestinationIds("最寄りバス停");
  assert.ok(ids.has("s:o1"), "そのバス停自身が入る");
  assert.ok(ids.has("s:d1"), "周辺のバス停も到着側に含む（行き側と同じ顔ぶれ）");
}
{
  const { api } = makeHarness();
  const noCoord = {
    stops: [{ id: "s:o1", name: "最寄りバス停", lat: NaN, lon: NaN }],
    heads: [],
  };
  api.setData(noCoord, new Map([["最寄りバス停", ["s:o1"]]]));
  const ids = api.simpleVoiceStopDestinationIds("最寄りバス停");
  assert.deepEqual([...ids], ["s:o1"], "座標が無ければそのバス停だけに倒す");
}

// --- 帰りの読み上げ文（buildSimpleReturnSpeech） ---
{
  const { api } = makeHarness();
  api.setData({ stops: [], heads: ["桜町バスターミナル", "熊本駅前"] }, new Map());
  const now = Date.now() / 1000;
  const direct = api.buildSimpleReturnSpeech("目的地前",
    [{ dep: now + 27 * 60, head: 0 }], []);
  assert.ok(direct.startsWith("帰りのバスは、目的地前から、"), direct);
  assert.ok(direct.includes("桜町バスターミナル行きばい"), direct);
  assert.ok(!/NaN|undefined/.test(direct), direct);
  const transfer = api.buildSimpleReturnSpeech("目的地前", [],
    [{ dep1: now + 10 * 60, head1: 1, transferName: "市役所前", destArrival: now + 40 * 60 }]);
  assert.ok(transfer.startsWith("帰りは乗り換えがあるよ。目的地前から、"), transfer);
  assert.ok(transfer.includes("市役所前で乗り換えると"), transfer);
  assert.ok(!/NaN|undefined/.test(transfer), transfer);
  const none = api.buildSimpleReturnSpeech("目的地前", [], []);
  assert.equal(none, "帰りのバスは、今日はもうなかよ。");
}

// --- 画面と配線の存在 ---
for (const id of [
  "simple-voice", "simple-voice-back",
  "simple-voice-title", "simple-voice-message", "simple-voice-candidates", "simple-voice-buses",
  "simple-voice-actions",
]) {
  assert.ok(pageHtml.includes(`id="${id}"`), `id="${id}" が index.html にない`);
}
// 大きな声ボタンは撤去され、声の入口はマイク1つに統一されている。
assert.ok(!pageHtml.includes('id="simple-voice-button"'), "大きな声ボタンが残っている");
assert.ok(!pageHtml.includes('id="simple-voice-status"'), "大きな声ボタンの状態表示が残っている");
assert.ok(!html.includes("simple-voice-button"), "大きな声ボタンへの参照が残っている");
// 起動時の有効化リストにマイクが入っている（要素が無い旧画面でも
// 例外にならない形は startup 側の既存ガードに乗る）。
assert.ok(html.includes('"simple-stop-voice-button", "stop-query"'), "起動時の有効化リストにマイクがない");
// 認識の規律は共通部品に乗り、かんたん側で独自実装しない。
assert.ok(simpleJs.includes("claimVoiceSession("), "音声セッションの所有権を使っていない");
assert.ok(simpleJs.includes("voiceStopGuard(recognition"), "10秒の見張りを使っていない");
assert.ok(simpleJs.includes("recognition.continuous = false"), "continuous が明示されていない");
assert.ok(simpleJs.includes("voicePlaceQuery(text)"), "言い回しの除去を使っていない");
assert.ok(simpleJs.includes("searchLocalPlaces(query)"), "同梱候補の解決を使っていない");
assert.ok(simpleJs.includes("void startSimpleVoiceUnified(text)"), "認識結果が統合解決に接続していない");
assert.ok(simpleJs.includes("startSimpleVoiceRoute(query,"), "場所の解決へ言い回し除去つきでつながっていない");
assert.ok(simpleJs.includes("simpleStopVoiceChoice(query)"), "バス停の解決が統合解決に接続していない");
assert.ok(!simpleJs.includes("route-voice"), "通常モードの声の入口と混ざっている");
// 画面遷移に声の画面が含まれている。
assert.ok(simpleJs.includes('$("simple-voice").hidden = simpleView !== "voice"'),
  "かんたん画面の出し分けに声の画面がない");
// 許可拒否の時は「聞き取れなかった」とは言わず、許可へ案内する。
assert.ok(simpleJs.includes("マイクの許可がいるよ"), "許可拒否時の案内がない");
// 行き方結果の「帰る」「行きを見る」ボタンの配線。
assert.ok(simpleJs.includes("paintSimpleVoiceActions(actionsBox, simpleVoiceResult)"),
  "結果画面で行き帰りボタンが描かれていない");
assert.ok(simpleJs.includes('element("button", "帰る", "simple-return-btn")'), "「帰る」ボタンがない");
assert.ok(simpleJs.includes('element("button", "行きを見る", "simple-return-btn")'), "「行きを見る」ボタンがない");
assert.ok(simpleJs.includes("void simpleVoiceShowReturn(++simpleVoiceRequest)"),
  "「帰る」が帰りの組み立てに接続していない");
assert.ok(simpleJs.includes("simpleVoiceShowOutbound();"), "「行きを見る」が行きの復元に接続していない");
assert.ok(simpleJs.includes('returning ? "帰りのバス"'), "帰りの結果の題が出し分けられていない");

console.log("test-simplevoice: OK");
