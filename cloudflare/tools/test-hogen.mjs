// 熊本弁の文言のテスト。対象は public/js/departures.js の読み上げと
// public/js/simple.js のかんたんモード案内文。
// 通常モードの画面表示（countdownText / delayText、詳細画面の文）は
// 標準語のままであること、数字・バス停名・行き先が欠けたり壊れた
// 文字列（NaN / undefined）が混ざったりしないことを確認する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = name => readFile(new URL(`../public/js/${name}`, import.meta.url), "utf8");
const departures = await read("departures.js");
const simple = await read("simple.js");
const home = await read("home.js");
const detail = await read("detail.js");

function sliceFunction(source, name) {
  const start = source.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}

const assertClean = text => {
  assert.ok(!/NaN|undefined|null/.test(text), `壊れた文字列が混ざっている: ${text}`);
};

// --- 読み上げ（buildSpeechText と専用ヘルパー） ---
const speechFactory = new Function(
  "timeText",
  "let speechBuses = [];\n" +
  `${sliceFunction(departures, "speechTimeText")}\n` +
  `${sliceFunction(departures, "speechCountdownText")}\n` +
  `${sliceFunction(departures, "speechDelayText")}\n` +
  `${sliceFunction(departures, "buildSpeechText")}\n` +
  "return { set: buses => { speechBuses = buses; }, buildSpeechText, speechCountdownText, speechDelayText };",
);

const nowSec = () => Math.floor(Date.now() / 1000);
const env = speechFactory(() => "7:30");

// バスが無い時：熊本弁で「なか」
{
  env.set([]);
  assert.equal(env.buildSpeechText(), "この先のバスはなかよ。");
}

// 1本・遅れなし：行き先と発車時刻はそのまま、「あと○分ばい」
{
  env.set([{ head: "桜町バスターミナル", predicted: nowSec() + 27 * 60 + 30, delay: 0, nextDay: false }]);
  const text = env.buildSpeechText();
  assert.equal(text, "次のバスは、桜町バスターミナル行き、7時30分発、あと28分ばい。");
  assertClean(text);
}

// 遅れあり：遅れは別の文で「遅れとるよ」
{
  env.set([{ head: "桜町バスターミナル", predicted: nowSec() + 27 * 60 + 30, delay: 300, nextDay: false }]);
  const text = env.buildSpeechText();
  assert.equal(text, "次のバスは、桜町バスターミナル行き、7時30分発、あと28分ばい。5分遅れとるよ。");
  assertClean(text);
}

// 1分未満の遅れ：誤差の範囲として「定刻通りだよ」
{
  env.set([{ head: "桜町バスターミナル", predicted: nowSec() + 27 * 60 + 30, delay: 27, nextDay: false }]);
  const text = env.buildSpeechText();
  assert.ok(text.endsWith("定刻通りだよ。"), text);
  assertClean(text);
}

// 早着： 「早かよ」
{
  env.set([{ head: "桜町バスターミナル", predicted: nowSec() + 27 * 60 + 30, delay: -120, nextDay: false }]);
  const text = env.buildSpeechText();
  assert.ok(text.endsWith("2分早かよ。"), text);
  assertClean(text);
}

// まもなく（発車時刻を過ぎた直後）：「まもなく来よるよ」
{
  env.set([{ head: "桜町バスターミナル", predicted: nowSec() - 10, delay: 0, nextDay: false }]);
  const text = env.buildSpeechText();
  assert.equal(text, "次のバスは、桜町バスターミナル行き、7時30分発、まもなく来よるよ。");
  assertClean(text);
}

// 1時間超： 「あと1時間5分ばい」
{
  env.set([{ head: "桜町バスターミナル", predicted: nowSec() + 64 * 60 + 30, delay: 0, nextDay: false }]);
  const text = env.buildSpeechText();
  assert.equal(text, "次のバスは、桜町バスターミナル行き、7時30分発、あと1時間5分ばい。");
  assertClean(text);
}

