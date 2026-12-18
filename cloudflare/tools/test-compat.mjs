// public/index.html の機種・ブラウザ互換ガードのテスト。
// 新しい JS API をガードなしで呼ぶと、古い Safari（iOS 15.3 以下など）で
// TypeError になり、呼び出し側の読み込みごと黙って死ぬ:
// - AbortSignal.timeout（Safari 15.4+）: リアルタイム取得と、
//   trip-map / stops-routes / stops-geo / route-map の読み込みで使っていた。
//   特に getJson へ signal として渡す形は、引数の評価時点で投げるため
//   .catch にも届かず、読み込み用 Promise が永久に reject されたまま
//   になっていた（路線情報は本体へのフォールバックにも到達しない）。
// - AbortSignal.any（Safari 17.4+）: 地名検索と道路経路で使っていた。
// - Object.hasOwn（Safari 15.4+）: 便の照合（currentTrip）で使っていた。
// - String.prototype.at（Safari 15.4+）: ローマ字変換で使っていた。
// - ??=（Safari 14.1+）: 構文自体が読めない環境ではスクリプト全体が死ぬ。
// ここでは「ヘルパー（timeoutSignal / anySignal）の外で新しい API を
// 直接呼ばない」ことと、ヘルパーの代替実装が実際に効くことを検証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

import { publicScripts } from "./public-js.mjs";

// 遅延読み込みの JS も対象にする。
const root = new URL("../", import.meta.url);
const pageHtml = await readFile(new URL("public/index.html", root), "utf8");
assert.match(pageHtml, /<script src="\/js\//);
const scripts = await publicScripts(root);
assert.ok(scripts.length > 0);
const scriptParts = await Promise.all(scripts.map(path => readFile(new URL(path, root), "utf8")));
const html = pageHtml + "\n" + scriptParts.join("\n");
// 段階2でスタイルは public/style.css へ分離した。CSS の検査はそちらを見る。
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

// --- ヘルパーの外に新しい API の直接呼び出しが無いこと ---
const helperSources = [sliceFunction("timeoutSignal"), sliceFunction("anySignal")];
let rest = html;
for (const source of helperSources) rest = rest.replace(source, "");
for (const pattern of ["AbortSignal.timeout(", "AbortSignal.any(", "Object.hasOwn(", ".at(", "??=", "||=", "&&="]) {
  assert.ok(!rest.includes(pattern), `ヘルパーの外で ${pattern} を直接使っている`);
}

// --- 代替実装の挙動: AbortSignal.timeout / .any が無い環境を再現する ---
class FakeAbortSignal {}
// 検証完了後に、合成シグナル用の長いタイマーだけでプロセスを待たせない。
const sandbox = {
  AbortSignal: FakeAbortSignal, AbortController, clearTimeout,
  setTimeout: (...args) => setTimeout(...args).unref(),
};
vm.runInNewContext(helperSources.join("\n"), sandbox);
assert.equal(typeof sandbox.timeoutSignal, "function");
assert.equal(typeof sandbox.anySignal, "function");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// timeoutSignal: 指定時間で abort される
const timed = sandbox.timeoutSignal(20);
assert.equal(timed.aborted, false);
await sleep(50);
assert.equal(timed.aborted, true);

// anySignal: 元の signal の abort に追随する
const source = new AbortController();
const combined = sandbox.anySignal([source.signal, sandbox.timeoutSignal(60000)]);
assert.equal(combined.aborted, false);
source.abort();
assert.equal(combined.aborted, true);

// anySignal: 既に abort 済みの signal を渡したら即 abort 状態になる
const pre = new AbortController();
pre.abort();
assert.equal(sandbox.anySignal([pre.signal]).aborted, true);

// anySignal: タイムアウト側でも abort される
const timedCombined = sandbox.anySignal([new AbortController().signal, sandbox.timeoutSignal(20)]);
await sleep(50);
assert.equal(timedCombined.aborted, true);

// --- CSS のフォールバック（dvh は Safari 15.4+） ---
const vhBox = css.indexOf("max-height: min(100%, 94vh);");
const dvhBox = css.indexOf("max-height: min(100%, 94dvh);");
assert.ok(vhBox >= 0 && dvhBox > vhBox, "地図モーダルの max-height に vh フォールバックが無い");
const vhExtra = css.indexOf("max-height: 25vh;");
const dvhExtra = css.indexOf("max-height: 25dvh;");
assert.ok(vhExtra >= 0 && dvhExtra > vhExtra, "施設一覧の max-height に vh フォールバックが無い");

console.log("test-compat: ok");
