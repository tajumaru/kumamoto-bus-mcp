// ヘッダーの表示切り替えボタン並び（.themes）の回帰テスト。
// 2026-12-06：ボタンが4つに増えた時に実機で重なって右端からはみ出した。
// 本人の判断で「設定を移す」ボタンを画面から外し（作る入口だけを消す）、
// 残りの並びは入り切らない時に2段へ折り返すようにした。
// 既存の移行リンク（#s=）を開いた時の受け取り処理は壊さないこと。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const core = await readFile(new URL("../public/js/core.js", import.meta.url), "utf8");

// --- 「設定を移す」の作る入口は画面から消えている ---
assert.ok(!html.includes('id="settings-share"'), "設定を移すボタン（#settings-share）が残っている");
assert.ok(!html.includes("設定を移す"), "「設定を移す」の文言が index.html に残っている");
assert.ok(!html.includes('id="settings-share-status"'), "作る側専用のステータス要素が残っている");
assert.ok(!core.includes("shareSettings"), "core.js に作る側の処理（shareSettings）が残っている");
assert.ok(!core.includes("buildSettingsUrl"), "core.js に作る側の処理（buildSettingsUrl）が残っている");
assert.ok(!core.includes('$("settings-share")'), "core.js が消えたボタンを掴みにいっている");

// --- 受け取り側（#s= の取り込み）は残っている ---
assert.ok(core.includes("function importSettingsFromHash()"), "受け取り処理 importSettingsFromHash がない");
assert.ok(core.includes("importSettingsFromHash();"), "受け取り処理が呼ばれていない");
assert.ok(core.includes("s=([A-Za-z0-9_-]+)"), "#s= の読み解きが残っていない");
assert.ok(core.includes("function decodeSettingsText("), "受け取り用の decodeSettingsText がない");

// --- 残りのボタン3つは揃っている ---
assert.ok(html.includes("data-font-toggle"), "文字サイズの切り替えボタンがない");
assert.ok(html.includes("data-romaji-toggle"), "ローマ字の切り替えボタンがない");
assert.ok(html.includes('id="family-dest-open"'), "行き先ボタンを作るボタンがない");

// --- 並びは折り返せる（nowrap に戻さない） ---
const themesRule = [...css.matchAll(/\.themes\s*\{[^}]*\}/g)]
  .map(m => m[0]).find(rule => rule.includes("display: flex")) ?? "";
assert.ok(themesRule.includes("flex-wrap: wrap"), ".themes が flex-wrap: wrap になっていない");
assert.ok(!themesRule.includes("nowrap"), ".themes に nowrap が残っている（はみ出しの再発）");

// --- core.js の構文が壊れていない ---
await run("node", ["--check", new URL("../public/js/core.js", import.meta.url).pathname]);

console.log("test-headertoggles: OK");
