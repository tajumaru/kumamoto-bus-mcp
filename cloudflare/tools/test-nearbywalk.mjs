// 「現在地から すぐ来るバス」（現在地付近の一覧）の徒歩時間まわりの
// 単体テスト。徒歩時間の物差し（直線距離 ÷ 80m/分）、間に合う／
// 間に合わないの判定、並びの入れ替え、画面への配線を検証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 検査対象は index.html と、<script src> の読み込み順に連結した JS 全文
// （他のスイートと同じ形）。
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

const factory = new Function(
  `${sliceFunction("nearbyWalkMinutes")}\n${sliceFunction("nearbyCatchable")}\n` +
  `${sliceFunction("orderNearbyBuses")}\n` +
  "return { nearbyWalkMinutes, nearbyCatchable, orderNearbyBuses };",
);
const { nearbyWalkMinutes, nearbyCatchable, orderNearbyBuses } = factory();

const now = 1767225600; // 2026-01-01 09:00 JST 相当のダミー
const bus = (stopId, minutesLater) => ({ stopId, predicted: now + minutesLater * 60 });

// --- 徒歩時間の物差し：直線距離 ÷ 80m/分、切り上げ・最低1分 ---
assert.equal(nearbyWalkMinutes(700), 9, "700m は 8.75分 → 切り上げて9分");
assert.equal(nearbyWalkMinutes(100), 2, "100m は 1.25分 → 切り上げて2分");
assert.equal(nearbyWalkMinutes(80), 1, "80m はちょうど1分");
assert.equal(nearbyWalkMinutes(160), 2, "160m はちょうど2分");
assert.equal(nearbyWalkMinutes(0), 1, "0m でも最低1分（他の表示と同じ）");

// --- 間に合う／間に合わないの判定 ---
const distances = { far: 700, near: 100 };
assert.equal(nearbyCatchable(bus("far", 2), distances, now), false,
  "700m先（徒歩9分）の2分後のバスは間に合わない");
assert.equal(nearbyCatchable(bus("near", 3), distances, now), true,
  "100m先（徒歩2分）の3分後のバスは間に合う");
// 徒歩ちょうどの境界：徒歩時間 ＝ 発車までの時間なら間に合う。
assert.equal(nearbyCatchable({ stopId: "far", predicted: now + 9 * 60 }, distances, now), true,
  "徒歩9分で発車まで9分ちょうどは間に合う");
assert.equal(nearbyCatchable({ stopId: "far", predicted: now + 9 * 60 - 1 }, distances, now), false,
  "徒歩9分で発車まで9分弱は間に合わない");
// 距離が無い便は判定できないので間に合う側に倒す。
assert.equal(nearbyCatchable(bus("unknown", 1), distances, now), true,
  "距離が無い便は間に合う扱い");
assert.equal(nearbyCatchable(bus("near", 1), undefined, now), true,
  "distances 自体が無い一覧では常に間に合う扱い");

// --- 並び：間に合う便が前、間に合わない便が後ろ（組内は時刻順） ---
const mixed = [bus("far", 2), bus("near", 3), bus("far", 30), bus("near", 1)];
const ordered = orderNearbyBuses(mixed, distances, now);
assert.deepEqual(ordered.map(b => `${b.stopId}@${(b.predicted - now) / 60}`),
  ["near@3", "far@30", "far@2", "near@1"],
  "700m先2分後は 100m先3分後より後ろに回り、組内は時刻順を保つ");
// 全便が間に合わない場合は空にせず、元の並びのまま出す。
const allLate = [bus("far", 2), bus("far", 5), bus("near", 1)];
assert.deepEqual(orderNearbyBuses(allLate, distances, now), allLate,
  "全便間に合わない場合は元の並びのまま（空にしない）");
// distances が無い通常の一覧では並びを変えない。
const plain = [bus("a", 2), bus("b", 3)];
assert.equal(orderNearbyBuses(plain, undefined, now), plain,
  "通常のバス停単独の一覧では同じ配列をそのまま返す");

// --- 配線：renderDepartures が並び替えを使い、カードに徒歩と注意が出る ---
assert.ok(html.includes("orderNearbyBuses(upcomingAll.filter"),
  "renderDepartures が現在地付近の並び替えを upcoming に適用していない");
assert.ok(html.includes("selection.distances, now);"),
  "並び替えに selection.distances と now が渡っていない");
assert.ok(html.includes("（徒歩 約${nearbyWalkMinutes(distance)}分）"),
  "カードのバス停名に徒歩の目安が出ていない");
assert.ok(!html.includes("（約${distance}m）"),
  "カードに古い直線メートル表示が残っている");
assert.ok(html.includes("<span>歩くと間に合わないかも</span>"),
  "間に合わない便への添え書きが無い");
assert.ok(html.includes("!nearbyCatchable(bus, selection.distances, now)"),
  "添え書きの判定が selection.distances 前提になっていない");

console.log("test-nearbywalk: ok");
