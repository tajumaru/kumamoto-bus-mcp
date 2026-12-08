// リアルタイム取得の周期切替テスト（電池対策）。
// バス詳細（通常・かんたん両方）を開いている間は30秒、それ以外は
// 60秒。syncRtPolling は望ましい周期と現在のタイマーが違う時だけ
// 張り替える（毎秒呼ばれるため、張り替えが繰り返されないことが肝）。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 検査対象は index.html と、<script src> の読み込み順に連結した JS 全文。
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

// 配線の確認: 起動処理が固定の30秒タイマーではなく周期管理を呼ぶ。
assert.ok(!html.includes("setInterval(refreshRealtime, 30000)"),
  "固定の30秒タイマーが残っている");
assert.ok(html.includes("syncRtPolling();"), "起動処理が syncRtPolling を呼んでいない");

const factory = new Function(
  "$",
  "setInterval",
  "clearInterval",
  "let activeBus = null;\n" +
  "let simpleMode = false;\n" +
  "let simpleView = \"home\";\n" +
  "function refreshRealtime() {}\n" +
  // 終バス後の取得停止（rtQuietHours 本体）は test-rtquiet が守る。
  // ここでは停止の有無を切り替えるスタブにし、タイマーの張り替え
  // （取得→再描画→取得）だけを見る。再描画タイマーの実体も持つ。
  "let rtQuiet = false;\n" +
  "function rtQuietHours() { return rtQuiet; }\n" +
  "let rtRenderTimer = null;\n" +
  "function rtLocalTick() {}\n" +
  `${sliceLine("const RT_POLL_DETAIL_MS")}` +
  `${sliceLine("const RT_POLL_IDLE_MS")}` +
  `${sliceLine("let rtPollTimer")}` +
  `${sliceLine("let rtPollMs")}` +
  `${sliceFunction("rtDetailOpen")}\n` +
  `${sliceFunction("desiredRtPollMs")}\n` +
  `${sliceFunction("syncRtPolling")}\n` +
  "return { syncRtPolling, desiredRtPollMs, pollMs: () => rtPollMs,\n" +
  "  renderTimer: () => rtRenderTimer,\n" +
  "  setQuiet: value => { rtQuiet = value; },\n" +
  "  setActiveBus: value => { activeBus = value; },\n" +
  "  setSimple: (mode, view) => { simpleMode = mode; simpleView = view; } };",
);

// 詳細セクションの要素スタブ。表示中かどうかだけを切り替える。
const detailsEl = { hidden: true };
const $ = id => (id === "details" ? detailsEl : null);

// タイマーの登録・解除を記録するスタブ。
const intervals = [];
const clears = [];
let nextTimerId = 1;
const setIntervalStub = (fn, ms) => {
  const id = nextTimerId++;
  intervals.push({ id, ms });
  return id;
};
const clearIntervalStub = id => { clears.push(id); };

const env = factory($, setIntervalStub, clearIntervalStub);

// 詳細を開いていない初期状態: 60秒で登録される。
assert.equal(env.desiredRtPollMs(), 60000, "詳細なしは60秒");
env.syncRtPolling();
assert.equal(intervals.length, 1, "タイマーが1つ登録される");
assert.equal(intervals[0].ms, 60000, "初回は60秒で登録される");
assert.equal(env.pollMs(), 60000);

// 望ましい周期が同じ間は、毎秒呼ばれても張り替えない。
env.syncRtPolling();
env.syncRtPolling();
assert.equal(intervals.length, 1, "周期が同じなら張り替えない");
assert.equal(clears.length, 0, "周期が同じなら解除しない");

// 通常モードで詳細を開く（activeBus があり詳細セクションが表示中）:
// 30秒へ張り替える。
env.setActiveBus({ index: 0 });
detailsEl.hidden = false;
assert.equal(env.desiredRtPollMs(), 30000, "詳細を開いている間は30秒");
env.syncRtPolling();
assert.equal(clears.length, 1, "張り替えで旧タイマーを解除する");
assert.equal(intervals.length, 2, "張り替えで新タイマーを登録する");
assert.equal(intervals[1].ms, 30000, "詳細中は30秒で登録される");
assert.equal(env.pollMs(), 30000);

// 詳細を閉じると60秒へ戻る。
detailsEl.hidden = true;
env.syncRtPolling();
assert.equal(intervals.length, 3, "閉じたら張り替える");
assert.equal(intervals[2].ms, 60000, "閉じたら60秒へ戻る");

// activeBus が残っていても、詳細セクションが隠れていれば詳細扱いしない。
assert.equal(env.desiredRtPollMs(), 60000, "詳細が隠れていれば60秒");

// かんたんモードの簡易詳細も30秒、ホームでは60秒。
env.setActiveBus(null);
env.setSimple(true, "details");
assert.equal(env.desiredRtPollMs(), 30000, "かんたんモードの詳細は30秒");
env.syncRtPolling();
assert.equal(intervals.at(-1).ms, 30000, "かんたん詳細で30秒に張り替える");
env.setSimple(true, "home");
env.syncRtPolling();
assert.equal(intervals.at(-1).ms, 60000, "かんたんホームでは60秒へ戻る");

// 終バス後: 望ましい周期は 0（取得停止）。取得タイマーは解除され、
// 代わりにローカル再描画タイマー（60秒）が登録される。
env.setSimple(false, "home");
env.setQuiet(true);
assert.equal(env.desiredRtPollMs(), 0, "終バス後は取得周期0");
{
  const intervalsBefore = intervals.length;
  const clearsBefore = clears.length;
  env.syncRtPolling();
  assert.equal(env.pollMs(), 0, "取得周期は0に倒れる");
  assert.equal(clears.length, clearsBefore + 1, "取得タイマーを解除する");
  assert.equal(intervals.length, intervalsBefore + 1, "再描画タイマーを登録する");
  assert.equal(intervals.at(-1).ms, 60000, "再描画は60秒周期");
  assert.notEqual(env.renderTimer(), null, "再描画タイマーが生きている");
  // 停止中は毎秒呼ばれても張り替えない。
  env.syncRtPolling();
  env.syncRtPolling();
  assert.equal(intervals.length, intervalsBefore + 1, "停止中は張り替えない");
  assert.equal(clears.length, clearsBefore + 1, "停止中は解除しない");
}

// 始発30分前（取得再開）: 再描画タイマーが解除され、取得タイマーが
// 60秒で戻る。
env.setQuiet(false);
{
  const intervalsBefore = intervals.length;
  const clearsBefore = clears.length;
  env.syncRtPolling();
  assert.equal(env.pollMs(), 60000, "再開後は60秒周期に戻る");
  assert.equal(env.renderTimer(), null, "再描画タイマーは解除される");
  assert.equal(clears.length, clearsBefore + 1, "再描画タイマーを解除する");
  assert.equal(intervals.length, intervalsBefore + 1, "取得タイマーを登録し直す");
  assert.equal(intervals.at(-1).ms, 60000, "再開後の取得は60秒周期");
}

console.log("test-poll: ok");
