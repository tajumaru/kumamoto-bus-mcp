// A0 の回帰テスト：行き先が「場所」の時、行き方案内がバス停で
// 終わらず、降車後の徒歩と「行き先 着」まで届くこと。
// 実ケース（2026-12-05 実機で確認された欠け）：上保田窪 → 桜の馬場
// 城彩苑。降車は桜町バスターミナルで、本命の組み合わせ（最寄り
// バス停群）では marks が付かず、徒歩分が埋まらなかった。
// 座標は同梱データ（poi.json／stops-lite.json／stops-geo.json）の
// 実物を使い、徒歩分はアプリ自身の計算（destWalkMinutes）で求める。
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

// itineraryGuideSteps が使う乗り換え注意の判定（departures.js 側）も
// 一緒に切り出す。
function cautionParts() {
  const decl = /const TRANSFER_CAUTION_MARGIN_MINUTES = \d+;/.exec(html);
  assert.ok(decl, "TRANSFER_CAUTION_MARGIN_MINUTES が無い");
  return `${decl[0]}\n${sliceFunction("transferTimeText")}\n${sliceFunction("transferMarginMinutes")}\n${sliceFunction("transferCautionText")}\n`;
}

// 実データからバス停（id・名前・座標）を組み立てる。
const lite = JSON.parse(await readFile(new URL("../public/stops-lite.json", import.meta.url), "utf8"));
const geo = JSON.parse(await readFile(new URL("../public/stops-geo.json", import.meta.url), "utf8")).geo;
const stops = lite.stops.map((stop, i) => ({ ...stop, lat: geo[i]?.[0], lon: geo[i]?.[1] }));
const stopsByName = new Map();
for (const stop of stops) {
  if (!stopsByName.has(stop.name)) stopsByName.set(stop.name, []);
  stopsByName.get(stop.name).push(stop.id);
}
const stopsById = new Map(stops.map(stop => [stop.id, stop]));

// 行き先の場所は poi.json の実物（桜の馬場城彩苑）。
const poi = JSON.parse(await readFile(new URL("../public/poi.json", import.meta.url), "utf8"));
const josaien = Object.values(poi).flat().find(entry => entry[0] === "桜の馬場城彩苑");
assert.ok(josaien, "poi.json に桜の馬場城彩苑が無い");
const place = { name: josaien[0], lat: josaien[1], lon: josaien[2] };

const factory = new Function(
  "data", "stopsByName", "stopsById", "routeDestination", "itineraryLegBus",
  `${sliceFunction("distanceMeters")}\n${sliceFunction("routeLineLabel")}\n` +
  `${sliceFunction("durationText")}\n${sliceFunction("destWalkMinutes")}\n${cautionParts()}${sliceFunction("itineraryGuideSteps")}\n` +
  `${sliceFunction("itineraryDestinationOf")}
${sliceFunction("itineraryStopPoint")}
` +
  `${sliceFunction("placeShortLabel")}
${sliceFunction("itineraryMapModel")}
` +
  "return { destWalkMinutes, itineraryGuideSteps, durationText, itineraryDestinationOf, itineraryMapModel };",
);
const data = {
  routes: ["H1-1/W1-1：県庁・桜町バスターミナル"],
  heads: ["長嶺団地"],
  stops,
};
const overallDestination = { place: { name: "別の行き先", lat: 32.8, lon: 130.7 } };
const { destWalkMinutes, itineraryGuideSteps, durationText, itineraryDestinationOf, itineraryMapModel } =
  factory(data, stopsByName, stopsById, overallDestination, () => null);

// 徒歩圏の名簿（walkByName）が空でも、座標から常時計算できることが
// 根本修正の要。名簿は予備にすぎない。
const destination = { place, walkByName: new Map() };
const walkMinutes = destWalkMinutes("桜町バスターミナル", destination);
assert.equal(walkMinutes, 4,
  `桜町バスターミナル→城彩苑は直線約277mで徒歩4分になるはず（実際: ${walkMinutes}）`);

// 行き先が場所でない（place が無い）時は徒歩を付けない（従来どおり）。
assert.equal(destWalkMinutes("桜町バスターミナル", { walkByName: new Map() }), undefined);
assert.equal(destWalkMinutes("桜町バスターミナル", null), undefined);

// --- 実ケースの案内：上保田窪 19:57発 → 桜町バスターミナル 20:21着 ---
const start = 1767193200; // 2026-01-01 00:00 JST
const item = {
  originName: "上保田窪",
  dep: start + (19 * 60 + 57) * 60, arr: start + (20 * 60 + 21) * 60,
  route: 0, head: 0, index: 5, arrStopName: "桜町バスターミナル",
  walkDestMinutes: walkMinutes, destination,
};
const now = start + 19 * 3600;
assert.equal(itineraryDestinationOf(item), destination);
assert.equal(itineraryDestinationOf({}), overallDestination);
const model = itineraryMapModel("direct", item, null, now);
assert.deepEqual(model.walks.at(-1).to, [place.lat, place.lon]);
assert.equal(model.pins.find(pin => pin.role === "dest").name, place.name);
const steps = itineraryGuideSteps("direct", item, null, now);
assert.equal(steps.at(-2).head, "行き先まで歩く");
assert.equal(steps.at(-2).walk, true, "徒歩の行に歩く人のマークが付いていない");
assert.equal(steps.at(-1).walk, undefined, "到着の行にマークが付いている");
assert.match(steps.at(-2).sub, /桜町バスターミナルから徒歩 約4分/);
assert.equal(steps.at(-1).head, "行き先 着");
assert.equal(steps.at(-1).sub, "到着です");
assert.equal(steps.at(-1).time, item.arr + 4 * 60, "到着時刻は降車＋徒歩分");

const transferSteps = itineraryGuideSteps("transfer", {
  ...item, dep1: item.dep, arrTransfer: item.dep + 600, dep2: item.dep + 900,
  destArrival: item.arr, transferName: "乗り換え停留所", transferWalkMinutes: 3,
  wait: 300, route1: 0, head1: 0, route2: 0, head2: 0,
}, null, now);
assert.deepEqual(transferSteps.filter(step => step.divider).map(step => [step.divider, step.head]), [
  ["break", "乗り換え停留所で乗り換え"], ["walk", "行き先まで歩く"],
]);
assert.match(transferSteps.find(step => step.divider === "break").sub, /乗換5分（徒歩3分、余裕2分）/);

// 所要はバス区間（24分）に徒歩（4分）を含めた約28分になる。
assert.equal(durationText((item.arr - item.dep) / 60 + item.walkDestMinutes), "約28分");

// --- 配線：候補の構築で徒歩分を常時埋め、カードと案内の所要に含め、
// タイトルは場所名にする ---
assert.ok(html.includes("const walkDest = destWalkMinutes(candidate.arrStopName, destination);"),
  "collectRouteCards の mark が座標から徒歩分を埋めていない");
assert.ok(html.includes("(candidate.arr - candidate.dep) / 60 + (candidate.walkDestMinutes ?? 0)"),
  "直通カードの所要に徒歩分が含まれていない");
assert.ok(html.includes("(t.destArrival - t.dep1) / 60 + (t.walkDestMinutes ?? 0)"),
  "乗り換えカードの所要に徒歩分が含まれていない");
assert.ok(html.includes("placeShortLabel(destPlace).main"),
  "案内のタイトルが場所名になっていない");

console.log("test-guidewalk: OK（上保田窪→桜の馬場城彩苑で案内が目的地まで届く）");
