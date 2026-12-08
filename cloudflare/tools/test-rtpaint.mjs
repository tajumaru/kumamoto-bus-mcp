// public/index.html の paintRtStatus と renderDepartures の相互再入テスト。
// paintRtStatus は予測の鮮度（predictionsLive）が切り替わると発車表示を
// 描き直すが、renderDepartures は末尾で paintRtStatus(true) を呼び戻す。
// 鮮度フラグ（rtFreshPainted）を描き直しより後に更新していた頃は、
// 切り替わりを再検知し続けて相互再帰になり RangeError になっていた。
// フラグを先に更新すれば、切り替わり1回につき描き直しは1回で止まる。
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

function sliceLine(marker) {
  const start = html.indexOf(marker);
  assert.ok(start >= 0, `${marker} が無い`);
  return html.slice(start, html.indexOf("\n", start) + 1);
}

const factory = new Function(
  "realtime",
  "document",
  `${sliceLine("const RT_PREDICTION_TTL")}` +
  `${sliceFunction("predictionsLive")}\n` +
  "let rtState = \"live\";\n" +
  "const rtStatusText = () => \"状態文\";\n" +
  // 終バス後の取得停止（rtQuietHours）は test-rtquiet が守る。ここでは
  // 常に停止しない側に倒し、鮮度切替の再入だけを見る。
  "const rtQuietHours = () => false;\n" +
  `${sliceLine("let rtPainted")}` +
  `${sliceLine("let rtFreshPainted")}` +
  // DOM は bus-status 要素だけを返すスタブにする。
  "const statusEl = { textContent: \"\", classList: { toggle: () => {} } };\n" +
  "const $ = id => (id === \"bus-status\" ? statusEl : null);\n" +
  "let fullLoaded = true;\n" +
  "let renders = 0;\nlet detailUpdates = 0;\nlet usualRenders = 0;\n" +
  // renderDepartures の実物は末尾で paintRtStatus(true) を呼び戻す
  // （index.html の該当行）。その再入だけを再現するスタブ。
  "function renderDepartures() { renders++; paintRtStatus(true); }\n" +
  "const updateDetails = () => { detailUpdates++; };\n" +
  "const renderUsual = () => { usualRenders++; };\n" +
  `${sliceFunction("paintRtStatus")}\n` +
  "return { paintRtStatus, counts: () => ({ renders, detailUpdates, usualRenders }) };",
);

const nowSec = Math.floor(Date.now() / 1000);
const realtime = { trips: {}, generatedAt: nowSec, feedAt: nowSec, alerts: [] };
const doc = { hidden: false };
const env = factory(realtime, doc);

// 初回表示: 鮮度フラグが未確定（null）なので描き直しは走らない。
env.paintRtStatus();
assert.deepEqual(env.counts(), { renders: 0, detailUpdates: 0, usualRenders: 0 },
  "初回は描き直ししない");

// 鮮度が保たれている間は、毎秒の定期呼び出しでも描き直ししない。
env.paintRtStatus();
assert.equal(env.counts().renders, 0, "鮮度が変わらなければ描き直ししない");

// フィードが止まって鮮度が切れる（feedAt が TTL を超えて古くなる）。
realtime.feedAt = nowSec - 181 - 60;
// 切り替わりの検知で描き直しはちょうど1回。再入しても再検知しない
// （修正前はここで RangeError: Maximum call stack size exceeded）。
env.paintRtStatus();
assert.deepEqual(env.counts(), { renders: 1, detailUpdates: 1, usualRenders: 1 },
  "鮮度が切れたら描き直しは1回だけ");

// その後の定期呼び出しでは二度と描き直ししない。
env.paintRtStatus();
assert.equal(env.counts().renders, 1, "切れたままでは描き直ししない");

// フィードが復帰して鮮度が戻ると、もう1回だけ描き直す。
realtime.feedAt = Math.floor(Date.now() / 1000);
env.paintRtStatus();
assert.deepEqual(env.counts(), { renders: 2, detailUpdates: 2, usualRenders: 2 },
  "鮮度が戻ったら描き直しは1回だけ");

// 裏画面では鮮度が切れても描き直さない（電池対策で paintRtStatus の
// 冒頭に document.hidden のガードを入れた）。鮮度フラグも進まない
// ため、表に戻った最初の呼び出しで切り替わりを拾って描き直す。
realtime.feedAt = nowSec - 181 - 60;
doc.hidden = true;
env.paintRtStatus();
assert.deepEqual(env.counts(), { renders: 2, detailUpdates: 2, usualRenders: 2 },
  "裏画面では描き直さない");
doc.hidden = false;
env.paintRtStatus();
assert.deepEqual(env.counts(), { renders: 3, detailUpdates: 3, usualRenders: 3 },
  "表に戻ったら切り替わりを拾って1回だけ描き直す");

console.log("test-rtpaint: ok");
