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
  assert.equal(env.buildSpeechText(), "__SPEECH_NO_BUSES__");
}

// 1本・遅れなし：行き先と発車時刻はそのまま、「あと○分__SPEECH_COUNTDOWN_SUFFIX__」
{
  env.set([{ head: "桜町バスターミナル", predicted: nowSec() + 27 * 60 + 30, delay: 0, nextDay: false }]);
  const text = env.buildSpeechText();
  assert.equal(text, "次のバスは、桜町バスターミナル行き、7時30分発、あと28分__SPEECH_COUNTDOWN_SUFFIX__。");
  assertClean(text);
}

// 遅れあり：遅れは別の文で「__SPEECH_DELAY_SUFFIX__」
{
  env.set([{ head: "桜町バスターミナル", predicted: nowSec() + 27 * 60 + 30, delay: 300, nextDay: false }]);
  const text = env.buildSpeechText();
  assert.equal(text, "次のバスは、桜町バスターミナル行き、7時30分発、あと28分__SPEECH_COUNTDOWN_SUFFIX__。5分__SPEECH_DELAY_SUFFIX__。");
  assertClean(text);
}

// 早着： 「__SPEECH_EARLY_SUFFIX__」
{
  env.set([{ head: "桜町バスターミナル", predicted: nowSec() + 27 * 60 + 30, delay: -120, nextDay: false }]);
  const text = env.buildSpeechText();
  assert.ok(text.endsWith("2分__SPEECH_EARLY_SUFFIX__。"), text);
  assertClean(text);
}

// まもなく（発車時刻を過ぎた直後）：「__SPEECH_SOON__」
{
  env.set([{ head: "桜町バスターミナル", predicted: nowSec() - 10, delay: 0, nextDay: false }]);
  const text = env.buildSpeechText();
  assert.equal(text, "次のバスは、桜町バスターミナル行き、7時30分発、__SPEECH_SOON__。");
  assertClean(text);
}

// 1時間超： 「あと1時間5分__SPEECH_COUNTDOWN_SUFFIX__」
{
  env.set([{ head: "桜町バスターミナル", predicted: nowSec() + 64 * 60 + 30, delay: 0, nextDay: false }]);
  const text = env.buildSpeechText();
  assert.equal(text, "次のバスは、桜町バスターミナル行き、7時30分発、あと1時間5分__SPEECH_COUNTDOWN_SUFFIX__。");
  assertClean(text);
}

// 2本目＋翌日： 「2本目は」「翌日の」が付く
{
  env.set([
    { head: "桜町バスターミナル", predicted: nowSec() + 27 * 60 + 30, delay: 0, nextDay: false },
    { head: "小峯営業所", predicted: nowSec() + 57 * 60 + 30, delay: 0, nextDay: true },
  ]);
  const text = env.buildSpeechText();
  assert.ok(text.includes("2本目は、小峯営業所行き、翌日の7時30分発、あと58分__SPEECH_COUNTDOWN_SUFFIX__。"), text);
  assertClean(text);
}

// ヘルパー単体：秒単位の遅れ、分の丸め
assert.equal(env.speechDelayText(30), "30秒__SPEECH_DELAY_SUFFIX__。");
assert.equal(env.speechDelayText(90), "2分__SPEECH_DELAY_SUFFIX__。");
assert.equal(env.speechDelayText(-30), "30秒__SPEECH_EARLY_SUFFIX__。");

// --- かんたんモードの現在位置行（simplePositionText） ---
const simpleFactory = new Function(
  "const data = { trips: { 0: [[10, 0], [11, 0], [12, 0]] }, stops: { 10: { name: '甲' }, 11: { name: '乙' }, 12: { name: '丙' } } };\n" +
  "const currentTrip = bus => bus.trip;\n" +
  "const eventPosition = (bus, trip) => trip;\n" +
  `${sliceFunction(departures, "delayText")}\n` +
  `${sliceFunction(simple, "simplePositionText")}\n` +
  "return { simplePositionText };",
);
const simpleEnv = simpleFactory();
const mkBus = (trip, delay = null) => ({ index: 0, position: 2, trip, delay });

{
  const text = simpleEnv.simplePositionText(mkBus(2));
  assert.equal(text, "今、__SIMPLE_AT_STOP__");
  assertClean(text);
}
{
  const text = simpleEnv.simplePositionText(mkBus(0));
  assert.equal(text, "今 甲__SIMPLE_POSITION_SUFFIX__2停留所）");
  assertClean(text);
}
{
  // 遅れの付け足し（標準語の delayText）はそのまま残る
  const text = simpleEnv.simplePositionText(mkBus(0, 300));
  assert.equal(text, "今 甲__SIMPLE_POSITION_SUFFIX__2停留所）・5分遅れ");
  assertClean(text);
}

// --- かんたんモードの案内文が熊本弁になっていること（文字列の存在確認） ---
for (const phrase of [
  "__SIMPLE_NO_BUSES__",
  "バスは今、__SIMPLE_AT_STOP__",
  "バスは乗るバス停を通り過ぎたよ",
  "__SIMPLE_ALIGHT_SOON__",
  "に着くよ（あと",
  "__SIMPLE_ALIGHT_ARMED_SUFFIX__",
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
assert.ok(!sliceFunction(home, "countdownText").includes("__SPEECH_COUNTDOWN_SUFFIX__"), "countdownText に方言が混ざっている");
assert.ok(!sliceFunction(departures, "delayText").includes("とるよ"), "delayText に方言が混ざっている");

console.log("test-hogen: ok");
