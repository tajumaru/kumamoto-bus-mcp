// バス詳細の「運行情報は届いていません」注記の出し分けのテスト。
// 注記は定刻ではもう走っているはずの便（始発の定刻出発〜終点の定刻
// 到着の間）にだけ出す。出発前・終着後の便は運行情報が無くて当たり
// 前なので、出してはいけない（利用者を不安にさせる）。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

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

// updateDetails 側の配線: 運行情報なし＋走っているはず、の両方を
// 満たす時だけ注記を出す形になっていること。
assert.ok(
  html.includes("!live.trip && tripEnRouteBySchedule(activeBus)"),
  "updateDetails が tripEnRouteBySchedule で注記を出し分けていない",
);

// 08:00 発 → 09:00 着の便（day.start = 0、calls の分は始発からの経過ではなく当日の分）
const data = { trips: [[[10, 480], [11, 500], [12, 540]]] };
const factory = new Function(
  "data",
  sliceFunction("tripEnRouteBySchedule") + "\nreturn { tripEnRouteBySchedule };",
);
const { tripEnRouteBySchedule } = factory(data);
const bus = { index: 0, day: { start: 0 } };
const min = m => m * 60;

assert.equal(tripEnRouteBySchedule(bus, min(0)), false, "深夜（出発のはるか前）は対象外");
assert.equal(tripEnRouteBySchedule(bus, min(479)), false, "出発1分前は対象外");
assert.equal(tripEnRouteBySchedule(bus, min(480)), true, "始発の定刻出発ちょうどから対象");
assert.equal(tripEnRouteBySchedule(bus, min(510)), true, "運行中の時間帯は対象");
assert.equal(tripEnRouteBySchedule(bus, min(540)), true, "終点の定刻到着ちょうどまで対象");
assert.equal(tripEnRouteBySchedule(bus, min(541)), false, "終着後は対象外");
assert.equal(tripEnRouteBySchedule(bus, min(1200)), false, "終着のはるか後は対象外");

// 経由情報が無い便は対象にしない（判定材料が無い時は出さない側に倒す）
data.trips[1] = [];
assert.equal(tripEnRouteBySchedule({ index: 1, day: { start: 0 } }, min(510)), false, "calls が空なら対象外");

console.log("test-nolivenote: OK（注記の出し分け 8 パターン）");
