// 通常モードの行き方案内「帰りを見る」（時刻指定つき）の単体テスト。
// 帰りの区間の組み立て（行きで降りたバス停 → 行きで乗ったバス停）、
// 時刻指定の起点の解釈、指定時刻以降の便だけが出ること、行き先の
// 付け替え（候補に付いた行き先を案内側が優先すること）、そして
// 「行きを見る」で行きの表示を復元する配線を検証する。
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

const reachStart = html.indexOf("function transferWalkMinutes");
assert.ok(reachStart >= 0, "transferWalkMinutes が無い");
const transferStart = html.indexOf("function transferOptions");
assert.ok(transferStart >= 0, "transferOptions が無い");
const routeSource = html.slice(reachStart, html.indexOf("\n}\n", transferStart) + 3);

const factory = new Function(
  "data", "stopsByName", "stopsById", "runsOn", "serviceDay", "jst", "daySeconds",
  "routeDestination", "directCard", "transferCard", "walkTransferCard",
  `const ensureTimesForStops = () => null, ensureTripsFor = () => null, routesAtStops = () => null, fullLoadFailed = false;\n${sliceFunction("distanceMeters")}\n${sliceFunction("callAllowsDrop")}\n${routeSource}\n` +
  `${sliceFunction("directAlightPosition")}\n${sliceFunction("arriveByOptions")}\n${sliceFunction("directOptions")}\n${sliceFunction("departStartAt")}\n` +
  `${sliceFunction("transferWalkOption")}\n${sliceFunction("destWalkMinutes")}\n` +
  `${sliceFunction("simpleVoiceDestinationIds")}\n${sliceFunction("simpleVoiceStopDestinationIds")}\n` +
  `async ${sliceFunction("collectRouteCards")}\n` +
  `${sliceFunction("itineraryReturnLegs")}\n${sliceFunction("itineraryReturnStartAt")}\n` +
  `${sliceFunction("itineraryReturnDestination")}\n${sliceFunction("itineraryDestinationOf")}\n` +
  "const ensureStopDepartures = () => null;" +
  "return { collectRouteCards, itineraryReturnLegs, itineraryReturnStartAt, itineraryReturnDestination, itineraryDestinationOf };",
);

const jst = 9 * 3600;
const daySeconds = 86400;
const serviceDay = start => ({ start, key: "20260101", weekday: 3 });
const runsOn = () => true;
const start = 1767193200; // 2026-01-01 00:00 JST の epoch 秒
const at = minutes => start + minutes * 60;

function makeEnv(stopList, tripList, times, routeDest = null) {
  const data = { stops: stopList, trips: tripList, times, groups: [{}], routes: [], heads: [] };
  const stopsByName = new Map();
  for (const stop of stopList) {
    if (!stopsByName.has(stop.name)) stopsByName.set(stop.name, []);
    stopsByName.get(stop.name).push(stop.id);
  }
  const stopsById = new Map(stopList.map(stop => [stop.id, stop]));
  return factory(data, stopsByName, stopsById, runsOn, serviceDay, jst, daySeconds,
    routeDest, candidate => candidate, candidate => candidate,
    (t, walk) => ({ walkFrom: t.transferName, walkMinutes: walk.walkMinutes, total: walk.total }));
}

// --- 帰りの区間：降りたバス停 → 乗ったバス停に反転する ---
{
  const env = makeEnv([], [], {});
  assert.deepEqual(
    env.itineraryReturnLegs({ kind: "direct", item: { originName: "上保田窪", arrStopName: "帯山小学校入口" } }),
    { fromName: "帯山小学校入口", toName: "上保田窪" },
    "直通は降車バス停 → 乗車バス停になる");
  assert.deepEqual(
    env.itineraryReturnLegs({ kind: "transfer", item: { originName: "出発地", arrStopName: "目的地", transferName: "乗換駅" } }),
    { fromName: "目的地", toName: "出発地" },
    "乗り換えも実際に降りたバス停から戻る");
  assert.deepEqual(
    env.itineraryReturnLegs({ kind: "walk", item: { originName: "出発地", arrStopName: "目的地", transferName: "乗換駅" } }),
    { fromName: "乗換駅", toName: "出発地" },
    "降りて歩く形は、降りた乗り換えバス停から戻る");
  assert.equal(
    env.itineraryReturnLegs({ kind: "direct", item: { originName: "同じバス停", arrStopName: "同じバス停" } }),
    null, "同じバス停で乗り降りする旅程は帰りの区間を組まない");
  assert.equal(env.itineraryReturnLegs(null), null, "旅程が無ければ組まない");
  assert.equal(
    env.itineraryReturnLegs({ kind: "direct", item: { originName: "出発地" } }),
    null, "降車バス停が無ければ組まない");
}

// --- 起点時刻：未来の指定はその時刻、過ぎた指定と未入力はいま ---
{
  const env = makeEnv([], [], {});
  const now = at(600); // 10:00
  assert.equal(env.itineraryReturnStartAt(now, "11:30"), at(690), "未来の指定時刻が起点になる");
  assert.equal(env.itineraryReturnStartAt(now, "09:00"), now, "過ぎた時刻はいまから探す");
  assert.equal(env.itineraryReturnStartAt(now, ""), now, "未入力はいまから探す");
  assert.equal(env.itineraryReturnStartAt(now, undefined), now, "入力欄が無くてもいまから探す");
}

