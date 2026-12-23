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

const start = html.indexOf("const stopNotice =");
const end = html.indexOf("function renderDepartures()", start);
assert.ok(start >= 0 && end > start);
const [jst] = html.match(/^const jst = .*;$/m);
const visible = new Function(jst + "\n" + html.slice(start, end) +
  "return stopNoticeVisible.bind(null, stopNotice);")();

const target = "kumabus:100054_9";
const timestamp = time => Date.parse(`2026-12-${time}+09:00`);
for (const time of ["18T09:00", "21T10:00", "25T16:59"]) {
  assert.equal(visible(target, timestamp(time)), true, time);
}
for (const time of ["18T08:59", "19T10:00", "25T17:00", "26T10:00"]) {
  assert.equal(visible(target, timestamp(time)), false, time);
}
for (const id of ["sankobus:104789_1", "sankobus:104789_2", undefined]) {
  assert.equal(visible(id, timestamp("21T10:00")), false, String(id));
}
console.log("stop notice OK");
