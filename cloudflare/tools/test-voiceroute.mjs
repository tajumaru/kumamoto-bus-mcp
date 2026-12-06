// 声で行き方まで一気に（現在地→行き方）のテスト。音声認識そのものは
// 自動テストできないため、認識後の流れを検証する：言い回しを落とした
// 語で同梱候補を探し、行き先が1か所に定まれば候補タップなしで
// showNearby（＝現在地を出発地にして行き方を出す）へ進み、定まら
// なければ通常の検索（フォーム送信＝候補表示）に落ちること。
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

function sliceFunction(name) {
  let start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  // async 関数は接頭辞ごと切り出す（await が構文エラーになるため）。
  if (html.slice(start - 6, start) === "async ") start -= 6;
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

const factory = new Function(
  sliceFunction("placeShortLabel") +
  sliceFunction("placeLabelOf") +
  sliceFunction("distanceMeters") +
  sliceFunction("dedupePlaces") +
  sliceFunction("placeNameOf") +
  sliceFunction("placeNameKeys") +
  sliceFunction("samePlaceByName") +
  sliceFunction("placePreferredOver") +
  sliceFunction("voiceRoutePick") +
  sliceFunction("startVoiceRoute") +
  "\nreturn { voiceRoutePick, startVoiceRoute };",
);
const { voiceRoutePick, startVoiceRoute } = factory();

// --- 行き先が定まるかの判定（voiceRoutePick） ---
const place = (label, tier, lat = 32.8, lon = 130.7) =>
  ({ name: label, label, display_name: label, lat, lon, matchTier: tier });

assert.equal(voiceRoutePick([]), null, "候補なしは定まらない");
assert.equal(voiceRoutePick([place("熊本城", 0)]).label, "熊本城", "完全一致1件は定まる");
assert.equal(voiceRoutePick([place("熊本駅前", 1)]).label, "熊本駅前", "前方一致1件は定まる");
assert.equal(
  voiceRoutePick([place("熊本城", 0), place("熊本城二の丸駐車場", 2)]).label,
  "熊本城", "強い一致1件＋弱い一致は強い方で定まる");
assert.equal(
  voiceRoutePick([place("イオン熊本", 0), place("イオン大津", 0)]),
  null, "同段の候補が複数あると定まらない");
assert.equal(
  voiceRoutePick([place("桜町", 2)]),
  null, "部分一致だけでは定まらない");
assert.equal(
  voiceRoutePick([{ name: "熊本城", label: "熊本城", display_name: "熊本城", lat: 32.8, lon: 130.7 }]),
  null, "段が無い候補は部分一致扱いで定まらない");
// 同じ場所の重複（建物と入口など、同名・近接）は1件にまとめてから数える。
assert.equal(
  voiceRoutePick([place("熊本城", 0, 32.8060, 130.7058), place("熊本城", 0, 32.8061, 130.7059)]).label,
  "熊本城", "同名・近接の重複は1件として定まる");
// 同名でも離れた別店舗は重複にまとめず、定まらない。
assert.equal(
  voiceRoutePick([place("マックスバリュ", 0, 32.80, 130.70), place("マックスバリュ", 0, 32.85, 130.78)]),
  null, "同名でも離れた候補は定まらない");

// --- 認識後の流れ（startVoiceRoute）：$ と検索・表示をモックする ---
function makeHarness(localResults) {
  const calls = { shown: [], submitted: 0, inputEvents: 0 };
  const elements = {
    "place-query": {
      value: "",
      dispatchEvent(event) { if (event.type === "input") calls.inputEvents++; return true; },
    },
    "place-form": {
      dispatchEvent(event) { if (event.type === "submit") calls.submitted++; return true; },
    },
  };
  const harnessFactory = new Function(
    "$", "searchLocalPlaces", "showNearby",
    "let placeRequest;\n" +
    sliceFunction("beginPlaceSearch") +
    sliceFunction("withLocalDeadline") +
    sliceFunction("placeShortLabel") +
    sliceFunction("placeLabelOf") +
    sliceFunction("distanceMeters") +
    sliceFunction("dedupePlaces") +
    sliceFunction("placeNameOf") +
    sliceFunction("placeNameKeys") +
    sliceFunction("samePlaceByName") +
    sliceFunction("placePreferredOver") +
    sliceFunction("voiceRoutePick") +
    sliceFunction("startVoiceRoute") +
    "\nreturn { startVoiceRoute, beginPlaceSearch };",
  );
  const { startVoiceRoute: run, beginPlaceSearch } = harnessFactory(
    id => elements[id],
    async query => typeof localResults === "function" ? localResults(query) : localResults,
    placeArg => { calls.shown.push(placeArg); },
  );
  return { calls, elements, run, beginPlaceSearch };
}

// 定まる場合：候補タップなしでそのまま行き方（showNearby）へ進み、
// フォーム送信（候補表示）はしない。検索欄には聞いた語が残る。
{
  const target = place("熊本城", 0);
  const { calls, elements, run } = makeHarness([target]);
  await run("熊本城");
  assert.equal(calls.shown.length, 1, "定まれば showNearby へ進む");
  assert.equal(calls.shown[0], target, "定まった場所がそのまま渡る");
  assert.equal(calls.submitted, 0, "定まれば候補表示には落とさない");
  assert.equal(elements["place-query"].value, "熊本城", "検索欄に聞いた語が入る");
  assert.equal(calls.inputEvents, 1, "検索欄の input イベントが発火する");
}
// 定まらない場合：通常の検索（フォーム送信＝候補表示）に落ち、
// showNearby へは進まない（黙って失敗しない）。
{
  const { calls, run } = makeHarness([place("イオン熊本", 0), place("イオン大津", 0)]);
  await run("イオン");
  assert.equal(calls.shown.length, 0, "定まらなければ showNearby へ進まない");
  assert.equal(calls.submitted, 1, "定まらなければ候補表示に落とす");
}
// 同梱候補が無い場合も候補表示（地名検索を含む通常の流れ）に落とす。
{
  const { calls, run } = makeHarness([]);
  await run("どこか遠く");
  assert.equal(calls.shown.length, 0);
  assert.equal(calls.submitted, 1, "同梱候補が無くても通常検索に落とす");
}

// --- 世代管理（監査ラウンド7・A3）：古い声の結果が後から選ばれない ---
// 続けて2回声で検索し、2回目を先に解決すると、1回目の結果は
// 遅れて届いても行き方にも候補表示にも出ない。
{
  const deferred = {};
  const { calls, run } = makeHarness(query => new Promise(resolve => { deferred[query] = resolve; }));
  const targetA = place("熊本城", 0);
  const targetB = place("桜町", 0);
  const runA = run("熊本城");
  const runB = run("桜町");
  deferred["桜町"]([targetB]);
  await runB;
  assert.deepEqual(calls.shown, [targetB], "新しい声の結果が選ばれる");
  deferred["熊本城"]([targetA]);
  await runA;
  assert.deepEqual(calls.shown, [targetB], "古い声の結果が後から選ばれない");
  assert.equal(calls.submitted, 0, "古い声の結果が候補表示も発火させない");
}
// 待機中にリセットや手入力の検索（＝新しい世代の開始）が割り込むと、
// 声の結果は行き方にも候補表示にも出ない。
{
  const deferred = {};
  const { calls, run, beginPlaceSearch } = makeHarness(query => new Promise(resolve => { deferred[query] = resolve; }));
  const pending = run("熊本城");
  beginPlaceSearch();
  deferred["熊本城"]([place("熊本城", 0)]);
  await pending;
  assert.equal(calls.shown.length, 0, "割り込まれた声の結果は行き方に出ない");
  assert.equal(calls.submitted, 0, "割り込まれた声の結果は候補表示も発火させない");
}

// --- 画面と配線の存在 ---
assert.ok(pageHtml.includes('id="route-voice-button"'), "声で行き方を聞くボタンが index.html にない");
assert.ok(pageHtml.includes('id="route-voice-status"'), "声で行き方の状態表示が index.html にない");
// 入口は行き先フォームの後（行き方検索の近く）にあり、かんたんモード
// の画面には置かない。
const formAt = pageHtml.indexOf('id="place-form"');
const buttonAt = pageHtml.indexOf('id="route-voice-button"');
assert.ok(formAt >= 0 && buttonAt > formAt, "ボタンが行き方検索の近くにない");
const simpleJs = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
assert.ok(!simpleJs.includes("route-voice"), "かんたんモードに声の入口が入っている");
// 対応環境でのみボタンを出す（PR #192 と同じ判定・同じ変数の再利用）。
assert.ok(html.includes('PlaceVoiceRecognition && $("route-voice-button")'), "対応判定なしでボタンを出している");
// 起動時の有効化リストに新しいボタンが入っている（要素が無い旧画面でも
// 例外にならない形は startup 側の既存ガードに乗る）。
assert.ok(html.includes('"route-voice-button", "geo-button"'), "起動時の有効化リストにボタンがない");
// 認識結果は言い回しを落としてから進める。
assert.ok(html.includes("void startVoiceRoute(query)"), "認識結果が一気の流れに接続していない");
// 許可拒否の時は行き先の音声検索と同じ案内にする。
assert.ok(html.includes('routeVoiceStatus.textContent = "音声入力の許可が必要です'), "許可拒否時の案内がない");

console.log("test-voiceroute: OK（判定9パターン＋流れ3パターン＋世代管理2パターン＋配線）");