// --- 帰りの到着側：バス停そのもの＋周辺500m、二段構え ---
{
  const stopList = [
    { id: "u", name: "上保田窪", lat: 32.8, lon: 130.7 },
    { id: "n1", name: "近くのバス停1", lat: 32.8002, lon: 130.7 },
    { id: "n2", name: "近くのバス停2", lat: 32.8004, lon: 130.7 },
    { id: "n3", name: "近くのバス停3", lat: 32.8006, lon: 130.7 },
    { id: "n4", name: "近くのバス停4", lat: 32.8008, lon: 130.7 },
    { id: "n5", name: "近くのバス停5", lat: 32.801, lon: 130.7 },
    { id: "f", name: "遠くのバス停", lat: 32.82, lon: 130.7 },
  ];
  const env = makeEnv(stopList, [], {});
  const dest = env.itineraryReturnDestination("上保田窪");
  assert.deepEqual([...dest.ids], ["u"], "まず行きで乗ったバス停そのもの");
  assert.ok(dest.wideIds.has("u") && dest.wideIds.has("n5"), "広げた側は周辺500mのバス停も含む");
  assert.ok(!dest.wideIds.has("f"), "遠くのバス停は含まない");
  assert.equal(dest.place, null, "行き先は場所ではない（降車後の徒歩は付かない）");
  assert.equal(dest.walkByName.size, 0, "徒歩の目安も持たない");
}

// --- 候補に付いた行き先が、全体の行き先より優先される ---
{
  const outbound = { place: { name: "行きの場所" } };
  const env = makeEnv([], [], {}, outbound);
  const returnDest = { place: null };
  assert.equal(env.itineraryDestinationOf({}), outbound, "行きの候補は全体の行き先を見る（従来どおり）");
  assert.equal(env.itineraryDestinationOf({ destination: returnDest }), returnDest,
    "帰りの候補は候補自身の行き先を見る");
}

// --- 帰りの探索：指定時刻以降の便だけが、反転した区間で出る ---
{
  const stopList = [
    { id: "u", name: "上保田窪", lat: 32.8, lon: 130.7 },
    { id: "o", name: "帯山小学校入口", lat: 32.81, lon: 130.71 },
  ];
  const tripList = [
    [[1, 660], [0, 675]], // 11:00発（指定時刻より前）
    [[1, 690], [0, 705]], // 11:30発
    [[1, 705], [0, 720]], // 11:45発
  ];
  const times = {
    "o": { 0: [[660, 0, 0, 0], [690, 0, 0, 1], [705, 0, 0, 2]] },
    "u": {},
  };
  const env = makeEnv(stopList, tripList, times);
  const dest = env.itineraryReturnDestination("上保田窪");
  // 翌日分の便も候補に混ざるのが行き方検索の従来の挙動なので、
  // ここでは当日の便だけを見る。
  const sameDay = cards => cards.filter(card => card.dep < at(1440));
  const cards = sameDay(await env.collectRouteCards("帯山小学校入口", dest.ids,
    at(690), null, {}, dest, () => true));
  assert.equal(cards.length, 2, "11:30以降の便だけが出る（11:00発は出ない）");
  assert.equal(cards[0].dep, at(690), "先頭は指定時刻ちょうどの便");
  assert.equal(cards[0].node.originName, "帯山小学校入口", "帰りは降りたバス停から出る");
  assert.equal(cards[0].node.arrStopName, "上保田窪", "帰りは乗ったバス停に着く");
  assert.equal(cards[0].node.destination, dest, "候補には帰り側の行き先が付く");
  const earlier = sameDay(await env.collectRouteCards("帯山小学校入口", dest.ids,
    at(655), null, {}, dest, () => true));
  assert.equal(earlier.length, 3, "起点を早めれば前の便も出る");
}

// --- 配線：案内を開く時に帰りの表示を戻し、復元は控えから行う ---
{
  const showItinerary = sliceFunction("showItinerary");
  assert.ok(showItinerary.includes("resetItineraryReturn();"),
    "案内を開く時に帰りの表示を初期状態に戻す");
  assert.ok(showItinerary.includes("itineraryDestinationOf(item)"),
    "案内の行き先表示は候補に付いた行き先を優先する");
  const close = sliceFunction("closeItineraryReturn");
  assert.ok(close.includes("view.title"), "「行きを見る」は行きのタイトルを控えから戻す");
  assert.ok(close.includes("view.fareHidden"), "運賃の出し分けも控えから戻す（作り直さない）");
  assert.ok(html.includes('$("itinerary-return-open")?.addEventListener("click", openItineraryReturn);'),
    "入口ボタンの配線がある");
  assert.ok(html.includes('$("itinerary-return-back")?.addEventListener("click", closeItineraryReturn);'),
    "「行きを見る」の配線がある");
  assert.ok(html.includes("searchItineraryReturn("), "探すボタンの配線がある");
  const openCount = (pageHtml.match(/id="itinerary-return-open"/g) ?? []).length;
  assert.equal(openCount, 1, "入口ボタンは案内に1つだけ");
  assert.match(pageHtml, /id="itinerary-return-open"[^>]*>帰りを見る</,
    "入口は「帰りを見る」ボタン");
}

console.log("test-itinreturn: ok");
