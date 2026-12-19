import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const homeJs = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
const simpleJs = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");

assert.match(css, /body:not\(\.simple-mode\):has\(#pickup-view:not\(\[hidden\]\)\)\s*>\s*header\s*,[^{}]*\{\s*display:\s*none;/,
  "通常モードの待つココでヘッダーを隠す");
assert.match(css, /body:has\(#pickup-view:not\(\[hidden\]\)\)\s+footer\s*,[^{}]*\{\s*display:\s*none;/,
  "待つココでフッターを隠す");
assert.match(css, /body:has\(#pickup-view:not\(\[hidden\]\)\)\s+\.road\s*,[^{}]*\{\s*display:\s*none;/,
  "待つココで道路を隠す");
assert.match(css, /#pickup-search::after\s*\{[^{}]*background:\s*url\("\.\/pickup-scene\.webp"\)\s+center\s*\/\s*contain/,
  "バス停選びの下に景色全体を表示する");
assert.match(css, /\.pickup-track::before\s*\{[^{}]*background:\s*url\("\.\/pickup-scene\.webp"\)\s+center\s*\/\s*contain/,
  "次のバスのカードに景色全体を表示する");
assert.match(css, /:is\(h1,\s*h2,\s*h3\)\[tabindex="-1"\]:focus,\s*#my-route-pair:focus\s*\{\s*outline:\s*none;/,
  "見出しと経路の説明にフォーカス枠を出さない");
assert.match(css, /\.visually-hidden\s*\{[^}]*position:\s*absolute;/,
  "見た目だけ隠す共通ルールがある");
assert.match(homeJs, /pickupTitle\.classList\.add\("visually-hidden"\)/,
  "バス停選び・乗ったよ！の見出しは見た目だけ隠す");
assert.match(homeJs, /\$\("pickup-title"\)\.classList\.add\("visually-hidden"\)/,
  "リンク・番号からの復元でも見出しは見た目だけ隠す");
assert.match(simpleJs, /\$\("pickup-title"\)\.classList\.add\("visually-hidden"\)/,
  "ドア画面（送る）でも見出しは見た目だけ隠す");
assert.doesNotMatch(homeJs + simpleJs, /pickup-title"\)\.classList\.remove\("visually-hidden"\)|pickupTitle\.classList\.remove\("visually-hidden"\)|pickupTitle\.classList\.toggle\("visually-hidden",\s*false\)/,
  "見出しを再表示する経路を残さない");
for (const id of ["pickup-title", "create-title"]) {
  assert.match(html, new RegExp(`<h[123]\\b(?=[^>]*id="${id}")(?=[^>]*class="visually-hidden")`),
    `${id} は初期表示から見た目だけ隠す`);
}
for (const id of ["pickup-title", "delay-record-title"]) {
  assert.match(html, new RegExp(`<h[123]\\b(?=[^>]*id="${id}")(?=[^>]*tabindex="-1")`),
    `${id} が見出しの共通ルールに該当する`);
}
console.log("pickup-header: OK");
