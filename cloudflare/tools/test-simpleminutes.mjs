// かんたんモード詳細の大きな現在位置文（simpleNowText）のテスト。
// 残りは停留所の数（「あと○停留所」）ではなく、乗るバス停に着くまでの
// 予測分で言い、乗るバス停の名前も出すこと。停留所を数える言い方は
// 認知症の人には伝わりにくい、という本人の指摘（2026-12-06）を受けた
// 言い換えを固定する。位置が分からない時は、位置を言わず時刻表の
// 予定だけを正直に出す。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = name => readFile(new URL(`../public/js/${name}`, import.meta.url), "utf8");
const simple = await read("simple.js");
const home = await read("home.js");

function sliceFunction(source, name) {
  const start = source.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}

// 停車順：甲（0）→乙（1）→丙（2）。乗るバス停は丙（position 2）。
const factory = new Function(
  "const data = { trips: { 0: [[10, 0], [11, 0], [12, 0]] }, stops: { 10: { name: '甲' }, 11: { name: '乙' }, 12: { name: '丙' } } };\n" +
  "let est = { predicted: 0, scheduled: 0 };\n" +
  "const estimate = () => est;\n" +
  "const timeText = seconds => { const d = new Date(seconds * 1000); return `${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };\n" +
  `${sliceFunction(home, "countdownText")}\n` +
  `${sliceFunction(simple, "simpleNowText")}\n` +
  "return { setEstimate: value => { est = value; }, simpleNowText };",
);
const env = factory();
const bus = { index: 0, position: 2 };
const now = Math.floor(Date.now() / 1000);

const assertNoStopCount = text => {
  assert.ok(!text.includes("停留所"), `停留所を数える言い方が残っている: ${text}`);
  assert.ok(!/NaN|undefined|null/.test(text), `壊れた文字列が混ざっている: ${text}`);
};

// 来る前：今いるバス停名＋乗るバス停名＋あと○分
{
  env.setEstimate({ predicted: now + 9 * 60 + 30, scheduled: now + 9 * 60 });
  const text = env.simpleNowText(bus, {}, 0, now);
  assert.equal(text, "バスは今「甲」におるよ。乗るバス停「丙」にはあと10分で来るよ");
  assertNoStopCount(text);
}

// まもなく（予測時刻を過ぎた直後）：分数でなく「もうすぐ」
{
  env.setEstimate({ predicted: now - 10, scheduled: now - 10 });
  const text = env.simpleNowText(bus, {}, 1, now);
  assert.equal(text, "バスは今「乙」におるよ。乗るバス停「丙」にもうすぐ来るよ");
  assertNoStopCount(text);
}

// 乗るバス停にいる：名前つきで「おるよ」
{
  const text = env.simpleNowText(bus, {}, 2, now);
  assert.equal(text, "バスは今、乗るバス停「丙」におるよ");
  assertNoStopCount(text);
}

// 通り過ぎた：名前つき
{
  const text = env.simpleNowText(bus, {}, 3, now);
  assert.equal(text, "バスは乗るバス停「丙」を通り過ぎたよ");
  assertNoStopCount(text);
}

// 位置が分からない：位置を言わず、時刻表の予定時刻だけを正直に出す
{
  const scheduled = Date.UTC(2026, 0, 1, 7, 30) / 1000;
  env.setEstimate({ predicted: scheduled, scheduled });
  const text = env.simpleNowText(bus, {}, -1, now);
  assert.equal(text, "バスが今どこにおるかは分からんよ。乗るバス停「丙」には、時刻表で7:30ごろ来る予定だよ");
  assertNoStopCount(text);
}

console.log("test-simpleminutes: ok");
