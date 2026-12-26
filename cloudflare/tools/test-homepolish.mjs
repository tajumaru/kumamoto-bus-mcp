// ホーム画面の洗練（2026-12-06 本人承認プレビュー）の回帰テスト。
// 1. 中身が無い時の「いつものバス停」は見出しごと隠す
// 2. 「現在地から すぐ来るバス」は他のボタンと同じピル型（金の下線つき
//    文字リンクに戻さない）
// 3. 「時間を指定する」は①の枠（.route-group）の中にあり、区切り線で
//    分けられていない（PR #328 の形を保つ）
// 4. カードの余白（section の padding）と見出しの大きさ（h2）は
//    全セクションで1つの値に統一されている
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const home = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");

// --- 1. いつものバス停：初期表示は両モードとも見出しごと隠す ---
assert.match(html, /<section id="usual-section" hidden>/);
assert.match(html, /<div id="simple-usual-card" class="simple-card" hidden>\s*<h2>いつものバス停<\/h2>/);
assert.ok(!home.includes("よく使うバス停が自動でここに表示されます"),
  "通常モードに長い説明文が残っている");
assert.ok(!home.includes("バス停の画面で ☆ を押したバス停も、ここに出ます"),
  "通常モードに畳んだはずの説明の続きが残っている");

// --- 2. 現在地ボタンはピル型 ---
const geoRule = css.match(/#geo-button\s*\{[^}]*\}/)?.[0] ?? "";
assert.ok(geoRule.includes("width: 100%"), "#geo-button が幅いっぱいのピルになっていない");
assert.ok(geoRule.includes("padding: .75rem 1.1rem"), "#geo-button の余白がモックと揃っていない");
assert.ok(!geoRule.includes("background: none"), "#geo-button が文字リンク風（地なし）に戻っている");
assert.ok(!geoRule.includes("border: 0"), "#geo-button の枠が消えている");
assert.ok(!css.includes("#geo-button span"), "#geo-button の下線ルールが残っている");
assert.ok(html.includes('id="geo-button"'), "#geo-button が index.html にない");

// --- 3. 時間指定は①の枠の中で、区切り線なし ---
const groupAt = html.indexOf('class="route-group"');
const timeAt = html.indexOf('class="route-time"');
const groupEndAt = html.indexOf('id="nearby-heading"');
assert.ok(groupAt >= 0 && timeAt > groupAt && timeAt < groupEndAt,
  "時間指定が①の枠（.route-group）の中に入っていない");
const routeTimeRule = css.match(/\.route-time\s*\{[^}]*\}/)?.[0] ?? "";
assert.ok(routeTimeRule !== "" && !routeTimeRule.includes("border-top"),
  ".route-time に区切り線（border-top）が戻っている");

