// public/index.html の静的テスト。
// インライン <script> の構文チェックと、画面が依存する主要 id の存在を検証する。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");

// --- 主要 id の存在（JS が getElementById 相当で掴む要素） ---
const requiredIds = [
  "status", "alerts", "service-type",
  "home-view", "settings-view", "settings-title", "settings-display-title",
  "settings-home-title", "settings-home-status", "settings-home-edit",
  "data-update", "data-update-text", "data-update-close",
  "install-guide", "install-ios", "install-android", "install-guide-close",
  "guide-card", "guide-close", "guide-open",
  "stop-form", "stop-query", "stop-results", "geo-button", "geo-status",
  "voice-button", "voice-status",
  "place-form", "place-map-pick", "place-query", "place-status", "places", "nearby", "route-reset",
  "place-voice-button", "place-voice-status",
  "route-voice-button", "route-voice-status",
  "place-favs", "place-actions", "place-actions-name", "place-actions-near", "place-fav-toggle", "place-map-open",
  "time-mode-depart", "time-mode-arrive", "arrive-by-time",
  "departures", "stop-title", "stop-actions", "bus-status", "buses",
  "details", "detail-title", "detail-icons", "detail-back-row", "detail-back-itinerary", "detail-trend", "detail-status", "map-toggle", "map", "map-radar-ui", "map-radar-btn", "map-radar-time", "map-radar-legend", "route-list",
  "itinerary", "itinerary-title", "itinerary-sub", "itinerary-fare", "itinerary-steps", "itinerary-back",
  "itinerary-icons", "share-itinerary", "itinerary-share-status", "itinerary-map-open",
  "itinerary-back-row", "itinerary-return", "itinerary-return-open", "itinerary-return-view",
  "itinerary-return-form", "itinerary-return-time", "itinerary-return-search", "itinerary-return-note",
  "itinerary-return-cancel", "itinerary-return-results", "itinerary-return-cards",
  "itinerary-return-status", "itinerary-return-back",
  "itin-detail", "itin-detail-title", "itin-detail-sub", "itin-detail-fare", "itin-detail-list", "itin-detail-back",
  "itin-detail-icons", "share-itin-detail", "itin-detail-share-status", "itin-detail-map-open",
  "share-bus", "share-status", "simple-share-bus", "simple-share-status",
  "simple-stop-voice-button", "simple-stop-voice-status",
  "simple-voice", "simple-voice-back", "simple-voice-title", "simple-voice-message",
  "simple-voice-candidates", "simple-voice-buses",
];
for (const id of requiredIds) {
  assert.ok(html.includes(`id="${id}"`), `必須要素 id="${id}" が index.html にない`);
}
assert.match(html, /<button type="button" id="route-reset" hidden><svg[^>]*stroke="currentColor"[^>]*aria-hidden="true"[^>]*>.*?<\/svg>入力を消す<\/button>/,
  "行き先検索の入力を消すボタンにアイコンと文言がある");
assert.match(html, /<title>[^<]+<\/title>/, "<title> がある");
// お気に入り専用の一覧は廃止し、「いつものバス停」の1リストに統合した
// （☆ のバス停はそちらで先頭に固定される）。別セクションを戻さない。
assert.ok(!html.includes('id="favorite-results"'),
  "お気に入り専用の一覧（#favorite-results）が残っている");
assert.ok(!html.includes("<h2>お気に入り</h2>"),
  "お気に入りの別セクション見出しが残っている");
assert.ok(html.includes('id="usual-section"') && html.includes('id="usual-stops"'),
  "統合先の「いつものバス停」セクションがない");
// 行き先の場所への操作（お気に入り登録・地図）は、候補の直下の塊に
// アイコンボタンで並ぶ（バス停ヘッダーと同じ流儀）。大きな文字ボタンは残さない。
assert.match(html, /id="place-fav-toggle" class="icon-btn fav-icon" aria-label="この場所をお気に入りに登録"/,
  "場所のお気に入りはアイコンボタンになっている");
assert.match(html, /id="place-map-open" class="icon-btn" aria-label="この場所の地図を見る"/,
  "場所の地図はアイコンボタンになっている");
