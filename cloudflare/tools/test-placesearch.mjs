// 地名検索（オンライン）の制限時間のテスト。行き先フォームの送信は、
// 同梱候補が無いと Nominatim（最大8秒）→施設名の探し直し→Overpass
// （最大20秒×2か所）を直列につなぐため、「地名を検索しています…」が
// 最長で約1分続いて固まったように見えた（2026-12-05 実機報告）。
// 対策は placeSearchSignal で全体を15秒に打ち切り、時間切れは0件や
// 接続失敗と分けて案内すること。ここでは signal の挙動そのものと、
// 送信ハンドラへの配線を検証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 本体スクリプトは public/js/ へ分割済み。検査対象は index.html と、
// <script src> の読み込み順に連結した JS 全文とする（他のテストと同方式）。
const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
// 検索中・0件の案内と候補は地図や音声操作より前、入力欄の直下。
assert.match(pageHtml, /<form id="place-form">[\s\S]*?<\/form>\s*<p id="place-status"[^>]*><\/p>\s*<ul class="results" id="places"><\/ul>\s*<button type="button" id="place-map-pick"/);
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const routeJs = await readFile(new URL("../public/js/route.js", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

const factory = new Function(
  sliceFunction("timeoutSignal") +
  sliceFunction("anySignal") +
  sliceFunction("placeSearchSignal") +
  "\nreturn { placeSearchSignal };",
);
const { placeSearchSignal } = factory();

// 既定の制限時間は15秒（個別の制限時間の合計 約1分 を素通ししない）。
assert.ok(sliceFunction("placeSearchSignal").includes("limitMs = 15000"),
  "地名検索全体の制限時間が15秒でない");

// 制限時間内は止まらない。
{
  const parent = new AbortController();
  const combined = placeSearchSignal(parent.signal, 60000);
  assert.equal(combined.aborted, false, "開始直後に止まっている");
}

// 制限時間を過ぎたら、元の signal が無事でも合体 signal が止まる
// （＝時間切れと判定できる形）。
{
  const parent = new AbortController();
  const combined = placeSearchSignal(parent.signal, 30);
  await new Promise(resolve => setTimeout(resolve, 90));
  assert.equal(combined.aborted, true, "制限時間を過ぎても止まらない");
  assert.equal(parent.signal.aborted, false, "元の signal まで止まっている");
  // ハンドラ側の時間切れ判定（合体だけが止まっている）もこの形で立つ。
  assert.equal(combined.aborted && !parent.signal.aborted, true, "時間切れの判定が立たない");
}

// 側から中断されたら、制限時間を待たずに止まる。
{
  const parent = new AbortController();
  const combined = placeSearchSignal(parent.signal, 60000);
  parent.abort();
  assert.equal(combined.aborted, true, "元の signal の中断が伝わらない");
}

// --- 同梱候補の締切とオンライン枠の起算（監査ラウンド7・A4） ---
{
  const deadlineFactory = new Function(
    sliceFunction("withLocalDeadline") + "\nreturn { withLocalDeadline };");
  const { withLocalDeadline } = deadlineFactory();
  assert.equal(await withLocalDeadline(Promise.resolve(42), 1000), 42,
    "締切内なら結果がそのまま返る");
  const slow = new Promise(resolve => setTimeout(() => resolve("late"), 200));
  assert.equal(await withLocalDeadline(slow, 30), null, "締切を過ぎたら null で打ち切る");
  assert.ok(routeJs.includes("withLocalDeadline(searchLocalPlaces(query))"),
    "フォーム送信が同梱候補に締切を付けていない");
  // オンラインの15秒 signal はオンラインへ進む段で作る（同梱の
  // 待ち時間で枠を使い切らない）。
  const localAt = routeJs.indexOf("withLocalDeadline(searchLocalPlaces(query))");
  const signalAt = routeJs.indexOf("onlineSignal = placeSearchSignal(request.signal)");
  assert.ok(signalAt > localAt, "オンライン signal の起算が同梱検索より前にある");
}

// --- 通信失敗と該当なしの区別（監査ラウンド7・A10） ---
assert.ok(routeJs.includes("if (searchFailed && !results.length)"),
  "フォールバック失敗時に接続失敗の案内へ分ける分岐がない");
assert.ok(routeJs.includes("地名検索に接続できませんでした。通信状態を確認して、もう一度試してみてください。"),
  "再試行できる案内文がない");

// --- 送信ハンドラへの配線 ---
// 全体の制限時間 signal を作り、オンライン検索の全段へ渡すこと。
assert.ok(routeJs.includes("placeSearchSignal(request.signal)"),
  "送信ハンドラが全体の制限時間を作っていない");
assert.ok(routeJs.includes("fetchNominatim(query, onlineSignal)"),
  "Nominatim へ制限時間 signal が渡っていない");
assert.ok(routeJs.includes("fetchNominatim(facility, onlineSignal)"),
  "施設名の探し直しへ制限時間 signal が渡っていない");
assert.ok(routeJs.includes("overpassNameSearch(facility ?? query, onlineSignal)"),
  "Overpass へ制限時間 signal が渡っていない");
// 時間切れは0件・接続失敗と分けて案内し、候補にもキャッシュにも
// しない（案内を出して return する）。
assert.ok(routeJs.includes("地名検索に時間がかかりました"),
  "時間切れの案内文がない");
assert.ok(routeJs.includes("検索欄の地名・施設名を短くして"),
  "時間切れの案内に手入力へ戻る導線がない");
const timeoutAt = routeJs.indexOf("if (onlineTimedOut())");
const cacheAt = routeJs.indexOf("placeCache.set(query, results)");
assert.ok(timeoutAt >= 0 && cacheAt > timeoutAt,
  "時間切れの打ち切りがキャッシュ保存より前にない");
// 接続失敗の catch でも、制限時間による中断は時間切れの案内にする。
assert.ok(routeJs.includes("onlineTimedOut()\n      ? onlineTimeoutMessage"),
  "catch 側で時間切れと接続失敗を分けていない");

console.log("test-placesearch: OK（制限時間の挙動4パターン＋配線）");
