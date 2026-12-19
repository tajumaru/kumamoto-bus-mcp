import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");

assert.match(css, /body:not\(\.simple-mode\):has\(#pickup-view:not\(\[hidden\]\)\)\s*>\s*header\s*,[^{}]*\{\s*display:\s*none;/,
  "通常モードの待つココでヘッダーを隠す");
assert.match(css, /:is\(h1,\s*h2,\s*h3\)\[tabindex="-1"\]:focus,\s*#my-route-pair:focus\s*\{\s*outline:\s*none;/,
  "見出しと経路の説明にフォーカス枠を出さない");
for (const id of ["pickup-title", "delay-record-title"]) {
  assert.match(html, new RegExp(`<h[123]\\b(?=[^>]*id="${id}")(?=[^>]*tabindex="-1")`),
    `${id} が見出しの共通ルールに該当する`);
}
console.log("pickup-header: OK");
