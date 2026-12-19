// バス詳細を開いた時の経由リストの自動スクロールのテスト。
// 停留所の多い便では「今ここ」「ここから乗車」が画面のずっと下に
// あるため、開いた時だけ対象の行まで寄せる。再描画（updateDetails）
// では寄せない（読んでいる途中で引っ張られないため）。
import { strictElements } from "./strict-elements.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const detailJs = await readFile(new URL("../public/js/detail.js", import.meta.url), "utf8");
const style = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

function sliceFunction(source, name) {
  const start = source.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}

// --- 配線: 寄せるのは showBus（開いた時）だけ。updateDetails には無い ---
{
  const occurrences = detailJs.match(/scrollRouteListToCurrent/g) ?? [];
  assert.equal(occurrences.length, 2, "scrollRouteListToCurrent は定義＋showBus の呼び出しの2か所だけ");
  const showBusAt = detailJs.indexOf("async function showBus");
  const callAt = detailJs.indexOf("scrollRouteListToCurrent();");
  assert.ok(showBusAt >= 0 && callAt > showBusAt, "呼び出しが showBus の中にある");
  const updateDetails = sliceFunction(detailJs, "updateDetails");
  assert.ok(!updateDetails.includes("scrollRouteListToCurrent"), "updateDetails からは寄せない");
  const showBusTail = detailJs.slice(detailJs.indexOf("updateDetails();", showBusAt), callAt);
  assert.ok(showBusTail.length < 200, "呼び出しは showBus 内の updateDetails() の直後");
}

// --- 寄せ位置: #route-list の行だけに scroll-margin-top がある ---
{
  const start = style.indexOf("#route-list li {");
  assert.ok(start >= 0, "#route-list li のルールが無い");
  const body = style.slice(style.indexOf("{", start) + 1, style.indexOf("}", start));
  assert.ok(body.includes("scroll-margin-top"), "#route-list li に scroll-margin-top が無い");
  assert.ok(body.includes("3.6rem"), "帯ぶん（セクションと同じ 3.6rem）を含んでいない");
}

// --- 対象の選び方: 今ここ優先、無ければここから乗車、無ければ何もしない ---
function fakeRow() {
  return { calls: [], scrollIntoView(opts) { this.calls.push(opts); } };
}
function makeEnv(rows) {
  const list = { querySelector: selector => rows[selector] ?? null };
  const factory = new Function("$",
    sliceFunction(html, "scrollRouteListToCurrent") + "\nreturn { scrollRouteListToCurrent };");
  const $ = strictElements({ "route-list": list });
  assert.throws(() => $("unknown"), /未知のID: unknown/);
  return factory($);
}
{
  const now = fakeRow(); const boarding = fakeRow();
  makeEnv({ "li.now": now, "li.boarding": boarding }).scrollRouteListToCurrent();
  assert.equal(now.calls.length, 1, "今ここがあれば今ここへ寄せる");
  assert.deepEqual(now.calls[0], { block: "start" }, "寄せ方は block:start");
  assert.equal(boarding.calls.length, 0, "今ここがある時は乗車行へは寄せない");
}
{
  const boarding = fakeRow();
  makeEnv({ "li.boarding": boarding }).scrollRouteListToCurrent();
  assert.equal(boarding.calls.length, 1, "今ここが無ければここから乗車へ寄せる");
}
{
  makeEnv({}).scrollRouteListToCurrent(); // 例外にならず、何も起きない
}

// 通過順から現在位置が分かっても、座標が欠けていれば停留所に推定の印を出す。
{
  const update = sliceFunction(detailJs, "updateDetails");
  const draw = new Function("live", "L", "data", `
    const activeBus = {}, map = {}, calls = [["A"]], at = 0;
    const vehicleCallPosition = () => 0;
    let vehicleLayer;
    ${update.slice(update.indexOf("const gpsAt ="), update.indexOf("applyRouteSplit("))}
  `);
  function markersFor(vehicle) {
    const markers = [];
    const L = {
      circleMarker(coords) {
        return { addTo: () => ({ bindTooltip: label => markers.push([coords, label]) }) };
      },
    };
    draw({ trip: { vehicle } }, L, { stops: { A: { lat: 32.8, lon: 130.7 } } });
    return markers;
  }
  for (const vehicle of [{ lat: null, lon: null }, { lat: 32.81 }, { lon: 130.71 },
    { lat: "32.81", lon: 130.71 }, { lat: 32.81, lon: Infinity }]) {
    assert.deepEqual(markersFor(vehicle), [[[32.8, 130.7], "バス（推定）"]]);
  }
  assert.deepEqual(markersFor({ lat: 32.81, lon: 130.71 }), [[[32.81, 130.71], "バス"]]);
}

console.log("test-detail-scroll: ok");
