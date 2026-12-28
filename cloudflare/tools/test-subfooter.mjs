import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");

// 子画面ではフッター（バスの車体）と道路の帯を出さない（2026-12-28 本人承認）。
// ホーム画面では今までどおり出す。クレジット文はホームのフッターに残る。
const targets = [
  ["#duty-view", "当番医"],
  ["#delay-record-view", "遅れの記録"],
  ["#settings-view", "設定"],
  ["#home-view.gohome", "自宅に帰る"],
];
for (const [sel, label] of targets) {
  const esc = sel.replace(/[.#]/g, "\\$&");
  assert.match(css, new RegExp(`body:has\\(${esc}:not\\(\\[hidden\\]\\)\\)\\s+footer\\s*,[^{}]*\\{\\s*display:\\s*none;`),
    `${label}でフッターを隠す`);
  assert.match(css, new RegExp(`body:has\\(${esc}:not\\(\\[hidden\\]\\)\\)\\s+\\.road\\s*,[^{}]*\\{\\s*display:\\s*none;`),
    `${label}で道路の帯を隠す`);
}
// ホーム画面（通常表示）ではフッターを隠さない：gohome でない #home-view を
// 対象にした footer 非表示セレクタが無いこと。
assert.doesNotMatch(css, /body:has\(#home-view:not\(\[hidden\]\)\)\s+footer/,
  "ホーム画面のフッターは隠さない");
assert.doesNotMatch(css, /body:has\(#home-view:not\(\[hidden\]\)\)\s+\.road/,
  "ホーム画面の道路の帯は隠さない");
// フッター本体とクレジット文は index.html に残っている（ホームで出す）。
assert.match(html, /<footer>\s*<div class="footer-full">/,
  "フッター本体が残っている");
assert.match(html, /CC BY 4\.0/,
  "クレジット文（CC BY 4.0）がフッターに残っている");
assert.match(html, /<div class="road" aria-hidden="true"><\/div>/,
  "道路の帯の要素が残っている");
console.log("subfooter: OK");
