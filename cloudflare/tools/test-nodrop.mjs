// 降車できない停車（GTFS の drop_off_type=1、空港リムジン等の乗車専用
// 区間）の回帰テスト。
// 指摘：バス詳細の経由リストで、乗車バス停より後の全停留所に
// 「ここで降りる」が出ていたが、特急便の市内側は乗車専用で降車
// できない。行き方検索も、降車できない停車を「到着」とみなしていた。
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

// --- callAllowsDrop：3番目の要素 1 の停車だけが降車不可 ---
const factory = new Function(sliceFunction("callAllowsDrop") + "\nreturn { callAllowsDrop };");
const { callAllowsDrop } = factory();
assert.equal(callAllowsDrop([10, 500]), true, "無印の停車は降車できる");
assert.equal(callAllowsDrop([10, 500, 1]), false, "フラグ付きの停車は降車できない");
assert.equal(callAllowsDrop(undefined), true, "停車が引けない時は従来どおり降車可として扱う");

// --- 画面側の配線（ソースレベルの回帰チェック） ---
assert.match(html, /alightSettable\(activeBus, position, at\) && callAllowsDrop\(calls\[position\]\)/,
  "詳細の経由リストは降車可否でボタンを出し分ける");
assert.match(html, /element\("span", "降車できません", "tl-chip nodrop"\)/,
  "詳細では降車できない停車に注記チップを出す");
assert.match(html, /alightSettable\(bus, position, at\) && callAllowsDrop\(calls\[position\]\)/,
  "かんたん詳細も降車可否でボタンを出し分ける");
assert.match(html, /ここでは降りられません/,
  "かんたん詳細では降車できない停車に注記を出す");
assert.match(html, /if \(!callAllowsDrop\(calls\[i\]\)\) continue;/,
  "乗り換え検索は降車できない停車を乗り換え地点にしない");
for (const name of ["directOptions", "arriveByOptions", "afterDeadlineOptions", "firstDirectDeparture"]) {
  const start = html.indexOf("function " + name + "(");
  assert.match(html.slice(start, html.indexOf("\n}", start)), /directAlightPosition\(/,
    name + " は共通の降車判定を使う");
}
assert.match(html, /noDrop !== 1 && destinationIds.has\(id\)/, "直通の降車判定");
assert.match(html, /noDrop !== 1 && destinationIds.has\(stop.id\)/, "乗り換えの2本目の降車判定");
assert.match(html, /noDrop !== 1 && destinationIds.has\(data.stops\[stopIndex\].id\)/, "乗り換え前の直通判定");

// --- 実データ：空港リムジン AP-3 の朝便（桜町 05:43 発）で確かめる ---
const data = JSON.parse(await readFile(new URL("../public/data.json", import.meta.url), "utf8"));
// 桜町バスターミナルはのりばごとに停留所レコードが分かれるため、
// index ではなく名前で照合する。
const trip = data.trips.find(calls =>
  calls.length === 17 &&
  calls.some(call => data.stops[call[0]].name === "桜町バスターミナル" && call[1] === 343) &&
  data.stops[calls[calls.length - 1][0]].name === "阿蘇くまもと空港");
assert.ok(trip, "AP-3 の 05:43 桜町発・空港行きがデータにある");
const flagAt = name => {
  const call = trip.find(c => data.stops[c[0]].name === name);
  assert.ok(call, `${name} が経由にある`);
  return call[2] === 1;
};
for (const name of ["通町筋", "味噌天神（電車通り）", "水前寺公園前（電車通り）",
                    "熊本県庁前", "自衛隊前", "東町中央", "益城インター口"]) {
  assert.equal(flagAt(name), true, `${name} は乗車専用（降車不可）`);
}
for (const name of ["グランメッセ前", "臨空テクノパーク西", "阿蘇くまもと空港"]) {
  assert.equal(flagAt(name), false, `${name} は降車できる`);
}

// --- 実データ全体の形：途中の降車不可は産交バスだけに現れる ---
let midFlaggedTrips = 0;
for (const calls of data.trips) {
  const mid = calls.slice(1).some(call => call[2] === 1);
  if (!mid) continue;
  midFlaggedTrips++;
  assert.ok(data.stops[calls[0][0]].id.startsWith("sankobus:"),
    "途中停留所の降車不可は産交バスの便だけに付く");
}
assert.ok(midFlaggedTrips >= 100,
  `途中に降車不可のある便が十分ある（現在 ${midFlaggedTrips} 便）`);

console.log("test-nodrop OK");
