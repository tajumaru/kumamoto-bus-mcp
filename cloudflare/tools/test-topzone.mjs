// 出かける前の確認ゾーン（ホーム上部）の単体テスト。
// 並び（防災の帯→現在地付近のバス→従来どおり）は承認済みプレビュー
// （2026-12-07）。雨の知らせは独立した行・文では出さず、地図の
// レーダーボタンと同じ傘の印（☂）だけを見出しの脇に出す
// （本人の決め 2026-12-07：文言は場所を取る）。出すのは雨の時
// だけで、判定できない時は無印（無言が正解）。
// ここでは雨判定の純粋な部分（タイル画素の位置・画素からの判定）と、
// 配線（セクションの置き場・印の中身・かんたんモードに出ないこと）を
// ソースの形で固定する。
process.env.TZ = "Asia/Tokyo";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const homeSource = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

function sliceFunction(name, source = html) {
  const start = source.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}

const nearbyCardSource = sliceFunction("paintNearbyHomeCard", homeSource);
assert.doesNotMatch(nearbyCardSource, /予測/, "現在地付近カードでは予測ラベルを出さない");
assert.match(nearbyCardSource, /timeText\(next\.predicted\)/, "表示時刻には予測時刻を使う");
assert.match(nearbyCardSource, /countdownText\(next\.predicted, now\)/, "あと何分にも予測時刻を使う");

// --- タイル画素の位置：熊本市役所（32.8032, 130.7079）ズーム7 ---
const pureFactory = new Function(
  `${sliceFunction("rainTilePoint")}\n${sliceFunction("rainPixelsRaining")}\n` +
  "return { rainTilePoint, rainPixelsRaining };",
);
const pure = pureFactory();
assert.deepEqual(pure.rainTilePoint(32.8032, 130.7079),
  { tileX: 110, tileY: 51, px: 121, py: 164 },
  "熊本市役所はズーム7でタイル(110,51)の画素(121,164)");
assert.deepEqual(pure.rainTilePoint(0, 0),
  { tileX: 64, tileY: 64, px: 0, py: 0 },
  "赤道・経度0はタイル(64,64)の左上");
assert.deepEqual(pure.rainTilePoint(32.8032, 130.7079, 10),
  { tileX: 883, tileY: 413, px: 202, py: 34 },
  "ズームを指定したらそのズームで数える");

// --- 画素からの雨判定：不透明な画素が1つでもあれば雨 ---
function tilePixels(width, height, marks = []) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (const [x, y, alpha] of marks) pixels[(y * width + x) * 4 + 3] = alpha;
  return pixels;
}
assert.equal(pure.rainPixelsRaining(tilePixels(256, 256), 256, 121, 164), false,
  "全部透明なら雨ではない");
assert.equal(pure.rainPixelsRaining(tilePixels(256, 256, [[121, 164, 200]]), 256, 121, 164), true,
  "中心の画素が不透明なら雨");
assert.equal(pure.rainPixelsRaining(tilePixels(256, 256, [[124, 161, 200]]), 256, 121, 164), true,
  "半径3画素の範囲内なら雨に数える");
assert.equal(pure.rainPixelsRaining(tilePixels(256, 256, [[125, 164, 200]]), 256, 121, 164), false,
  "半径の外の雨は「この辺」には数えない");
assert.equal(pure.rainPixelsRaining(tilePixels(256, 256, [[121, 164, 31]]), 256, 121, 164), false,
  "ほぼ透明（しきい値未満）は雨に数えない");
assert.equal(pure.rainPixelsRaining(null, 256, 0, 0), null,
  "画素が無い時は判定できない（null）");
assert.equal(pure.rainPixelsRaining(new Uint8ClampedArray(0), 256, 0, 0), null,
  "空の画素は判定できない（null）");

// --- 配線：セクションの置き場と並び ---
assert.ok(pageHtml.includes('id="nearby-home-section"'),
  "現在地付近のバスのセクション（#nearby-home-section）が index.html にない");
assert.ok(pageHtml.indexOf('id="bousai-banner"') < pageHtml.indexOf('id="nearby-home-section"'),
  "確認ゾーンは防災の帯の下に置く");
assert.ok(pageHtml.indexOf('id="nearby-home-section"') < pageHtml.indexOf('id="simple-entry"'),
  "確認ゾーンは従来の並び（かんたんモード入口など）より上に置く");
assert.ok(pageHtml.includes("<h2>現在地付近のバス</h2>"),
  "見出しは承認済みプレビューの文言「現在地付近のバス」");

// --- 雨の印：中身は傘の印だけ。文言の行は作らない ---
const rainMark = /<span id="rain-mark"[^>]*>([^<]*)<\/span>/.exec(pageHtml);
assert.ok(rainMark, "#rain-mark が index.html にない");
assert.equal(rainMark[1], "☂", "雨の印の中身は傘の印（☂）だけ。文言は入れない");
assert.ok(/<span id="rain-mark"[^>]*aria-label="雨が降っています"/.test(pageHtml),
  "印の意味は読み上げ用ラベルで伝える（画面には文言を出さない）");
assert.ok(/<span id="rain-mark"[^>]*\shidden>/.test(pageHtml),
  "雨の印は初期状態では隠す（雨の時だけ出す）");
assert.ok(pageHtml.includes("☂ 雨雲"),
  "地図のレーダーボタンの印（☂）とそろっている");
assert.ok(!pageHtml.includes("今、雨が降っています"),
  "独立した雨の文言の行は作らない（本人の決め：文言は場所を取る）");
assert.ok(css.includes(".rain-mark"), "雨の印の書式（.rain-mark）が CSS にない");

// --- かんたんモードには持ち込まない ---
assert.ok(!/<section id="nearby-home-section"[^>]*class="[^"]*simple-view/.test(pageHtml),
  "確認ゾーンは通常モード側のセクション（simple-view ではない）");
assert.ok(css.includes("body.simple-mode main > section:not(.simple-view)"),
  "かんたんモードでは通常セクションが隠れる既存ルールに乗る");

// --- 本体側の配線 ---
const renderUsual = sliceFunction("renderUsual", homeSource);
assert.ok(renderUsual.includes("renderNearbyHome()"),
  "renderUsual の流れで確認ゾーンも描き直す（時刻・あと○分の更新に乗る）");
assert.ok(homeSource.includes("fetchLatestRainFrame()"),
  "雨の判定は地図レーダーと同じ最新フレームの取得を使う");
assert.ok(homeSource.includes("sampleRainFrame(frame"),
  "雨の判定は最新フレームのタイル画素を調べる");
assert.ok(homeSource.includes('navigator.permissions.query({ name: "geolocation" })'),
  "ホームから位置を取るのは許可済みの時だけ（催促しない）");

console.log("test-topzone: ok");
