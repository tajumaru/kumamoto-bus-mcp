// public/index.html の降車アラーム「設定まわり」の回帰テスト。
// 指摘：運行情報が取れていない（予測が古い・取得失敗）と、タイムラインの
// 「ここで降りる」ボタンも降車予定チップも出ず、乗車後に降りるバス停を
// 設定できなかった。発火には現在位置が要るが、設定自体は時刻表だけで
// できるので、設定まわりは運行情報に依存させない。通過済みの停留所には
// 出さない（現在位置が分かる場合）。運賃チップは降車予定の行だけに出す。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 段階3: 本体スクリプトは public/js/ へ分割した。検査対象は index.html と、
// <script src> の読み込み順に連結した JS 全文とする（検査の総量は分割前と同じ）。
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
  [
    sliceFunction("busKey"),
    "let alightAlarm = null;",
    sliceFunction("alightTargetOf"),
    sliceFunction("alightSettable"),
  ].join("\n") +
  "\nreturn { alightTargetOf, alightSettable, setAlarm: value => { alightAlarm = value; } };",
);
const env = factory();

// 乗車位置は 2（3番目の停留所）とする。
const bus = { index: 3, day: { key: "20261204" }, position: 2, scheduled: 1000 };

// --- alightSettable：運行情報が無い（at = -1）でも後ろの停留所は設定できる ---
assert.equal(env.alightSettable(bus, 3, -1), true, "運行情報なしでも次の停留所に設定できる");
assert.equal(env.alightSettable(bus, 9, -1), true, "運行情報なしでも終点側に設定できる");
assert.equal(env.alightSettable(bus, 2, -1), false, "乗車バス停自体には出さない");
assert.equal(env.alightSettable(bus, 1, -1), false, "乗車バス停より前には出さない");

// --- alightSettable：現在位置が分かる時は通過済みに出さない ---
assert.equal(env.alightSettable(bus, 6, 5), true, "現在位置より後ろは設定できる");
assert.equal(env.alightSettable(bus, 5, 5), false, "今いる停留所には出さない");
assert.equal(env.alightSettable(bus, 4, 5), false, "通過済みの停留所には出さない");
assert.equal(env.alightSettable(bus, 3, 0), true, "バスがまだ乗車バス停に着いていなくても設定できる");

// --- alightTargetOf：設定済みの対象だけを返す ---
env.setAlarm(null);
assert.equal(env.alightTargetOf(bus), -1, "未設定なら -1");
env.setAlarm({ key: "3:20261204:2:1000", target: 7, fired: false, arrived: false });
assert.equal(env.alightTargetOf(bus), 7, "同じ便の設定ならその位置を返す");
env.setAlarm({ key: "3:20261204:2:2000", target: 7, fired: false, arrived: false });
assert.equal(env.alightTargetOf(bus), -1, "別の便の設定はこの便には効かない");
env.setAlarm(null);

// --- ソースレベルの回帰チェック ---
assert.match(html, /if \(alightSettable\(activeBus, position, at\) && callAllowsDrop\(calls\[position\]\)\)/,
  "タイムラインの降車ボタン・チップは alightSettable と降車可否で判定する");
assert.ok(!html.includes("position > activeBus.position && live.trip"),
  "降車ボタンが live.trip でゲートされていない");
assert.match(html, /position === alightTarget && !fares\.flat\?\.\[activeBus\.route\]/,
  "運賃チップは降車予定の行だけに出す（均一運賃の除外は従来どおり）");
assert.ok(!html.includes("運行情報が取れていないため、降車アラームは使えません"),
  "運行情報なしで設定自体を拒む文面が残っていない");
assert.match(html, /const remaining = at >= 0 \? alarm\.target - at : null;/,
  "発火判定は現在位置が分かる時だけ（従来どおり）");
// 終点への設定の入口は、見出し横の旗アイコン（アイコンボタンの流儀）。
// 動作は従来の文字ボタンと同一（setAlightAlarm に終点を渡す）。
assert.match(html, /setButton\.id = "alight-set-icon";/,
  "終点への降車知らせ設定は旗アイコンが入口");
assert.match(html, /setButton\.setAttribute\("aria-label", "降りるバス停で知らせる（終点）"\)/,
  "旗アイコンに意味のラベルが付いている");
assert.match(html, /setAlightAlarm\(calls\.length - 1\)/,
  "旗アイコンの動作は従来どおり終点への設定");
assert.ok(!html.includes("element(\"button\", \"降りるバス停で知らせる（終点）\")"),
  "大きな文字ボタン「降りるバス停で知らせる（終点）」が残っていない");

console.log("test-alight OK");