assert.ok(!html.includes('id="place-fav-row"') && !html.includes('id="place-map-row"'),
  "旧い配置（候補の上のお気に入り行・バス停一覧の下の地図行）が残っていない");
// 行き先は①の枠（.route-group）の中でカードにして一番強く見せ、
// 時間指定も同じ枠の中に行き先カード→時間の順で収める。①と時間を
// 区切り線で分けない（本人指摘 2026-12-06）。
const routeGroupAt = html.indexOf('class="route-group"');
const destCardAt = html.indexOf('id="place-actions"');
const routeTimeAt = html.indexOf('class="route-time"');
assert.ok(routeGroupAt !== -1 && destCardAt > routeGroupAt && routeTimeAt > destCardAt,
  "①の枠の中に行き先カード→時間指定の順で収まっていない");
assert.match(html, /class="place-card-label">行き先</,
  "行き先カードに「行き先」ラベルがない");
assert.match(html, /class="place-card-sub">への行き方です</,
  "行き先カードの補足（への行き方です）がない");
// 詳細画面の「家族に送る」は見出し横のアイコンボタン（☆・共有と同じ流儀）。
assert.match(html, /id="share-bus" class="icon-btn share-icon" aria-label="家族に送る"/,
  "詳細画面の共有はアイコンボタンになっている");
assert.ok(!html.includes("<button type=\"button\" id=\"share-bus\">家族に送る</button>"),
  "詳細画面に大きな文字ボタン「家族に送る」が残っていない");
// 行き方案内と全体の時刻表の「旅程を送る」も、見出し横のアイコン
// ボタンで揃える（詳細画面の共有と同じ流儀）。
assert.match(html, /id="share-itinerary" class="icon-btn share-icon" aria-label="旅程を送る"/,
  "案内の共有はアイコンボタンになっている");
assert.match(html, /id="share-itin-detail" class="icon-btn share-icon" aria-label="旅程を送る"/,
  "全体の時刻表の共有はアイコンボタンになっている");
// 段階2: スタイルは style.css へ分離し、<head> の link で読み込む（インライン <style> は残さない）。
assert.ok(html.includes('<link rel="stylesheet" href="/style.css">'), "style.css の <link> がない");
assert.ok(!html.includes("<style"), "インライン <style> が残っている");

// --- インライン script の構文チェック ---
const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
  .map(match => match[1]);
assert.ok(scripts.length >= 1, "インライン script が見つからない");
for (const [index, source] of scripts.entries()) {
  const file = join(tmpdir(), `busdoko-page-script-${process.pid}-${index}.js`);
  await writeFile(file, source);
  try {
    await run(process.execPath, ["--check", file]);
  } catch (error) {
    assert.fail(`インライン script #${index + 1} の構文エラー:\n${error.stderr || error.message}`);
  } finally {
    await rm(file, { force: true });
  }
}

// --- 段階3: 本体スクリプトは public/js/ へ分割し、<script src> を元の順序で読み込む ---
const expectedScripts = [
  "core.js", "qr.js", "simple.js", "home.js", "push.js", "stops.js", "departures.js",
  "detail.js", "map.js", "places.js", "route.js", "walk-direction.js", "poi.js", "realtime.js",
  "data.js", "startup.js",
];
const scriptTags = [...html.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)]
  .map(match => `${match[1]}.js`);
assert.deepEqual(scriptTags, expectedScripts, "本体 JS の <script src> の並びが想定と違う");
// 分割した各ファイルの構文も、インライン時代と同じく全数チェックする。
for (const name of expectedScripts) {
  const source = await readFile(new URL(`../public/js/${name}`, import.meta.url), "utf8");
  const file = join(tmpdir(), `busdoko-page-js-${process.pid}-${name}`);
  await writeFile(file, source);
  try {
    await run(process.execPath, ["--check", file]);
  } catch (error) {
    assert.fail(`public/js/${name} の構文エラー:\n${error.stderr || error.message}`);
  } finally {
    await rm(file, { force: true });
  }
}

console.log(`test-page: OK（必須 id ${requiredIds.length} 件、インライン script ${scripts.length} 本の構文を確認）`);
