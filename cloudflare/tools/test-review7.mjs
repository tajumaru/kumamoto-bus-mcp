// 監査ラウンド7の回帰テスト（A2 音声セッション／A9 配線ガード）。
// A3 の世代管理は test-voiceroute、A1 は test-sw が守る。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const routeJs = await readFile(new URL("../public/js/route.js", import.meta.url), "utf8");
const simpleJs = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

// --- A2：音声認識の所有権（3入口で共有） ---
{
  const factory = new Function(
    "let voiceSessionOwner = null;\n" +
    sliceFunction("claimVoiceSession") +
    sliceFunction("releaseVoiceSession") +
    sliceFunction("stopVoiceSession") +
    "\nreturn { claimVoiceSession, releaseVoiceSession, stopVoiceSession };",
  );
  const { claimVoiceSession, releaseVoiceSession, stopVoiceSession } = factory();
  let stoppedA = 0, stoppedB = 0;
  const ownerA = claimVoiceSession(() => { stoppedA++; });
  const ownerB = claimVoiceSession(() => { stoppedB++; });
  assert.equal(stoppedA, 1, "新しい入口が始めたら前の認識を止める");
  assert.equal(stoppedB, 0, "新しい側は止めない");
  releaseVoiceSession(ownerA);
  stopVoiceSession();
  assert.equal(stoppedB, 1, "古い所有者の解放で新しい所有権は消えず、停止で止まる");
  stopVoiceSession();
  assert.equal(stoppedB, 1, "所有者がいなければ何もしない");
}
// 各入口のイベントは自分のセッションだけに作用し、所有権を主張する。
for (const [current, endName] of [
  ["voiceRecognition", "endVoice"],
  ["placeVoiceRecognition", "endPlaceVoice"],
  ["routeVoiceRecognition", "endRouteVoice"],
]) {
  assert.ok(html.includes(`if (${current} !== recognition) return;`),
    `${current} のイベントにセッション確認がない`);
  assert.ok(html.includes(`claimVoiceSession(() => {`), "入口が所有権を主張していない");
  assert.ok(html.includes(`const ${endName} = recognition => {`), `${endName} が無い`);
}
// かんたんモードへの切替でも聞き取りを止める。
assert.ok(simpleJs.includes("stopVoiceSession();"), "モード切替で音声認識を止めていない");

// --- A9：古い画面との混在でも中核の配線が止まらない ---
assert.ok(routeJs.includes('$("route-reset")?.addEventListener("click", resetRouteSearch)'),
  "route-reset の配線に存在確認がない");
assert.ok(routeJs.includes('$("place-query")?.addEventListener("input", updateRouteResetVisibility)'),
  "place-query の配線に存在確認がない");
assert.ok(routeJs.includes("if (!resetButton) return;"),
  "updateRouteResetVisibility に route-reset の存在確認がない");
assert.ok(routeJs.includes('if ($("places")) routeResetObserver.observe'),
  "監視対象に存在確認がない");
// 中核の地名検索（フォーム送信）の配線自体は無条件に残っている。
assert.ok(routeJs.includes('$("place-form").addEventListener("submit"'),
  "地名検索のフォーム配線が無い");

console.log("test-review7: OK（A2 所有権・セッション確認／A9 配線ガード）");
