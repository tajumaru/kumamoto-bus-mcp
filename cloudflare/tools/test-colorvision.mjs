// 色覚改善（2026-12-07 の点検→本人の承認で実装）の固定テスト。
// 公式色・決定済みの配色は変えず、「形」で区別する3点を固定する：
// 1. 詳細地図の通過済みピンは、小さい中抜きの輪（形の差）
// 2. とまりますボタンの点灯時は、窓に白い枠（枠の差）
// 3. 行き方案内地図の徒歩線は破線（線の形の差）。バス・市電は実線のまま
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const mapJs = await readFile(new URL("../public/js/map.js", import.meta.url), "utf8");
const routeJs = await readFile(new URL("../public/js/route.js", import.meta.url), "utf8");

// セレクタのルール本体（最初の } まで）を取り出す。
function rule(selector) {
  const i = css.indexOf(selector);
  assert.ok(i >= 0, `${selector} が style.css に無い`);
  return css.slice(i, css.indexOf("}", i));
}

// --- 1. 通過済みピン：未通過より小さく、中抜きの輪 ---
{
  const passed = rule(".map-pin-stop.passed");
  assert.match(passed, /width: 11px; height: 11px;/, "通過済みピンは未通過（15px）より小さい");
  assert.match(passed, /background: rgba\(251, 249, 243, \.45\);/, "通過済みピンは中抜き（地が透ける）");
  assert.match(passed, /border: 2\.5px solid #8a8a8a;/, "通過済みピンはグレーの輪");
  assert.match(mapJs, /pinIcon\("map-pin-stop passed", 11\)/, "divIcon の大きさも 11 に揃える");
  // 未通過ピンは従来どおり黒い丸（塗りつぶし）のまま。
  const normal = rule(".map-pin-stop {");
  assert.match(normal, /width: 15px; height: 15px; background: #26251f;/, "未通過ピンは従来どおり");
}

// --- 2. とまります点灯：窓に白い枠 ---
{
  const lit = rule(".tomarimasu.lit .tomarimasu-window");
  assert.match(lit, /outline: 3px solid #fff;/, "点灯時は窓に白い枠が出る");
  assert.match(lit, /outline-offset: 2px;/, "枠は窓の外側に出す");
  // 消灯時の窓には枠が無い（差が点灯時だけに出る）。
  const unlit = rule(".tomarimasu-window {");
  assert.ok(!unlit.includes("outline"), "消灯時の窓には枠が無い");
}

// --- 3. 徒歩線：色は #cf3a00 のまま破線。バス・市電は実線のまま ---
{
  const start = routeJs.indexOf("function walkLineOptions");
  assert.ok(start >= 0, "walkLineOptions が無い");
  const source = routeJs.slice(start, routeJs.indexOf("\n}\n", start) + 3);
  const walkLineOptions = new Function(`${source}\nreturn walkLineOptions;`)();
  assert.equal(walkLineOptions(true).color, "#cf3a00", "徒歩の色は決定済みの濃いオレンジのまま");
  assert.equal(walkLineOptions(false).color, "#cf3a00");
  assert.equal(walkLineOptions(true).dashArray, "12 8", "道なりの徒歩は長い破線");
  assert.equal(walkLineOptions(false).dashArray, "6 8", "直線の徒歩は短い破線");
  // route.js 内の dashArray は徒歩線の2か所だけ＝バス・市電の線は実線のまま。
  assert.equal(routeJs.split("dashArray").length - 1, 2, "破線は徒歩線だけ");
}

console.log("test-colorvision OK");
