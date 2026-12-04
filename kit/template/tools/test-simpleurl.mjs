// かんたんモードでバス停を開いた時、通常モードと同じく URL が
// 選んだバス停に同期されることのテスト（レビュー第5弾・低7）。
// 同期しないと、再読み込みで URL に残った通常モード側のバス停が
// 復元され、かんたんで選んだバス停から戻ってしまう。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 段階3: 本体スクリプトは public/js/ へ分割した。検査対象は index.html と、
// <script src> の読み込み順に連結した JS 全文とする（検査の総量は分割前と同じ）。
const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

const replaced = [];
const historyStub = { replaceState: (state, title, url) => replaced.push(url) };
const stopsByName = new Map([["保田窪一丁目", ["s1"]], ["水道町", ["s2"]]]);
const $stub = () => ({ scrollIntoView() {} });

const factory = new Function(
  "stopsByName", "history", "$",
  `let headFilter = "x", fulldayMode = true, platformFilter = "y";
   let selection = { stopName: "水道町" }, activeBus = 1, simpleView = "home";
   const stopSpeech = () => {}, recordUsual = () => {}, recordRecent = () => {};
   const clearAlightAlarm = () => {}, renderSimpleViews = () => {}, refreshRealtime = () => {};
${sliceFunction("sharePath")}
${sliceFunction("simpleOpenStop")}
   return { open: simpleOpenStop, state: () => ({ selection, simpleView }) };`,
);
const env = factory(stopsByName, historyStub, $stub);

env.open("保田窪一丁目");
assert.equal(env.state().selection.stopName, "保田窪一丁目", "選択が切り替わる");
assert.equal(env.state().simpleView, "departures", "発車表示へ進む");
assert.equal(replaced.length, 1, "URL が1回書き換わる");
assert.equal(new URLSearchParams(replaced[0]).get("name"), "保田窪一丁目",
  "URL は選んだバス停を指す（再読み込みでこのバス停が復元される）");

console.log("test-simpleurl: OK（かんたんモードのバス停選択が URL に同期される）");
