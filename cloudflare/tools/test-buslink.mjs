// バス詳細の共有リンク（?bus=…）のテスト。共有文のリンクが素の
// ホームURLで、開くとそのバスの詳細が開かなかった実機報告
// （2026-12-06）の回帰防止。
// リンク生成（busShareUrl）→ 復元（sharedBusFromLink）の往復と、
// 便が見つからない時の落とし先（null を返し、呼び出し側が発車一覧
// ＋一言に倒す）ことを検証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");

function sliceFunction(signature) {
  const start = html.indexOf(`function ${signature}`);
  assert.ok(start >= 0, `${signature} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

const urlDecl = /const SHARE_URL = "[^"]+";/.exec(html);
assert.ok(urlDecl, "SHARE_URL の宣言が無い");

const jst = 9 * 3600;
const daySeconds = 86400;
// 2026-01-05（月）の JST 0時。
const day1Start = Date.UTC(2026, 0, 5) / 1000 - jst;
const day2Start = day1Start + daySeconds;

const data = {
  stops: [
    { id: "stop-a", name: "甲バス停" },
    { id: "stop-b", name: "乙バス停" },
    { id: "stop-c", name: "丙バス停" },
  ],
  trips: [],
  times: {
    // 便5：甲 10:00 → 乙 10:10 → 丙 10:25（路線2・行き先3、毎日運行）
    // 便7：甲 10:00 発の別便（路線4・行き先6、毎日運行）
    // 便9：甲 11:40 発（路線2・行き先3、2026-01-05 は運休のグループ）
    "stop-a": {
      0: [[600, 2, 3, 5], [600, 4, 6, 7]],
      1: [[700, 2, 3, 9]],
    },
    "stop-b": { 0: [[610, 2, 3, 5]] },
  },
  groups: [
    { start: "20260101", end: "20261231", mask: "1111111", add: [], rem: [] },
    { start: "20260101", end: "20261231", mask: "1111111", add: [], rem: ["20260105"] },
  ],
  routes: [],
  heads: [],
};
data.trips[5] = [[0, 600], [1, 610], [2, 625]];
data.trips[7] = [[0, 600], [2, 640]];
data.trips[9] = [[0, 700], [1, 715]];
const stopsById = new Map(data.stops.map(stop => [stop.id, stop]));
const estimate = (bus, position) => ({
  scheduled: bus.day.start + data.trips[bus.index][position][1] * 60,
  predicted: bus.day.start + data.trips[bus.index][position][1] * 60,
  delay: null, live: false,
});

const factory = new Function(
  "data", "stopsById", "estimate", "jst", "daySeconds",
  [urlDecl[0],
    sliceFunction("serviceDay(start)"),
    sliceFunction("runsOn(group, day)"),
    sliceFunction("busShareUrl(bus)"),
    sliceFunction("buildShareText(info)"),
    sliceFunction("serviceDayFromKey(key)"),
    sliceFunction("sharedBusFromLink(link, now)"),
  ].join("\n") +
  "\nreturn { busShareUrl, buildShareText, serviceDay, serviceDayFromKey, sharedBusFromLink };",
);
const { busShareUrl, buildShareText, serviceDay, serviceDayFromKey, sharedBusFromLink } =
  factory(data, stopsById, estimate, jst, daySeconds);

const day1 = serviceDay(day1Start);
assert.equal(day1.key, "20260105", "テスト用のサービス日が想定と違う");

// restoreSharedBus と同じ形にリンクをほどく。
function linkFromUrl(url) {
  const params = new URL(url).searchParams;
  return {
    stopId: params.get("stop") || undefined,
    index: Number(params.get("bus")),
    minutes: Number(params.get("time")),
    dayKey: params.get("day") || undefined,
    route: params.get("route") || undefined,
    head: params.get("head") || undefined,
  };
}

// --- 往復：乗るバス停（先頭） ---
{
  const bus = { route: 2, head: 3, index: 5, day: day1, position: 0, stopId: "stop-a" };
  const url = busShareUrl(bus);
  assert.ok(url.startsWith("https://norukuma.com/?"), "リンクの形が違う");
  const restored = sharedBusFromLink(linkFromUrl(url), day1Start + 590 * 60);
  assert.ok(restored, "往復で復元できない");
  assert.equal(restored.index, 5);
  assert.equal(restored.position, 0);
  assert.equal(restored.route, 2);
  assert.equal(restored.head, 3);
  assert.equal(restored.stopId, "stop-a");
  assert.equal(restored.day.key, "20260105");
}

// --- 往復：途中のバス停から乗る場合（position が先頭でない） ---
{
  const bus = { route: 2, head: 3, index: 5, day: day1, position: 1, stopId: "stop-b" };
  const restored = sharedBusFromLink(linkFromUrl(busShareUrl(bus)), day1Start + 605 * 60);
  assert.ok(restored, "途中のバス停からの往復で復元できない");
  assert.equal(restored.index, 5);
  assert.equal(restored.position, 1);
  assert.equal(restored.stopId, "stop-b");
}

// --- 共有文の末尾が詳細リンクになる ---
{
  const bus = { route: 2, head: 3, index: 5, day: day1, position: 0, stopId: "stop-a" };
  const url = busShareUrl(bus);
  const text = buildShareText({
    route: "F2-1", head: "五丁", live: false, url,
    nowName: null, stopsToAlight: null, stopsToBoarding: null,
    alightName: null, alightTime: null, delayMin: null,
    departName: "甲バス停", departTime: "10:00",
  });
  assert.ok(text.endsWith(`Kumamoto BusDoko ${url}`), "共有文の末尾が詳細リンクになっていない");
  assert.ok(url.includes("bus=5") && url.includes("stop=stop-a"), "リンクに便とバス停が載っていない");
}

// --- 便番号がずれていても、時刻と路線・行き先が合う候補が1つなら復元する ---
{
  const link = { stopId: "stop-a", index: 999, minutes: 600, dayKey: "20260105", route: "2", head: "3" };
  const restored = sharedBusFromLink(link, day1Start + 590 * 60);
  assert.ok(restored, "便番号ずれで復元できない");
  assert.equal(restored.index, 5);
}

// --- 候補が複数あって便番号も合わなければ決めない（落とし先に倒す） ---
{
  const link = { stopId: "stop-a", index: 999, minutes: 600, dayKey: "20260105", route: undefined, head: undefined };
  assert.equal(sharedBusFromLink(link, day1Start + 590 * 60), null, "曖昧な候補を勝手に選んでいる");
}

// --- 時刻が合わなければ見つからない ---
{
  const link = { stopId: "stop-a", index: 5, minutes: 601, dayKey: "20260105", route: "2", head: "3" };
  assert.equal(sharedBusFromLink(link, day1Start + 590 * 60), null, "無い時刻で復元している");
}

// --- その日に運行しない便は復元しない。翌日なら復元できる ---
{
  const link = { stopId: "stop-a", index: 9, minutes: 700, dayKey: "20260105", route: "2", head: "3" };
  assert.equal(sharedBusFromLink(link, day1Start + 690 * 60), null, "運休の便を復元している");
  const nextDay = { ...link, dayKey: "20260106" };
  const restored = sharedBusFromLink(nextDay, day2Start + 690 * 60);
  assert.ok(restored, "翌日の運行便を復元できない");
  assert.equal(restored.index, 9);
  assert.equal(restored.day.key, "20260106");
}

// --- 運行が終わった便は復元しない（終点到着＋1時間が境目） ---
{
  const link = { stopId: "stop-a", index: 5, minutes: 600, dayKey: "20260105", route: "2", head: "3" };
  const lastArrival = day1Start + 625 * 60;
  assert.ok(sharedBusFromLink(link, lastArrival + 3599), "終わって間もない便を落としている");
  assert.equal(sharedBusFromLink(link, lastArrival + 3601), null, "終わった便を復元している");
  // 翌日に開いたら当然見つからない。
  assert.equal(sharedBusFromLink(link, day2Start + 600 * 60), null, "前日の便を復元している");
}

// --- 知らないバス停・壊れた日付キー ---
{
  const link = { stopId: "stop-unknown", index: 5, minutes: 600, dayKey: "20260105", route: "2", head: "3" };
  assert.equal(sharedBusFromLink(link, day1Start + 590 * 60), null, "知らないバス停で復元している");
  assert.equal(serviceDayFromKey("20260105")?.key, "20260105");
  assert.equal(serviceDayFromKey("20261301"), null, "実在しない日付を採っている");
  assert.equal(serviceDayFromKey("abc"), null);
  assert.equal(serviceDayFromKey(undefined), null);
}

// --- 配線：起動時に復元が呼ばれ、共有の材料にリンクが入る ---
assert.ok(html.includes("void restoreSharedBus(params)"), "startup.js から復元が呼ばれていない");
assert.ok(sliceFunction("shareInfoFor(").includes("busShareUrl(bus)"),
  "shareInfoFor が詳細リンクを作っていない");
assert.ok(sliceFunction("buildShareText(info)").includes("info.url ?? SHARE_URL"),
  "buildShareText が詳細リンクを使っていない");
assert.ok(sliceFunction("restoreSharedBus(params)").includes("リンクのバスは見つかりませんでした"),
  "復元できない時の一言が無い");
assert.ok(sliceFunction("restoreSharedBus(params)").includes("showBus(bus)"),
  "復元したバスの詳細を開いていない");


// 降車専用の終点は発車表にない。停車列の ID と時刻の両方を照合する。
{
  const bus = { route: 2, head: 3, index: 5, day: day1, position: 0, stopId: "stop-a" };
  const { pickupShareUrl, sharedPickupFromLink } = new Function("data", "busShareUrl",
    "sharedBusFromLink", "serviceDayFromKey", [
      sliceFunction("callAllowsDrop(call)"), sliceFunction("pickupShareUrl("),
      sliceFunction("sharedPickupFromLink("), "return { pickupShareUrl, sharedPickupFromLink };",
    ].join("\n"))(data, busShareUrl, sharedBusFromLink, serviceDayFromKey);
  const url = pickupShareUrl(bus, 2);
  const params = new URL(url).searchParams;
  assert.equal(params.get("pickup"), "1");
  assert.equal(params.get("stop"), "stop-a");
  assert.equal(params.get("time"), "600");
  assert.equal(params.get("alight"), "stop-c");
  assert.equal(params.get("alightTime"), "625");
  const link = linkFromUrl(url);
  const restored = sharedPickupFromLink(link, params, day1Start + 606 * 60);
  assert.equal(restored.position, 2);
  assert.equal(restored.stopId, "stop-c");
  assert.equal(restored.scheduled, day1Start + 625 * 60);
  params.set("alightTime", "610");
  assert.equal(sharedPickupFromLink(link, params, day1Start), null);
  let opened = false;
  const panel = { prepend(message) { this.message = message; }, classList: { add() {}, remove() {}, toggle() {} } };
  const restore = new Function("stopsById", "sharedPickupFromLink", "openPickup", "panel", `
    let pickup;
    const $ = () => panel, element = (_, text) => text;
    function closePickup() {}
    function openBottomView() {}
    function ensureStopDepartures() {}
    return async ${sliceFunction("restorePickup(")}
  `)(stopsById, sharedPickupFromLink, () => { opened = true; }, panel);
  await restore(link, params);
  assert.ok(opened);
  assert.match(panel.message, /リンクのバスは見つかりませんでした/);
}

console.log("test-buslink: OK（詳細・待つココの往復と復元できない場合の案内）");
