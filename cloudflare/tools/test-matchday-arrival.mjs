// 試合カードのタップで「着きたい時間」をキックオフ1時間前に既定する
// 仕組み（2026-12-12 本人の希望）の単体テスト。実物の関数を切り出し、
// 純粋な計算と openEventDirections の配線を偽の部品で検証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const homeSource = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
const coreSource = await readFile(new URL("../public/js/core.js", import.meta.url), "utf8");

function sliceBetween(source, startMark, endMark) {
  const start = source.indexOf(startMark);
  assert.ok(start >= 0, `${startMark} が無い`);
  const end = source.indexOf(endMark, start);
  assert.ok(end >= 0, `${startMark} の終わりが無い`);
  return source.slice(start, end + endMark.length);
}
const FEND = "\n}\n";
const consts = [
  sliceBetween(coreSource, "const jst", ";"),
  sliceBetween(coreSource, "const daySeconds", ";"),
  sliceBetween(coreSource, "const clock", ";"),
  sliceBetween(coreSource, "const timeText", ";"),
].join("\n");
const presetSource = ["function matchdayKickoff", "function matchdayArrivalPreset"]
  .map(name => sliceBetween(homeSource, name, FEND)).join("\n");

const preset = new Function(`${consts}\n${presetSource}\nreturn matchdayArrivalPreset;`)();

const match = { style: "matchday", lines: [{ text: "2026年12月13日（日）13:00キックオフ｜えがお健康スタジアム" }] };
const jstSec = text => Date.parse(text) / 1000;

// 前日なら「明日 12:00」
assert.deepEqual(preset(match, jstSec("2026-12-12T10:00:00+09:00")), { value: "12:00", tomorrow: true });
// 当日の朝なら「今日 12:00」
assert.deepEqual(preset(match, jstSec("2026-12-13T09:00:00+09:00")), { value: "12:00", tomorrow: false });
// 締切（12:00）を過ぎたら入れない
assert.equal(preset(match, jstSec("2026-12-13T12:30:00+09:00")), null);
// 3日以上先は入れない（日付チップは今日／明日だけ）
assert.equal(preset(match, jstSec("2026-12-10T10:00:00+09:00")), null);
// キックオフが読めない定義では入れない
assert.equal(preset({ style: "matchday", lines: [{ text: "ロアッソ熊本 vs ツエーゲン金沢" }] }, jstSec("2026-12-12T10:00:00+09:00")), null);
assert.equal(preset({ style: "matchday", lines: [] }, jstSec("2026-12-12T10:00:00+09:00")), null);
assert.equal(preset(null, jstSec("2026-12-12T10:00:00+09:00")), null);
// 夜の試合（19:00）なら 18:00
const night = { style: "matchday", lines: [{ text: "2026年12月13日（日）19:00キックオフ｜えがお健康スタジアム" }] };
assert.deepEqual(preset(night, jstSec("2026-12-13T10:00:00+09:00")), { value: "18:00", tomorrow: false });

const kickoffAt = "2026-12-13T13:00:00+09:00";
const structured = { style: "matchday", kickoffAt };
assert.deepEqual(preset(structured, jstSec("2026-12-12T10:00:00+09:00")), { value: "12:00", tomorrow: true });
assert.deepEqual(preset(structured, jstSec("2026-12-13T09:00:00+09:00")), { value: "12:00", tomorrow: false });
assert.deepEqual(preset({ ...night, kickoffAt }, jstSec("2026-12-13T10:00:00+09:00")), { value: "12:00", tomorrow: false });
assert.deepEqual(preset({ ...match, kickoffAt: "invalid" }, jstSec("2026-12-13T09:00:00+09:00")), { value: "12:00", tomorrow: false });

// --- 配線：openEventDirections が試合の時だけ既定を入れる ---
const openSource = sliceBetween(homeSource, "async function openEventDirections", FEND);
function makeHarness() {
  const calls = [];
  const inputs = {
    "place-query": { value: "", dispatchEvent() {}, scrollIntoView() {}, focus() {} },
    "place-status": {},
    "arrive-by-time": { value: "", dispatchEvent(event) { calls.push(["change", this.value, event.type]); } },
  };
  const open = new Function("$", "simpleMode", "applySimpleMode", "data", "showStatusError",
    "beginPlaceSearch", "ensureGeo", "showNearby", "setTimeDay", "setTimeMode", "matchdayArrivalPreset", "Event",
    `${openSource}\nreturn openEventDirections;`)(
    id => inputs[id], false, () => {}, {}, () => {},
    () => ({ signal: { aborted: false } }), async () => {},
    destination => calls.push(["nearby", destination.name]),
    tomorrow => calls.push(["day", tomorrow]),
    arrive => calls.push(["mode", arrive]),
    preset, Event);
  return { open, calls, inputs };
}

// 明日の 13:00 キックオフを組み立てて、既定が入ることを見る
{
  const { open, calls, inputs } = makeHarness();
  const fmt = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "numeric", day: "numeric" });
  const parts = Object.fromEntries(fmt.formatToParts(Date.now() + 86400 * 1000).map(p => [p.type, p.value]));
  const event = { style: "matchday", lines: [{ text: `${parts.year}年${parts.month}月${parts.day}日（日）13:00キックオフ｜えがお健康スタジアム` }] };
  await open({ name: "えがお健康スタジアム" }, event);
  assert.deepEqual(calls, [["day", true], ["mode", true], ["change", "12:00", "change"], ["nearby", "えがお健康スタジアム"]],
    "試合カードからは 明日チップ→着きたい時間 12:00→検索 の順で入る");
  assert.equal(inputs["arrive-by-time"].value, "12:00");
}
// 試合でないイベント（通常の行き方ボタン）では既定を入れない
{
  const { open, calls } = makeHarness();
  await open({ name: "えがお健康スタジアム" }, undefined);
  assert.deepEqual(calls, [["nearby", "えがお健康スタジアム"]]);
}
console.log("test-matchday-arrival: ok");
