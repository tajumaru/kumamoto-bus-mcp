import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

// フッターと道路の帯を隠す画面では、道路が担っていた一番下の余白が
// 無くなるため、body の下余白で補わないと、一番下の内容が下のバーに
// 隠れてスクロールでも届かなくなる（2026-12-29、設定画面の
// のるくまギャラリーのリンクが押せなかった実例）。
// フッターと道路を隠す画面を増やす時は、このテストの対象にも足すこと。

// body の下余白で補う画面（style.css の例外リストに在ること）
const bodyPadTargets = [
  ["#create-view", "送る作成"],
  ["#my-route-view", "いつもの便"],
  ["#favorites-view", "お気に入り"],
  ["#settings-view", "設定"],
  ["#duty-view", "当番医"],
  ["#pickup-view", "待つココ"],
  ["#home-view.gohome", "自宅に帰る"],
];
const padRuleStart = css.indexOf("body:not(.simple-mode):has(#create-view:not([hidden]))");
assert.ok(padRuleStart >= 0, "body の下余白の例外リストが在る");
const padRuleEnd = css.indexOf("{ padding-bottom: var(--bottom-bar-space); }", padRuleStart);
assert.ok(padRuleEnd > padRuleStart, "例外リストは下余白の指定に続く");
const padRule = css.slice(padRuleStart, padRuleEnd);
for (const [sel, label] of bodyPadTargets) {
  const esc = sel.replace(/[.#]/g, "\\$&");
  assert.match(padRule, new RegExp(`body:not\\(\\.simple-mode\\):has\\(${esc}:not\\(\\[hidden\\]\\)\\)`),
    `${label}では body の下余白で補う`);
}
// 現在地の一覧（ホームの nearby 表示）もフッターと道路を隠すので対象
assert.match(padRule, /body:not\(\.simple-mode\):has\(#home-view:not\(\[hidden\], \.gohome\) > #departures\.nearby:not\(\[hidden\]\)\)/,
  "現在地の一覧でも body の下余白で補う");

// 遅れの記録は画面自体の下余白で補う（従来どおり）
assert.match(css, /#delay-record-view\s*\{\s*padding-bottom:\s*var\(--bottom-bar-space\);/,
  "遅れの記録は画面の下余白で補う");

// 対象の画面でフッターと道路が隠れること自体は test-subfooter.mjs が固定する。
console.log("test-bottomspace: ok");
