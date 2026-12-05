// かんたんモードの「バス停を探す」の声入力のテスト。音声認識その
// ものは自動テストできないため、認識後の解決を検証する：声で聞いた
// 語から開くバス停が定まるか（定まらなければ大きな候補ボタンへ）、
// 候補の絞り方、そして画面と配線の存在。声の入口はこのマイク1つに
// 統一され、バス停に定まらなければ行き方の流れへつながる。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 本体スクリプトは public/js/ へ分割済み。検査対象は index.html と、
// <script src> の読み込み順に連結した JS 全文とする（他のテストと同方式）。
const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const simpleJs = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");

function sliceFunction(name) {
  let start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  if (html.slice(start - 6, start) === "async ") start -= 6;
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

// 照合（simpleSearchStops）と normalize をモックし、解決関数だけを
// 切り出して評価するハーネス。normalize はテスト用の簡易版
// （前後の空白除去と小文字化のみ）で、解決の分岐が対象。
function makeHarness(overrides = {}) {
  const mocks = {
    simpleSearchStops: overrides.simpleSearchStops ?? (() => []),
    normalize: value => String(value).trim().toLowerCase(),
  };
  const factory = new Function(
    ...Object.keys(mocks),
    sliceFunction("simpleStopVoiceChoice") +
    "\nreturn { simpleStopVoiceChoice };",
  );
  return factory(...Object.values(mocks));
}

const stop = name => ({ name });

// --- 開くバス停の決め方（simpleStopVoiceChoice） ---
{
  const api = makeHarness({ simpleSearchStops: () => [stop("桜町バスターミナル")] });
  const choice = api.simpleStopVoiceChoice("桜町バスターミナル");
  assert.equal(choice.pick?.name, "桜町バスターミナル", "候補1件はそのまま開く");
  assert.deepEqual(choice.candidates, [], "定まれば候補ボタンは出さない");
}
{
  const api = makeHarness({
    simpleSearchStops: () => [stop("桜町バスターミナル"), stop("桜町"), stop("桜町北")],
  });
  const choice = api.simpleStopVoiceChoice("桜町");
  assert.equal(choice.pick?.name, "桜町", "名前が完全に一致する1件は開く");
  assert.deepEqual(choice.candidates, []);
}
{
  const api = makeHarness({
    simpleSearchStops: () => [stop("桜町バスターミナル"), stop("桜町北")],
  });
  const choice = api.simpleStopVoiceChoice("さくらまち");
  assert.equal(choice.pick, null, "あいまいな時は黙って決めない");
  assert.equal(choice.candidates.length, 2, "候補ボタンの一覧にする");
}
{
  // 同名が2件ある時は完全一致でも決めない（どちらか分からない）。
  const api = makeHarness({
    simpleSearchStops: () => [stop("本町"), stop("本町")],
  });
  const choice = api.simpleStopVoiceChoice("本町");
  assert.equal(choice.pick, null, "同名2件は完全一致でも決めない");
  assert.equal(choice.candidates.length, 2);
}
{
  const api = makeHarness({ simpleSearchStops: () => [] });
  const choice = api.simpleStopVoiceChoice("そらとぶバス");
  assert.equal(choice.pick, null);
  assert.deepEqual(choice.candidates, [], "候補が無ければ候補ボタンも無い");
}
{
  // 候補ボタンは文字検索と同じ上限（8件）に絞る。
  const many = Array.from({ length: 12 }, (_, i) => stop(`候補${i}`));
  const api = makeHarness({ simpleSearchStops: () => many });
  const choice = api.simpleStopVoiceChoice("候補");
  assert.equal(choice.pick, null);
  assert.equal(choice.candidates.length, 8, "候補ボタンは8件まで");
}

// --- 画面と配線の存在 ---
for (const id of ["simple-stop-voice-button", "simple-stop-voice-status"]) {
  assert.ok(pageHtml.includes(`id="${id}"`), `id="${id}" が index.html にない`);
}
// マイクは「バス停を探す」のフォームの中、検索ボタンの横にある。
const formAt = pageHtml.indexOf('id="simple-form"');
const searchBtnAt = pageHtml.indexOf('class="simple-search-btn"');
const micAt = pageHtml.indexOf('id="simple-stop-voice-button"');
const formEndAt = pageHtml.indexOf("</form>", formAt);
assert.ok(formAt >= 0 && searchBtnAt > formAt && micAt > searchBtnAt && micAt < formEndAt,
  "マイクが検索ボタンの横（フォーム内）にない");
// マイクはアイコンボタン（.icon-btn のバッチ）で、フォームを送信しない。
assert.ok(pageHtml.includes('type="button" id="simple-stop-voice-button" class="icon-btn"'),
  "マイクが .icon-btn のボタンになっていない");
// 大きな声ボタン（行き方）は撤去され、声の入口はこのマイク1つ。
assert.ok(!pageHtml.includes('id="simple-voice-button"'), "大きな声ボタンが残っている");
assert.ok(!html.includes("simple-voice-button"), "大きな声ボタンへの参照が残っている");
// 起動時の有効化リストにマイクが入っている。
assert.ok(html.includes('"simple-stop-voice-button", "stop-query"'),
  "起動時の有効化リストにマイクがない");
// 認識の規律は共通部品に乗り、かんたん側で独自実装しない。
assert.ok(simpleJs.includes("claimVoiceSession("), "音声セッションの所有権を使っていない");
assert.ok(simpleJs.includes("voiceStopGuard(recognition"), "10秒の見張りを使っていない");
assert.ok(simpleJs.includes("recognition.continuous = false"), "continuous が明示されていない");
// 認識結果は統合解決（バス停→場所の順）に渡る。
assert.ok(simpleJs.includes("void startSimpleVoiceUnified(text)"), "声の語が統合解決に接続していない");
assert.ok(simpleJs.includes("simpleStopVoiceChoice(text)"), "声の語がバス停の解決に接続していない");
assert.ok(simpleJs.includes("simpleOpenStop(stopChoice.pick.name)"), "定まったバス停を開いていない");
// バス停に定まらなければ、行き方の流れへつなぐ。
assert.ok(simpleJs.includes("startSimpleVoiceRoute(voicePlaceQuery(text) || text)"), "行き方の流れに接続していない");
// 候補が複数の時は通常の候補ボタン（大きなボタン）に流す。
assert.ok(simpleJs.includes("renderSimpleResults()"), "候補ボタンの表示に接続していない");
// 許可拒否の時は「聞き取れなかった」とは言わず、許可へ案内する。
assert.ok(simpleJs.includes("マイクの許可がいるよ"), "許可拒否時の案内がない");

console.log("test-simplestopvoice: OK（決め方6＋配線）");
