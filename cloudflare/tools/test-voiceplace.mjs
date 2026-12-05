// 声で行き先検索のテスト。音声認識そのものは自動テストできないため、
// 認識結果の整形（voicePlaceQuery: 言い回しを落として地名・施設名だけを
// 残す）と、画面・配線の存在を検証する。認識結果は整形して検索欄に入り、
// 通常の検索（フォーム送信）にそのまま流れる設計。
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

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

const factory = new Function(sliceFunction("voicePlaceQuery") + "\nreturn { voicePlaceQuery };");
const { voicePlaceQuery } = factory();

// --- 言い回しの除去 ---
const cases = [
  ["桜町に行きたい", "桜町"],
  ["桜町バスターミナルに行きたいです", "桜町バスターミナル"],
  ["熊本城まで行きたい", "熊本城"],
  ["熊本城まで行きたいです", "熊本城"],
  // 「行きたい」の後ろの言い回しは、丁寧な複合形まで落とす。実機で
  // 「博多駅まで行きたいんですけど」が落とせず、文がそのまま検索に
  // 流れて止まった（2026-12-05 実機報告）。
  ["博多駅まで行きたいんですけど", "博多駅"],
  ["博多駅まで行きたい", "博多駅"],
  ["博多まで行きたいのですが", "博多"],
  ["桜町まで行きたいんです", "桜町"],
  ["熊本城へ行きたいんですけど", "熊本城"],
  ["動物園に行きたいな", "動物園"],
  ["行きたいんですけど", ""],
  // 言い回しが無い入力でも、末尾の「まで」は行き先の助詞として落とす
  // （「桜町まで」→「桜町」。実データに「まで」で終わる名前は無い）。
  ["桜町まで", "桜町"],
  ["熊本駅まで", "熊本駅"],
  // 「に」「へ」は名前の末尾と紛らわしいので落とさない
  // （施設名自体の末尾まで削らない。監査第6弾・A9）。
  ["しんまちに", "しんまちに"],
  ["水道町へ行きたい", "水道町"],
  ["イオン熊本にいきたい", "イオン熊本"],
  ["桜町に行きたい。", "桜町"],
  ["熊本城に行きたいな", "熊本城"],
  ["熊本城", "熊本城"],
  ["桜町バスターミナル", "桜町バスターミナル"],
  ["行きたい", ""],
  ["", ""],
];
for (const [input, expected] of cases) {
  assert.equal(voicePlaceQuery(input), expected, `voicePlaceQuery(${JSON.stringify(input)})`);
}

// --- 画面と配線の存在 ---
assert.ok(pageHtml.includes('id="place-voice-button"'), "行き先検索のマイクボタンが index.html にない");
assert.ok(pageHtml.includes('id="place-voice-status"'), "行き先検索の音声状態表示が index.html にない");
// マイクボタンは行き先フォーム（place-form）の中にあること。
const formStart = pageHtml.indexOf('id="place-form"');
const formEnd = pageHtml.indexOf("</form>", formStart);
const buttonAt = pageHtml.indexOf('id="place-voice-button"');
assert.ok(formStart >= 0 && buttonAt > formStart && buttonAt < formEnd,
  "マイクボタンが行き先フォームの外にある");
// 認識結果は整形して検索欄に入れ、通常の検索（フォーム送信）を発火させる。
assert.ok(html.includes('input.value = query;'), "認識結果を検索欄に入れていない");
assert.ok(html.includes('$("place-form").dispatchEvent(new Event("submit"'),
  "通常の検索（フォーム送信）に接続していない");
// 対応環境でのみボタンを出す（バス停検索の音声と同じ判定）。
assert.ok(html.includes("window.SpeechRecognition || window.webkitSpeechRecognition"),
  "音声認識の対応判定がない");
// 許可拒否の時は「聞き取れませんでした」ではなく許可の案内にする
// （行き先・バス停の両方の音声入力。監査第6弾・B2）。
assert.ok(html.includes("音声入力の許可が必要です"), "許可拒否時の案内文がない");
assert.ok(html.includes('event.error === "not-allowed"'), "許可拒否（not-allowed）の分岐がない");