// 全画面幅で行き先検索バーをバス停検索バーと同幅にし、行き先の内枠をなくす。
const cleanCss = css.replace(/\/\*[\s\S]*?\*\//g, "");
const mediaRule = /@media[^{]*\{(?:[^{}]|\{[^{}]*\})*\}/g;
const allWidths = cleanCss.replace(mediaRule, "");
assert.match(allWidths, /^\s*\.route-group:has\(#place-form\)\s*\{\s*background:\s*none;\s*border:\s*none;\s*border-radius:\s*0;\s*box-shadow:\s*none;\s*padding:\s*0;\s*margin:\s*0;/m);
assert.match(allWidths, /^\s*\.route-group\s*\{[^}]*padding:\s*\.9rem \.8rem 1rem;/m);
const narrowCss = (cleanCss.match(mediaRule) ?? [])
  .filter(rule => /^@media\s*\(max-width:\s*380px\)/.test(rule)).join("\n");
assert.doesNotMatch(narrowCss, /\.route-group:has\(#place-form\)/);
assert.match(allWidths, /^\s*#my-route-form:has\(#my-route-search:not\(\[hidden\]\)\)\s*\{\s*padding:\s*\.9rem;\s*padding-inline:\s*calc\(1\.2rem - \.99px\);\s*\}/m);
assert.doesNotMatch(narrowCss, /#my-route-form:has\(#my-route-search:not\(\[hidden\]\)\)/);
assert.match(allWidths, /\.route-time \.seg\s*\{\s*margin:\s*0;\s*\}/);

// 専用名への変更を見送った汎用クラスの宣言を固定する。
assert.ok(cleanCss.includes(`.seg { display: flex; border: 1.5px solid var(--primary); border-radius: 999px; overflow: hidden; }`),
  `.seg の指定が変更されている`);
assert.ok(cleanCss.includes(`.seg button[aria-pressed="true"] { background: var(--primary); color: var(--primary-ink); font-weight: 700; }`),
  `.seg button[aria-pressed="true"] の指定が変更されている`);
assert.ok(cleanCss.includes(`.filters { flex-basis: 100%; }`),
  `.filters の指定が変更されている`);
assert.ok(cleanCss.includes(`.go { color: var(--accent); font-weight: 700; margin-left: auto; white-space: nowrap; }`),
  `.go の指定が変更されている`);
assert.ok(cleanCss.includes(`.badge { background: var(--primary); color: var(--primary-ink); border-radius: .35rem; padding: .05rem .5rem; font-size: .78rem; font-weight: 800; letter-spacing: .06em; }`),
  `.badge の指定が変更されている`);

// 高さの代替値と、動きの軽減・印刷用の上書きは順序を保つ。
for (const [selector, pair] of [
  [".place-map-box", "max-height: min(100%, 94vh); max-height: min(100%, 94dvh);"],
  ["#place-map-extra", "max-height: 25vh; max-height: 25dvh;"],
  [".family-box", "max-height: 94vh; max-height: 94dvh;"],
]) {
  const rule = cleanCss.split(selector + " {")[1]?.split("}")[0];
  assert.ok(rule?.includes(pair), selector + " の max-height は vh → dvh の順に両方残す");
}
assert.ok(cleanCss.includes(`.map-radar-btn { pointer-events: auto; min-height: 44px; padding: .35rem 1rem; border: 1px solid var(--line); border-radius: 999px; background: var(--surface); color: var(--ink); font-weight: 700; box-shadow: 0 2px 8px rgba(38, 36, 31, .35); cursor: pointer; }`),
  "雨雲レーダーのボタンの指定が変更されている");
assert.ok(cleanCss.includes(`.map-radar-btn[aria-pressed="true"] { background: var(--primary-dark); color: var(--primary-ink); border-color: var(--primary-dark); }`),
  "雨雲レーダー表示中のボタンの指定が変更されている");
assert.ok(cleanCss.includes(`.map-pin-stop { width: 15px; height: 15px; background: #26251f; border: 2.5px solid var(--accent); }`),
  "通常のバス停ピンの指定が変更されている");
assert.ok(cleanCss.includes(`.map-pin-stop.boarding { width: 23px; height: 23px; background: radial-gradient(circle, #26251f 0 30%, var(--accent) 38% 100%); border: 3px solid #26251f; }`),
  "乗車停留所のピンの指定が変更されている");
assert.ok(cleanCss.split(".map-pin-me::after {")[1]?.split("}")[0].includes("animation: me-radar 2s ease-out infinite;"),
  "現在地の波紋のアニメーションが変更されている");
const radarAt = cleanCss.indexOf("@keyframes me-radar");
const reduceAt = cleanCss.indexOf("@media (prefers-reduced-motion: reduce) { .map-pin-me::after");
assert.ok(radarAt >= 0 && reduceAt > radarAt, "現在地の波紋を止める指定は me-radar の後に置く");
const recordNoteAt = cleanCss.indexOf("#record-sheet .record-note {");
const printAt = cleanCss.indexOf("@media print {");
assert.ok(recordNoteAt >= 0 && printAt > recordNoteAt, "印刷用の指定は遅延記録票の画面用の指定の後に置く");

// --- 4. 余白と見出しの統一 ---
assert.ok(css.includes("section, aside { background: var(--surface); border-radius: 1rem; margin-bottom: 1rem; padding: 1rem; }"),
  "カードの余白（section の padding: 1rem）が統一ルールから外れている");
assert.ok(css.includes("h2 { font-size: 1.55rem; }"),
  "見出しの大きさ（h2: 1.55rem）が明示されていない");

// CSS 監査 §7 低-2 で保持を決めた、2 件目以降の区切り線を固定する。
assert.ok(css.includes(".major-stop-list li + li { border-top: 1px solid var(--line); }"),
  ".major-stop-list の区切り線のルールが変更されている");

// 複数の画面で共有する基本ルールの宣言を固定する。
assert.ok(css.includes(`.tl-dot { flex: none; width: .8rem; height: .8rem; border-radius: 50%; border: 3px solid var(--primary); background: var(--surface); margin-top: .28rem; position: relative; z-index: 1; }`),
  ".tl-dot の基本ルールが変更されている");
assert.ok(css.includes(`.tl-dot.tl-walk, .tl-dot.tl-tram { border: none; background: none; border-radius: 0; margin-top: .1rem; color: var(--muted); }`),
  "徒歩・市電のドットの共通ルールが変更されている");
assert.ok(css.includes(`.bus { background: white; border: 1px solid var(--line); border-radius: 1rem; padding: .8rem .9rem; margin-top: .6rem; box-shadow: 0 3px 10px rgba(38, 36, 31, .09); }`),
  ".bus の基本ルールが変更されている");
assert.ok(css.includes(`.bus .row .dest { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }`),
  ".bus .row .dest の基本ルールが変更されている");
assert.ok(css.includes(`.bus .row small { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }`),
  ".bus .row small の基本ルールが変更されている");
assert.ok(css.includes(`.bus.fd-card { content-visibility: auto; contain-intrinsic-size: auto 100px; }`),
  ".bus.fd-card の基本ルールが変更されている");
assert.ok(css.includes(`.bus time { font-size: 1.3rem; font-weight: 750; }`),
  ".bus time の基本ルールが変更されている");
assert.ok(css.includes(`.bus time, .bus .cd, .fd-next-tag, #bus-status, .tl-chip, .now-summary,
  .itin-total, .alight-banner { font-variant-numeric: tabular-nums; }`),
  "画面共通の数字の等幅指定が変更されている");
assert.ok(css.includes(`.route-group { background: white; border: 1px solid var(--line); border-radius: 1.25rem;
    padding: .9rem .8rem 1rem; box-shadow: 0 2px 10px rgba(60, 45, 5, .05); }`),
  ".route-group の基本ルールが変更されている");
assert.ok(css.includes(`#bousai-banner.bousai-advisory, #simple-bousai.bousai-advisory { background: #f7d54d; color: var(--ink); }`),
  "通常・かんたん共通の注意報の色が変更されている");
assert.ok(css.includes(`#bousai-banner.bousai-warning, #simple-bousai.bousai-warning { background: var(--alert); color: #fff; }`),
  "通常・かんたん共通の警報の色が変更されている");
assert.ok(css.includes(`#bousai-banner.bousai-special, #simple-bousai.bousai-special { background: #4a148c; color: #fff; }`),
  "通常・かんたん共通の特別警報の色が変更されている");
assert.ok(css.includes(`#bousai-banner.bousai-advisory { padding: .55rem 1rem; }`),
  "通常モードの注意報の余白が変更されている");
assert.ok(css.includes(`.route-cards-toggle .fold-chev, .route-fold .fold-chev { margin-left: auto; font-size: 1rem; }`),
  "バス候補と経路の開閉記号の共通ルールが変更されている");
assert.ok(css.includes(`.route-list, .simple-route-list { list-style: none; padding: 0; margin: 0; }`),
  "通常・かんたん共通のリストの初期化が変更されている");
assert.ok(css.includes(`main, footer { max-width: 54rem; margin: auto; padding: 1rem; }`),
  "main, footer の基本ルールが変更されている");
assert.ok(css.includes(`input, button { font: inherit; }`),
  "input, button の基本ルールが変更されている");
assert.ok(css.includes(`button, [role="button"] {
    -webkit-touch-callout: none;
    -webkit-user-select: none;
    user-select: none;
    touch-action: manipulation;
  }`),
  "button, [role=\"button\"] の基本ルールが変更されている");
assert.ok(css.includes(`button { background: white; color: var(--primary); border: 1px solid var(--line); border-radius: 999px; padding: .5rem .95rem; cursor: pointer; box-shadow: 0 2px 6px rgba(38, 36, 31, .07); }`),
  "button の基本ルールが変更されている");
assert.ok(css.includes(`#settings-support, #settings-gallery, #detail-delay-map { background: white; color: var(--primary); border: 1px solid var(--line); border-radius: 999px; padding: .5rem .95rem; cursor: pointer; box-shadow: 0 2px 6px rgba(38, 36, 31, .07); }`),
  "#settings-support, #settings-gallery, #detail-delay-map の基本ルールが変更されている");
assert.ok(css.includes(`input { min-width: 0; flex: 1 1 12rem; background: white; border: 1px solid var(--muted); border-radius: .5rem; padding: .55rem .75rem; }`),
  "input の基本ルールが変更されている");
assert.ok(css.includes(`.bar { display: flex; align-items: center; gap: .35rem; flex: 1 1 100%; min-width: 0; width: 100%; background: white;
    border: 1px solid var(--line); border-radius: 999px; padding: .32rem .32rem .32rem .8rem;
    box-shadow: 0 5px 16px rgba(38, 36, 31, .13); }`),
  ".bar の基本ルールが変更されている");
assert.ok(css.includes(`.bar-go { flex: none; border: 0; border-radius: 999px; background: var(--primary); color: var(--primary-ink);
    font-weight: 700; padding: .62rem 1.05rem; box-shadow: none; }`),
  ".bar-go の基本ルールが変更されている");

// 削除した未使用セレクター（.my-route-help は :is() 内と通常の列挙の両方）。
assert.doesNotMatch(css, /\.duty-entry-icon(?![\w-])/);
assert.doesNotMatch(css, /\.skel-title(?![\w-])/);
assert.doesNotMatch(css, /\.kansui-entry-title(?![\w-])/);
assert.doesNotMatch(css, /\.event-pop-title(?![\w-])/);
assert.doesNotMatch(css, /\.event-pop-lead(?![\w-])/);
assert.doesNotMatch(css, /\.simple-voice-sub(?![\w-])/);
assert.doesNotMatch(css, /#family-home(?![\w-])/);
assert.doesNotMatch(css, /#privacy-veil\s*>\s*img\.v-anim(?![\w-])/);
assert.doesNotMatch(css, /\.my-route-help(?![\w-])/);

// 遅れマップは通常モードだけ。キャッシュ描画後も最新の集計で更新する。
assert.match(html, /id="delay-map-entry" href="\/delay-map" hidden\b/);
assert.match(css, /body\.simple-mode #delay-map-entry \{ display: none;/);
const entryCode = home.slice(home.indexOf("let delayMapEntryBusy"), home.indexOf('window.addEventListener("pageshow", event'));
const cell = (avgMin, count = 1) => ({ avgMin, count, s: 32.79, n: 32.81, w: 130.7, e: 130.71 });
const nodes = {
  "home-view": {},
  "delay-map-entry": { hidden: true, setAttribute(key, value) { this[key] = value; } },
  "delay-map-summary": {},
  "delay-map-blobs": { replaceChildren(...items) { this.items = items; } },
};
const blobs = () => nodes["delay-map-blobs"].items;
const summary = nodes["delay-map-summary"];
const storage = new Map();
const key = "kumamoto-bus-delaymap-entry-cache";
const storageApi = { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) };
let requests = 0;
let payload = { cells: [cell(32), cell(8), cell(5), cell(2, 3)] };
const refresh = simple => new Function("$", "element", "simpleMode", "localStorage", "getJson", "Date",
  "const homeVisible = () => !simpleMode;\n" + entryCode + "return refreshDelayMapEntry;")(
  id => nodes[id], () => ({ style: { setProperty(k, v) { this[k] = v; } } }), simple, storageApi,
  async url => { requests++; assert.equal(url, "/api/delay-map"); if (!payload) throw Error(); return payload; },
  { now: () => 200000 });
await refresh(true)();
assert.equal(requests, 0);
const run = refresh(false);
const firstOpen = run();
assert.equal(nodes["delay-map-entry"].hidden, true);
await firstOpen;
assert.equal(nodes["delay-map-entry"].hidden, false);
assert.deepEqual(blobs().map(b => b.style.width), ["58px", "50px", "44px"]);
assert.deepEqual(blobs().map(b => b.style["--heat"]), ["#d43a2f", "#d43a2f", "#ef8a2a"]);
assert.equal(summary.textContent, "いま市内で平均約8分の遅れ");
assert.equal(nodes["delay-map-entry"]["aria-label"], "遅れマップ " + summary.textContent);
assert.deepEqual(JSON.parse(storage.get(key)).payload, payload);
// Only the count outside the top three changes (51/6 → 53/7).
payload = { cells: [cell(32), cell(8), cell(5), cell(2, 4)] };
await run();
assert.equal(summary.textContent, "いま市内で平均約7分の遅れ");
assert.equal(nodes["delay-map-entry"].hidden, true);
payload = { cells: [cell(7)] };
await run();
assert.equal(nodes["delay-map-entry"].hidden, true);
payload = { cells: [cell(4), cell(12)] };
await run();
assert.equal(nodes["delay-map-entry"].hidden, false);
payload = { cells: [] };
await run();
assert.equal(nodes["delay-map-entry"].hidden, true);
assert.equal(summary.textContent, "今、遅れているエリアを地図で見る");
for (const cells of [[cell(8), cell(0, 9)], [cell(8, 0)]]) {
  payload = { cells };
  await run();
  assert.equal(nodes["delay-map-entry"].hidden, true);
  assert.equal(summary.textContent, "今、遅れているエリアを地図で見る");
}
payload = { cells: [cell(2)] };
await run();
assert.equal(blobs().length, 0);
assert.equal(summary.textContent, "今、遅れているエリアを地図で見る");
payload = null;
const cache = at => storage.set(key, JSON.stringify({ at, payload: { cells: [cell(3), cell(2)] } }));
cache(20000);
await run();
assert.equal(blobs().length, 0);
cache(20001);
const pending = refresh(false)();
assert.equal(nodes["delay-map-entry"].hidden, true);
assert.equal(blobs().length, 1);
assert.equal(blobs()[0].style["--heat"], "#f2c230");
for (const axis of ["left", "top"]) assert.ok(Math.abs(parseFloat(blobs()[0].style[axis]) - 50) < .001);
await pending;
assert.match(summary.textContent, /約2分/);
storage.set(key, JSON.stringify({ at: 200000, payload: { cells: [cell(8)] } }));
const failedRefresh = refresh(false)();
assert.equal(summary.textContent, "いま市内で平均約8分の遅れ");
assert.equal(nodes["delay-map-entry"].hidden, false);
await failedRefresh;
assert.equal(nodes["delay-map-entry"].hidden, false);
console.log("test-homepolish: ok");