// 2本目＋翌日： 「2本目は」「翌日の」が付く
{
  env.set([
    { head: "桜町バスターミナル", predicted: nowSec() + 27 * 60 + 30, delay: 0, nextDay: false },
    { head: "小峯営業所", predicted: nowSec() + 57 * 60 + 30, delay: 0, nextDay: true },
  ]);
  const text = env.buildSpeechText();
  assert.ok(text.includes("2本目は、小峯営業所行き、翌日の7時30分発、あと58分ばい。"), text);
  assertClean(text);
}

// ヘルパー単体：1分未満は誤差として「定刻通り」、分の丸め
assert.equal(env.speechDelayText(30), "定刻通りだよ。");
assert.equal(env.speechDelayText(90), "2分遅れとるよ。");
assert.equal(env.speechDelayText(-30), "定刻通りだよ。");

// --- かんたんモードの現在位置行（simplePositionText） ---
// 残りは停留所の数ではなく、乗るバス停に着くまでの予測分で言う。
const simpleFactory = new Function(
  "const data = { trips: { 0: [[10, 0], [11, 0], [12, 0]] }, stops: { 10: { name: '甲' }, 11: { name: '乙' }, 12: { name: '丙' } } };\n" +
  "const currentTrip = bus => bus.trip;\n" +
  "const eventPosition = (bus, trip) => trip;\n" +
  `${sliceFunction(departures, "delayText")}\n` +
  `${sliceFunction(home, "countdownText")}\n` +
  `${sliceFunction(simple, "simplePositionText")}\n` +
  "return { simplePositionText };",
);
const simpleEnv = simpleFactory();
const mkBus = (trip, delay = null) => ({ live: true, index: 0, position: 2, trip, delay, predicted: nowSec() + 9 * 60 + 30 });
assert.equal(simpleEnv.simplePositionText(mkBus(2, 45)), "今、乗るバス停におるよ");
assert.equal(simpleEnv.simplePositionText({ ...mkBus(0), live: false }), "今 甲におるよ");

{
  const text = simpleEnv.simplePositionText(mkBus(2));
  assert.equal(text, "今、乗るバス停におるよ");
  assertClean(text);
}
{
  const text = simpleEnv.simplePositionText(mkBus(0));
  assert.equal(text, "今 甲におるよ（あと10分）");
  assertClean(text);
}
{
  // 遅れはカウントダウン欄にだけ出す
  const text = simpleEnv.simplePositionText(mkBus(0, 300));
  assert.equal(text, "今 甲におるよ（あと10分）");
  assertClean(text);
}

// --- かんたんモードの案内文が熊本弁になっていること（文字列の存在確認） ---
for (const phrase of [
  "今日の残りのバスはなかよ。",
  "乗るバス停「${boardName}」におるよ",
  "乗るバス停「${boardName}」を通り過ぎたよ",
  "まもなく降りるバス停ばい",
  "に着くよ（あと",
  "で降りるようになっとるよ",
]) {
  assert.ok(simple.includes(phrase), `かんたんモードの案内文に「${phrase}」が無い`);
}

// --- 通常モード側は標準語のまま（詳細画面の同種の文） ---
for (const phrase of [
  "バスは今、乗るバス停にいます",
  "バスは乗るバス停を通り過ぎました",
  "「${targetName}」で降りる設定中です。バスの位置が分かり次第、2つ手前で知らせます。",
]) {
  assert.ok(detail.includes(phrase), `通常モードの文「${phrase}」が変わってしまっている`);
}
// 画面表示用の countdownText / delayText は標準語のまま
assert.ok(sliceFunction(home, "countdownText").includes('"まもなく"'), "countdownText は標準語のまま");
assert.ok(!sliceFunction(home, "countdownText").includes("ばい"), "countdownText に方言が混ざっている");
assert.ok(!sliceFunction(departures, "delayText").includes("とるよ"), "delayText に方言が混ざっている");

console.log("test-hogen: ok");
