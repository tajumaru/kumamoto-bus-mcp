import assert from "node:assert/strict";
import { place, makeHarness } from "./voiceroute-helpers.mjs";

// --- 世代管理（監査ラウンド7・A3）：古い声の結果が後から選ばれない ---
// 続けて2回声で検索し、2回目を先に解決すると、1回目の結果は
// 遅れて届いても行き方にも候補表示にも出ない。
{
  const deferred = {};
  const { calls, run } = makeHarness(query => new Promise(resolve => { deferred[query] = resolve; }));
  const targetA = place("熊本城", 0);
  const targetB = place("桜町", 0);
  const runA = run("熊本城");
  const runB = run("桜町");
  deferred["桜町"]([targetB]);
  await runB;
  assert.deepEqual(calls.shown, [targetB], "新しい声の結果が選ばれる");
  deferred["熊本城"]([targetA]);
  await runA;
  assert.deepEqual(calls.shown, [targetB], "古い声の結果が後から選ばれない");
  assert.equal(calls.submitted, 0, "古い声の結果が候補表示も発火させない");
}
// 待機中にリセットや手入力の検索（＝新しい世代の開始）が割り込むと、
// 声の結果は行き方にも候補表示にも出ない。
{
  const deferred = {};
  const { calls, run, beginPlaceSearch } = makeHarness(query => new Promise(resolve => { deferred[query] = resolve; }));
  const pending = run("熊本城");
  beginPlaceSearch();
  deferred["熊本城"]([place("熊本城", 0)]);
  await pending;
  assert.equal(calls.shown.length, 0, "割り込まれた声の結果は行き方に出ない");
  assert.equal(calls.submitted, 0, "割り込まれた声の結果は候補表示も発火させない");
}

console.log("test-voiceroute-b: OK（世代管理2パターン）");