// --- マイクが止まらない不具合の対策（実機報告） ---
// 原因：結果が確定しても認識を止めておらず、表示のリセットを end
// イベントだけに頼っていた。iOS Safari では結果の後も聞き取りが
// 続き、end も返らないことがあるため、聞き取り状態が続いた。
// 対策は3点：①結果が確定したらその場で stop＋リセット、②録音中の
// 再タップで stop＋リセット、③voiceStopGuard の見張りで10秒以内に
// 必ず stop＋リセット。
const guardFactory = new Function(sliceFunction("voiceStopGuard") + "\nreturn { voiceStopGuard };");
const { voiceStopGuard } = guardFactory();
assert.ok(sliceFunction("voiceStopGuard").includes("limitMs = 10000"),
  "見張りの制限時間が10秒でない");
// 時間切れで必ず止まり、表示も戻る。
{
  let stopped = 0, resets = 0;
  voiceStopGuard({ stop() { stopped++; } }, () => { resets++; }, 20);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(stopped, 1, "見張りが時間切れで認識を止めない");
  assert.equal(resets, 1, "見張りが時間切れで表示を戻さない");
}
// 通常終了で解除したら、その後は止めに来ない。
{
  let stopped = 0, resets = 0;
  const cancel = voiceStopGuard({ stop() { stopped++; } }, () => { resets++; }, 20);
  cancel();
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(stopped, 0, "解除した見張りが後から止めている");
  assert.equal(resets, 0, "解除した見張りが後から表示を戻している");
}
// stop 自体が例外でも、表示のリセットは必ず呼ばれる。
{
  let resets = 0;
  voiceStopGuard({ stop() { throw new Error("already stopped"); } }, () => { resets++; }, 20);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(resets, 1, "stop の例外で表示が戻らない");
}
// 3つの音声ブロック（バス停・行き先・声で行き方）すべてに、見張りの
// セット／continuous の明示／結果確定時の stop が入っていること。
// 見張りと end の終了処理は、そのセッション専用の end○○ 経由にする
// （監査ラウンド7・A2。共通のリセットを直接渡すと、古いセッションの
// 遅延イベントが新しい聞き取りの見張りまで消してしまう）。
for (const endName of ["endVoice", "endPlaceVoice", "endRouteVoice"]) {
  assert.ok(html.includes(`voiceStopGuard(recognition, () => ${endName}(recognition))`),
    `${endName} に見張りがセットされていない`);
  assert.ok(html.includes(`addEventListener("end", () => ${endName}(recognition))`),
    `${endName} に end の配線がない`);
}
assert.ok((html.match(/recognition\.continuous = false;/g) ?? []).length >= 3,
  "continuous = false の明示が3ブロック分ない");
function resultSegment(marker) {
  const at = html.indexOf(marker);
  assert.ok(at >= 0, `${marker} が無い`);
  const resultAt = html.indexOf('addEventListener("result"', at);
  const errorAt = html.indexOf('addEventListener("error"', resultAt);
  assert.ok(resultAt >= 0 && errorAt > resultAt, `${marker} の result ハンドラが無い`);
  return html.slice(resultAt, errorAt);
}
for (const marker of ['const voiceButton = $("voice-button")', '$("place-voice-button")', '$("route-voice-button")']) {
  assert.ok(resultSegment(marker).includes("recognition.stop();"),
    `${marker} の結果確定時に認識を止めていない`);
}
// 録音中の再タップは stop だけでなく表示のリセットまで行うこと。
assert.match(html, /voiceRecognition\.stop\(\);\s*voiceReset\(\);/, "バス停検索の再タップで表示が戻らない");
assert.match(html, /placeVoiceRecognition\.stop\(\);\s*placeVoiceReset\(\);/, "行き先検索の再タップで表示が戻らない");
assert.match(html, /routeVoiceRecognition\.stop\(\);\s*routeVoiceReset\(\);/, "声で行き方の再タップで表示が戻らない");

console.log(`test-voiceplace: OK（言い回し除去 ${cases.length} パターン＋配線＋止める対策）`);
