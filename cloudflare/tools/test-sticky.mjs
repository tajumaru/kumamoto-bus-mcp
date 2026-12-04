// ヘッダー帯（.led）の追従のテスト。スクロール時に残るのは帯だけで、
// 日付・ダイヤの注記行と設定ピルは流れて消えること。追従中は is-stuck で
// 帯が細くなること（タイトルは残り、小見出しは隠れ、絵は小さくなる）。
// 対象は public/index.html の構造、public/style.css の .led ルール、
// public/js/startup.js の is-stuck 付け外し。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const style = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const startup = await readFile(new URL("../public/js/startup.js", import.meta.url), "utf8");

function ruleBody(source, selector) {
  const start = source.indexOf(selector);
  assert.ok(start >= 0, `${selector} が無い`);
  const open = source.indexOf("{", start);
  const close = source.indexOf("}", open);
  assert.ok(open >= 0 && close > open, `${selector} のルール本体が無い`);
  return source.slice(open + 1, close);
}

// --- 帯はヘッダーの外（body 直下）にあり、注記とピルはヘッダー側に残る ---
// sticky は親要素の範囲内でしか効かないため、帯がヘッダーの中にあると
// ヘッダーの高さ分しか追従できない。帯を body 直下に出すのが前提。
{
  const ledAt = html.indexOf('<div class="led">');
  const headerOpen = html.indexOf("<header>");
  const headerClose = html.indexOf("</header>");
  assert.ok(ledAt >= 0, ".led が無い");
  assert.ok(headerOpen >= 0 && headerClose > headerOpen, "<header> が無い");
  assert.ok(ledAt < headerOpen, ".led は <header> の外（前）にある");
  const headerBody = html.slice(headerOpen, headerClose);
  assert.ok(!headerBody.includes('class="led"'), "ヘッダー内に .led が残っていない");
  assert.ok(headerBody.includes('id="service-type"'), "日付・ダイヤの注記はヘッダー側に残る");
  assert.ok(headerBody.includes('class="themes"'), "設定ピルはヘッダー側に残る");
}

// --- 帯だけが sticky で上端に残る ---
{
  const led = ruleBody(style, "\n  .led {");
  assert.match(led, /position:\s*sticky/, ".led は sticky");
  assert.match(led, /top:\s*0/, ".led は上端に残る");
  const header = ruleBody(style, "\n  header {");
  assert.ok(!/position:\s*(sticky|fixed)/.test(header), "ヘッダー自体は追従しない");
}

// --- 追従中は細くなる（タイトルは残り、小見出しは隠れ、絵は小さくなる） ---
{
  const stuck = ruleBody(style, ".led.is-stuck {");
  assert.match(stuck, /padding-bottom:\s*\.45rem/, "追従中は帯の余白が細い");
  const stuckTitle = ruleBody(style, ".led.is-stuck .led-title {");
  assert.match(stuckTitle, /font-size:\s*1\.12rem/, "追従中もタイトルは読める大きさ");
  const stuckSub = ruleBody(style, ".led.is-stuck .led-sub {");
  assert.match(stuckSub, /display:\s*none/, "追従中は英語の小見出しを隠す");
  const stuckArt = ruleBody(style, ".led.is-stuck .led-art {");
  assert.match(stuckArt, /width:\s*92px/, "追従中は絵が小さくなる");
}

// --- scrollIntoView の先頭が帯の下に隠れない ---
{
  assert.match(style, /main > section, main > aside \{ scroll-margin-top:/, "本文のスクロール余白がある");
}

// --- 帯とヘッダーの間に白い帯が出ない ---
// 帯をヘッダーの外へ出したため、ヘッダー内の最初の子の上マージンが
// ヘッダーを突き抜けて相殺され、帯との間にページ背景が見えていた。
// header の display: flow-root で子のマージンを内側に留める。
{
  const header = ruleBody(style, "\n  header {");
  assert.match(header, /display:\s*flow-root/, "ヘッダーは子のマージンを内側に留める");
}

// --- スクロールで is-stuck を付け外しする ---
{
  assert.ok(startup.includes('classList.toggle("is-stuck", window.scrollY > 4)'), "startup.js が is-stuck を付け外しする");
  assert.ok(startup.includes('addEventListener("scroll", syncBand, { passive: true })'), "スクロールで同期する");
}

console.log("test-sticky: ok");
