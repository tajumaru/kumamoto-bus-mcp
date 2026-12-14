// 家族が用意する画面：「番号で渡す」ボタンの表示制御の固定テスト
// （本人の実機指摘 2026-12-08「有効期限切れてないのに、番号押すが
// 見えるのは、、、」「サーバー負荷をかける」）。番号を発行したら、
// 有効な10分間はボタンを隠し、押すたびに新しい番号が作られて
// サーバーに無駄な預かりが増えるのを防ぐ。期限が切れたら番号の
// 表示を畳んでボタンを出し直し、新しい番号を作れるようにする。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const simpleJs = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");

function sliceFunction(name) {
  let start = simpleJs.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  if (simpleJs.slice(start - 6, start) === "async ") start -= 6;
  return simpleJs.slice(start, simpleJs.indexOf("\n}\n", start) + 3);
}
function sliceDecl(prefix) {
  const start = simpleJs.indexOf(prefix);
  assert.ok(start >= 0, `${prefix} の宣言が無い`);
  return simpleJs.slice(start, simpleJs.indexOf("\n", start) + 1);
}

// --- 配線の固定（文字列） ---
{
  const handlerStart = simpleJs.indexOf('$("family-make-code").addEventListener("click"');
  assert.ok(handlerStart >= 0, "「番号で渡す」の配線が無い");
  const handler = simpleJs.slice(handlerStart, simpleJs.indexOf("\n});", handlerStart));
  assert.ok(handler.includes("if (familyCodeExpiresAt > Date.now()) return;"),
    "有効な番号がある間は、ボタンが隠れていても作り直さない歯止めが無い");
  assert.ok(handler.includes("showFamilyCode(issued);"),
    "発行できたら番号の表示とボタンの非表示に繋がっていない");
  assert.ok(!handler.includes('$("family-code-box").hidden = false;'),
    "発行ハンドラが番号の箱を直接出している（showFamilyCode に一本化する）");
}
{
  // リンクを作り直したら、前の材料で作った番号の状態も戻す。
  const makeLinkStart = simpleJs.indexOf('$("family-prepare-handoff").addEventListener("click"');
  assert.ok(makeLinkStart >= 0, "リンク作成の配線が無い");
  const makeLink = simpleJs.slice(makeLinkStart, simpleJs.indexOf("\n});", makeLinkStart));
  assert.ok(makeLink.includes("invalidateFamilyHandoff();") && sliceFunction("invalidateFamilyHandoff").includes("resetFamilyCode();"),
    "リンク作成時に番号の状態をリセットしていない");
}

// --- 実挙動の固定（関数を切り出してスタブ DOM・疑似タイマーで回す） ---
function makeHarness() {
  const els = new Map();
  const el = () => ({ textContent: "", hidden: false, disabled: false });
  const $ = id => {
    if (!els.has(id)) els.set(id, el());
    return els.get(id);
  };
  let now = 1_700_000_000_000;
  const timers = new Map();
  let timerSeq = 0;
  const fakeSetTimeout = (fn, ms) => {
    const id = ++timerSeq;
    timers.set(id, { fn, ms });
    return id;
  };
  const fakeClearTimeout = id => { timers.delete(id); };
  const factory = new Function(
    "$", "setTimeout", "clearTimeout", "Date",
    sliceDecl("let familyCodeExpiresAt") +
    sliceDecl("let familyCodeTimer") +
    sliceFunction("resetFamilyCode") +
    sliceFunction("expireFamilyCode") +
    sliceFunction("showFamilyCode") +
    "return { showFamilyCode, resetFamilyCode, state: () => ({ familyCodeExpiresAt, familyCodeTimer }) };",
  );
  const api = factory($, fakeSetTimeout, fakeClearTimeout, { now: () => now });
  const fireTimer = () => {
    assert.equal(timers.size, 1, "期限切れタイマーが1つだけ張られていない");
    const [id, timer] = [...timers.entries()][0];
    timers.delete(id);
    timer.fn();
    return timer;
  };
  return { api, $, timers, fireTimer, now: () => now };
}

{
  // 発行 → ボタンが隠れる → 期限切れでボタンが戻る。
  const { api, $, fireTimer, now } = makeHarness();
  api.showFamilyCode({ code: "3886", expiresAt: now() + 570_000 });
  assert.equal($("family-code-text").textContent, "3886", "番号が出ていない");
  assert.equal($("family-code-box").hidden, false, "番号の箱が出ていない");
  assert.equal($("family-make-code").hidden, true, "有効な間もボタンが見えている");
  assert.equal(api.state().familyCodeExpiresAt, now() + 570_000, "Workerの期限と一致していない");

  const timer = fireTimer();
  assert.equal(timer.ms, 570_000, "通信後に残った時間でタイマーが張られていない");
  assert.equal($("family-code-box").hidden, true, "期限切れ後も番号が出たままになっている");
  assert.equal($("family-code-text").textContent, "", "期限切れ後も番号が残っている");
  assert.equal($("family-make-code").hidden, false, "期限切れ後にボタンが戻っていない");
  assert.equal(api.state().familyCodeExpiresAt, 0, "期限切れ後に期限の控えが残っている");
  assert.equal($("family-code-status").hidden, false, "期限切れの案内が出ていない");
  assert.ok($("family-code-status").textContent.includes("番号の期限が切れました"),
    "期限切れの案内文が違う");
}

{
  // 発行の途中でリセット（閉じる・開き直し・リンク作り直し）したら、
  // タイマーごと消えて、ボタンは押せる状態に戻る。
  const { api, $, timers, now } = makeHarness();
  api.showFamilyCode({ code: "3886", expiresAt: now() + 570_000 });
  assert.equal(timers.size, 1, "タイマーが張られていない");
  $("family-make-code").disabled = true; // 発行直後の状態を寄せる
  api.resetFamilyCode();
  assert.equal(timers.size, 0, "リセット後もタイマーが残っている");
  assert.equal(api.state().familyCodeExpiresAt, 0, "リセット後も期限の控えが残っている");
  assert.equal(api.state().familyCodeTimer, null, "リセット後もタイマーの控えが残っている");
  assert.equal($("family-code-box").hidden, true, "リセット後も番号の箱が出ている");
  assert.equal($("family-code-text").textContent, "", "リセット後も番号が残っている");
  assert.equal($("family-make-code").hidden, false, "リセット後にボタンが隠れたままになっている");
  assert.equal($("family-make-code").disabled, false, "リセット後にボタンが押せないままになっている");
  assert.equal($("family-code-status").hidden, true, "リセット後も状態文が出ている");
}

{
  const { api, $, timers, now } = makeHarness();
  api.showFamilyCode({ code: "3886", expiresAt: now() - 1 });
  assert.equal($("family-code-text").textContent, "", "応答時点で期限切れの番号を出さない");
  assert.equal($("family-code-box").hidden, true);
  assert.equal($("family-make-code").hidden, false);
  assert.equal(timers.size, 0);
}

console.log("test-familycode: OK（番号が有効な間はボタンを隠し、期限切れで出し直すことを確認）");
