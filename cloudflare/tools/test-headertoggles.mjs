// 表示切替の配置と既存の移行リンクの回帰テスト。
// 既存の移行リンク（#s=）を開いた時の受け取り処理は壊さないこと。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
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

const header = html.match(/<header>([\s\S]*?)<\/header>/)?.[1];
const settings = html.match(/<main id="settings-view"[^>]*>([\s\S]*?)<\/main>/)?.[1];
assert.ok(header && settings);
assert.doesNotMatch(header, /class="themes"/);
const headerButtons = header.match(/<button[^>]*>/g);
assert.equal(headerButtons?.length, 3);
assert.equal(headerButtons[2], '<button type="button" id="header-duty" hidden>');
assert.match(header, /id="service-type"[\s\S]*id="mode-simple" aria-label="かんたんモードにする" aria-pressed="false">あ<\/button>[\s\S]*id="mode-normal" aria-label="通常モードにする" aria-pressed="true">あ<\/button>/);
assert.doesNotMatch(html, /id="family-dest-open"/);
for (const toggle of ["data-font-toggle", "data-romaji-toggle"]) {
  assert.equal(html.split(toggle).length - 1, 1);
  assert.ok(settings.includes(toggle));
}

// --- core.js の構文が壊れていない ---
await run("node", ["--check", new URL("../public/js/core.js", import.meta.url).pathname]);

console.log("test-headertoggles: OK");
