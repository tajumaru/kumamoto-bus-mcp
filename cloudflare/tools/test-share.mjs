// public/index.html の「家族に送る」共有文章（buildShareText）のテスト。
// 材料（位置・降車予定・遅れ）の組み合わせごとに、文章が崩れず、
// 運行情報が無い便では時刻表ベースと正直に書くことを検証する。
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

const urlDecl = /const SHARE_URL = "[^"]+";/.exec(html);
assert.ok(urlDecl, "SHARE_URL の宣言が無い");

const factory = new Function(
  [urlDecl[0], sliceFunction("buildShareText")].join("\n") +
  "\nreturn { buildShareText };",
);
const { buildShareText } = factory();

const base = {
  route: "H1-1/W1-1", head: "小峯営業所", live: true,
  nowName: null, stopsToAlight: null, stopsToBoarding: null,
  alightName: null, alightTime: null, delayMin: null,
  departName: null, departTime: null,
};
const URL_LINE = "Kumamoto BusDoko https://kumamoto-bus.tajumaru.workers.dev";

function check(info, expectedLines, label) {
  const text = buildShareText({ ...base, ...info });
  assert.equal(text, [...expectedLines, URL_LINE].join("\n"), label);
  assert.ok(!/NaN|undefined|null/.test(text), `${label}: 壊れた文字列が混ざっていない`);
}

// --- 位置あり＋降車設定あり＋遅れあり ---
check(
  { nowName: "交通局前", stopsToAlight: 3, stopsToBoarding: -4, alightName: "水道町", alightTime: "18:42", delayMin: 5 },
  [
    "H1-1/W1-1 小峯営業所行きのバス",
    "今、「交通局前」にいます（降りるバス停まであと3停留所）。",
    "「水道町」に18:42ごろ着きます（5分遅れ）。",
  ],
  "位置・降車・遅れが揃った形",
);

// --- 位置あり・降車設定なし（乗るバス停までの距離を出す） ---
check(
  { nowName: "祇園橋", stopsToBoarding: 2 },
  [
    "H1-1/W1-1 小峯営業所行きのバス",
    "今、「祇園橋」にいます（乗るバス停まであと2停留所）。",
  ],
  "降車設定なしでは到着見込みを出さない",
);

// --- 位置あり・降車設定なし・遅れあり ---
check(
  { nowName: "祇園橋", stopsToBoarding: 2, delayMin: 7 },
  [
    "H1-1/W1-1 小峯営業所行きのバス",
    "今、「祇園橋」にいます（乗るバス停まであと2停留所）。",
    "7分ほど遅れています。",
  ],
  "降車設定が無ければ遅れは独立した文にする",
);

// --- 位置が分からない（運行情報はある）＋降車設定あり ---
check(
  { alightName: "水道町", alightTime: "18:42" },
  [
    "H1-1/W1-1 小峯営業所行きのバス",
    "「水道町」に18:42ごろ着きます。",
  ],
  "位置不明でも到着見込みは出せる",
);

// --- 降りるバス停に到着済み ---
check(
  { nowName: "水道町", stopsToAlight: 0, stopsToBoarding: -9, alightName: "水道町", alightTime: "18:42" },
  [
    "H1-1/W1-1 小峯営業所行きのバス",
    "今、「水道町」にいます。",
    "「水道町」に着きました。",
  ],
  "到着済みは過去形にする",
);

// --- 降りるバス停を通り過ぎた ---
check(
  { nowName: "味噌天神前", stopsToAlight: -1, stopsToBoarding: -11, alightName: "水道町", alightTime: "18:42", delayMin: 5 },
  [
    "H1-1/W1-1 小峯営業所行きのバス",
    "今、「味噌天神前」にいます。",
  ],
  "通り過ぎた降車先の見込み・遅れは出さない",
);

// --- 時刻表のみ＋降車設定あり ---
check(
  { live: false, departName: "長嶺団地", departTime: "17:07", alightName: "水道町", alightTime: "17:35" },
  [
    "H1-1/W1-1 小峯営業所行きのバス",
    "運行情報は届いていません。時刻表の情報です。",
    "「水道町」には17:35着の予定です。",
  ],
  "運行情報なしは時刻表ベースと明示する",
);

// --- 時刻表のみ・降車設定なし ---
check(
  { live: false, departName: "長嶺団地", departTime: "17:07" },
  [
    "H1-1/W1-1 小峯営業所行きのバス",
    "運行情報は届いていません。時刻表の情報です。",
    "「長嶺団地」を17:07に出発予定です。",
  ],
  "降車設定が無ければ発車予定を出す",
);

// --- 路線名が無い材料でも行頭が崩れない ---
check(
  { route: "", nowName: "祇園橋", stopsToBoarding: 0 },
  [
    "小峯営業所行きのバス",
    "今、「祇園橋」にいます。",
  ],
  "路線名なしでも文章が成立する",
);

// --- 共有シートの起動失敗時の扱い（監査第6弾・A5） ---
// キャンセル（AbortError）以外の失敗は握りつぶさず、コピーの手段へ
// 進むこと。shareBusStatus の中での並びで確認する。
{
  const shareSource = sliceFunction("shareBusStatus");
  const abortAt = shareSource.indexOf('error?.name === "AbortError"');
  assert.ok(abortAt >= 0, "共有の失敗でキャンセルとそれ以外を分けていない");
  const copyAt = shareSource.indexOf("navigator.clipboard.writeText", abortAt);
  assert.ok(copyAt > abortAt, "キャンセル以外の失敗の後にコピーへ進む流れがない");
}

console.log("test-share: OK（共有文章 9 パターン）");
