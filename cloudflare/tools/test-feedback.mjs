// 利用者の声への改善（2026-12-08）の固定テスト。
// ① ホーム画面の名前「バスどこ」（iOS のタイトルと manifest の
//    short_name の2か所。アイコンは変えない）
// ② かんたんモードの入口（使い方カードの分岐1行＋入口カードの副文）
// ③ 失敗の状態文だけ帯状（.status-error）＋検索直後の失敗は画面を
//    寄せる。かんたんモードでは失敗を読み上げる
// ⑤ 狭幅の受け入れ（ヘッダーの切替は折り返し、かんたん検索行は
//    マイクを落とさない）を CSS の形で固定する
// ④（自宅のバス停の #d= 拡張）は test-simpledests が担う。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const manifest = JSON.parse(await readFile(new URL("../public/manifest.webmanifest", import.meta.url), "utf8"));
const styleCss = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const coreJs = await readFile(new URL("../public/js/core.js", import.meta.url), "utf8");
const startupJs = await readFile(new URL("../public/js/startup.js", import.meta.url), "utf8");
const simpleJs = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
const routeJs = await readFile(new URL("../public/js/route.js", import.meta.url), "utf8");
const poiJs = await readFile(new URL("../public/js/poi.js", import.meta.url), "utf8");
const stopsJs = await readFile(new URL("../public/js/stops.js", import.meta.url), "utf8");
const placesJs = await readFile(new URL("../public/js/places.js", import.meta.url), "utf8");

// --- ① ホーム画面の名前 ---
assert.ok(pageHtml.includes('<meta name="apple-mobile-web-app-title" content="バスどこ">'),
  "iOS のホーム画面名が「バスどこ」になっていない");
assert.equal(manifest.short_name, "バスどこ", "manifest の short_name が「バスどこ」になっていない");
assert.ok(!pageHtml.includes('content="BusDoko"'), "旧い名前 BusDoko がメタに残っている");
// アイコンは変えない（v4 のまま）。
assert.ok(manifest.icons.every(icon => icon.src.includes("-v4.png")), "アイコンが v4 から変わっている");

// --- ② かんたんモードの入口 ---
{
  const cardAt = pageHtml.indexOf('id="guide-card"');
  const simpleAt = pageHtml.indexOf('id="guide-simple"', cardAt);
  const closeAt = pageHtml.indexOf('id="guide-close"', cardAt);
  assert.ok(cardAt >= 0 && simpleAt > cardAt, "使い方カードに かんたんモードへの分岐がない");
  assert.ok(simpleAt < closeAt, "分岐ボタンは「わかった」より前に置く");
  assert.ok(pageHtml.includes("大きな文字で見たい方はこちら"), "分岐ボタンの文言が違う");
}
assert.ok(startupJs.includes('$("guide-simple").addEventListener("click"'),
  "分岐ボタンの配線がない");
assert.ok(startupJs.includes("applySimpleMode(true);"), "分岐から かんたんモードに入らない");
assert.ok(pageHtml.includes('<span class="simple-entry-sub">文字が大きく、ボタンが少ない画面です</span>'),
  "入口カードの副文が得られる姿になっていない");
assert.ok(!pageHtml.includes("大きな文字で、かんたんに見る"), "入口カードの旧い副文が残っている");

// --- ③ 失敗の帯（見た目と出し方） ---
assert.ok(styleCss.includes(".status-error"), ".status-error のクラスがない");
{
  const rule = styleCss.slice(styleCss.indexOf(".status-error"), styleCss.indexOf("}", styleCss.indexOf(".status-error")));
  assert.ok(rule.includes("var(--alert)"), "帯の枠が赤系（--alert）でない");
  assert.ok(rule.includes("font-weight: 700"), "帯が太字でない");
}
assert.ok(coreJs.includes("function showStatusError(el, text, scroll = false)"), "失敗表示の共通部品がない");
assert.ok(coreJs.includes("function clearStatusError(el)"), "帯を落とす共通部品がない");
// 地名検索：0件・接続失敗・時間切れは帯＋寄せる。成功文は帯にしない。
assert.ok(routeJs.includes('showStatusError(status, "周辺に該当する地名が見つかりませんでした。地名や施設名を変えて試してみてください。", true)'),
  "地名検索の0件が帯になっていない");
assert.ok(routeJs.includes("showStatusError(status, onlineTimeoutMessage, true)"), "時間切れが帯になっていない");
assert.ok(routeJs.includes('status.textContent = "行き先を選んでください。"'), "成功文まで帯にしている");
assert.ok(routeJs.includes("clearStatusError(status);"), "検索開始時に帯を落としていない");
// カテゴリ検索（poi.js）：現在地不明・0件・読み込み失敗は帯。
assert.ok(poiJs.includes("showStatusError(status,"), "カテゴリ検索の失敗が帯になっていない");
assert.ok(poiJs.includes("clearStatusError(status);"), "カテゴリ検索で帯を落としていない");
// 出発地の失敗（routeOriginFallback）は帯。
assert.ok(routeJs.includes("showStatusError(status, message);"), "出発地の失敗が帯になっていない");
// バス停検索の0件と、現在地の失敗（geo-status）は帯。
assert.ok(stopsJs.includes('listItem(list, "バス停が見つかりませんでした。").classList.add("status-error")'),
  "バス停検索の0件が帯になっていない");
assert.ok(stopsJs.includes('showStatusError(status, "この端末では現在地を使えません。バス停名から探してください。", true)'),
  "現在地が使えない時の失敗が帯になっていない");
assert.ok(stopsJs.includes("近くにバス停が見つかりませんでした。バス停名からも探せます。"), "現在地まわりの失敗文が変わっている");
// 案内文（showNearby の注記）は帯にしない。
assert.ok(placesJs.includes('status.textContent = "距離と徒歩時間は直線距離からの目安です。"'),
  "案内文まで帯にしている");

// --- ③ かんたんモードの読み上げ ---
assert.ok(simpleJs.includes("function renderSimpleResults(announceMiss = false)"),
  "かんたん検索の読み上げ出し分けがない");
assert.ok(simpleJs.includes("renderSimpleResults(true);"), "「探す」押下で読み上げが付いていない");
assert.ok(simpleJs.includes('speakSimpleText("バス停が見つからなかったよ。'),
  "かんたん検索の0件を読み上げていない");
assert.ok(simpleJs.includes('speakSimpleText("聞き取れなかったよ。もう一度、ボタンを押して話してね。");'),
  "声の失敗を読み上げていない");

// --- ⑤ 狭幅の受け入れ（CSS の形） ---
assert.ok(styleCss.includes(".themes { display: flex; gap: .4rem; flex-wrap: wrap;"),
  "ヘッダーの表示切替が折り返さなくなっている");
assert.ok(styleCss.includes("#simple-form { display: flex;"), "かんたん検索行の並びが変わっている");

console.log("test-feedback: OK（名前・入口・失敗の帯と読み上げ・狭幅）");
