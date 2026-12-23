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

// 詳細画面の旗ボタンと案内文は、終点で降車できる時だけ一緒に出す。
const renderAlarm = new Function("$", "element", "callAllowsDrop", `
  const activeBus = { index: 0 }, alightAlarm = null;
  const data = { trips: [[[]]] };
  function hideTomarimasu() {}
  ${sliceFunction("renderAlightAlarm")}
  renderAlightAlarm(null, -1);
`);
for (const allowed of [false, true]) {
  const icons = [], notes = [];
  const nodes = {
    "alight-row": { replaceChildren() {}, append: node => notes.push(node.textContent) },
    "alight-banner": {},
    "detail-icons": { append: node => icons.push(node.id) },
  };
  renderAlarm(id => nodes[id], (tag, textContent) => ({
    textContent, classList: { add() {} }, setAttribute() {}, addEventListener() {},
  }), () => allowed);
  assert.deepEqual(icons, allowed ? ["alight-set-icon"] : []);
  assert.equal(notes.length, 0); // 説明文は出さない（2026-12-21 削除）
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
const URL_LINE = "Kumamoto BusDoko https://norukuma.com";

function check(info, expectedLines, label) {
  const text = buildShareText({ ...base, ...info });
  assert.equal(text, [...expectedLines, URL_LINE].join("\n"), label);
  assert.ok(!/NaN|undefined|null/.test(text), `${label}: 壊れた文字列が混ざっていない`);
}

// 現在地が不明な便で、秒単位の運行情報から共有文までを確認する。
const liveInfo = new Function("delay", "target", `
  const data = { trips: [[[0]]], routes: ["H1-1/W1-1"], heads: ["小峯営業所"], stops: [{ name: "水道町" }] };
  const currentTrip = () => ({ trip: {} }), eventPosition = () => -1;
  const alightTargetOf = () => target, busShareUrl = () => null;
  const estimate = () => ({ delay }), timeText = () => "18:42";
  ${sliceFunction("shareInfoFor")}
  return shareInfoFor({ index: 0, position: 0, route: 0, head: 0 });
`);
const heading = "H1-1/W1-1 小峯営業所行きのバス";
for (const seconds of [-59, 0, 59]) {
  check(liveInfo(seconds, -1), [heading, "定刻通りです。"], `時刻差${seconds}秒`);
}
check(liveInfo(null, -1), [heading, "運行情報が届いています。"], "遅れ不明は定刻と断定しない");
check(liveInfo(60, -1), [heading, "1分ほど遅れています。"], "遅れの境界");
check(liveInfo(-60, -1), [heading, "定刻より1分早いです。"], "早発の境界");
check(liveInfo(-90, 0), [heading, "「水道町」に18:42ごろ着きます（2分早い）。"], "早着は四捨五入");
check(liveInfo(-59, 0), [heading, "「水道町」に18:42ごろ着きます。"], "到着見込みに定刻の文を足さない");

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
// 進むこと。共通の流れ（shareTextOrCopy）の中での並びで確認する。
// 「家族に送る」はこの共通の流れに文章を渡すだけになっていること。
{
  const shareSource = sliceFunction("shareTextOrCopy");
  const abortAt = shareSource.indexOf('error?.name === "AbortError"');
  assert.ok(abortAt >= 0, "共有の失敗でキャンセルとそれ以外を分けていない");
  const copyAt = shareSource.indexOf("navigator.clipboard.writeText", abortAt);
  assert.ok(copyAt > abortAt, "キャンセル以外の失敗の後にコピーへ進む流れがない");
  assert.ok(sliceFunction("shareBusStatus").includes("shareTextOrCopy("),
    "「家族に送る」が共通の共有の流れを使っていない");
}

// --- 行き方案内の「旅程を送る」共有文章（buildItineraryShareText） ---
// 材料は案内の手順（itineraryGuideSteps）そのもの。直通・乗り換え・
// 降りて歩くの各形で、到着時刻と目的地が文章に入ることを固定する。
const itinUrlDecl = /const ITINERARY_SHARE_URL = "[^"]+";/.exec(html);
assert.ok(itinUrlDecl, "ITINERARY_SHARE_URL の宣言が無い");
const itinClock = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const cautionDecl = /const TRANSFER_CAUTION_MARGIN_MINUTES = \d+;/.exec(html);
assert.ok(cautionDecl, "TRANSFER_CAUTION_MARGIN_MINUTES の宣言が無い");
const itinFactory = new Function(
  "data", "routeDestination", "timeText", "jst", "daySeconds",
  [itinUrlDecl[0], sliceFunction("routeLineLabel"), sliceFunction("durationText"),
    sliceFunction("dayPrefixOf"), sliceFunction("dayPrefixSequence"), sliceFunction("placeShortLabel"),
    cautionDecl[0], sliceFunction("transferTimeText"), sliceFunction("transferMarginMinutes"), sliceFunction("transferCautionText"),
    sliceFunction("itineraryGuideSteps"), sliceFunction("itineraryDestinationOf"),
    sliceFunction("buildItineraryShareText")].join("\n") +
  "\nreturn { buildItineraryShareText };",
);
const itinData = {
  routes: ["H1-1：桜町バスターミナル", "C1-2：菊池プラザ"],
  heads: ["桜町バスターミナル", "菊池プラザ"],
};
const itinDestination = { place: null };
const { buildItineraryShareText } = itinFactory(
  itinData, itinDestination, seconds => itinClock.format(seconds * 1000), 9 * 3600, 86400);
const ITIN_URL_LINE = "Kumamoto BusDoko https://norukuma.com";
const day1 = 1767193200; // 2026-01-01 00:00 JST
const at = (h, m) => day1 + (h * 60 + m) * 60;

function checkItin(kind, item, walk, place, expectedLines, label) {
  itinDestination.place = place;
  const text = buildItineraryShareText(kind, item, walk, at(21, 0));
  assert.equal(text, [...expectedLines, ITIN_URL_LINE].join("\n"), label);
  assert.ok(!/NaN|undefined|null/.test(text), `${label}: 壊れた文字列が混ざっていない`);
}

// 乗り換え＋徒歩締め（実例：上保田窪 → 菊南病院、通町筋で乗り換え）。
checkItin("transfer", {
  originName: "上保田窪", dep1: at(21, 58), route1: 0, head1: 0, index1: 7,
  transferName: "通町筋", transferIds: ["x"], arrTransfer: at(22, 14),
  transferPfFrom: "", transferPfTo: "",
  dep2: at(23, 4), route2: 1, head2: 1, index2: 9, wait: 50 * 60,
  destArrival: at(23, 25), arrStopName: "須屋西",
  transferWalkMinutes: 1, walkDestMinutes: 3,
}, null, { name: "菊南病院" }, [
  "上保田窪 → 菊南病院 の行き方",
  "21:58 上保田窪 発（H1-1 ／ 桜町バスターミナル行き）",
  "22:14 通町筋 着",
  "通町筋で乗り換え 乗換50分（徒歩1分、余裕49分）",
  "23:04 通町筋 発（C1-2 ／ 菊池プラザ行き）",
  "23:25 須屋西 着",
  "須屋西から徒歩 約3分",
  "23:28 菊南病院 着",
  "所要 約1時間30分・乗り換え1回",
], "乗り換え＋徒歩締めは到着時刻と目的地で締める");

// 直通＋徒歩締め（行き先は場所）。
checkItin("direct", {
  originName: "上保田窪", dep: at(19, 57), arr: at(20, 21), route: 0, head: 0, index: 5,
  arrStopName: "桜町バスターミナル", walkDestMinutes: 4,
}, null, { name: "桜の馬場城彩苑" }, [
  "上保田窪 → 桜の馬場城彩苑 の行き方",
  "19:57 上保田窪 発（H1-1 ／ 桜町バスターミナル行き）",
  "20:21 桜町バスターミナル 着",
  "桜町バスターミナルから徒歩 約4分",
  "20:25 桜の馬場城彩苑 着",
  "所要 約28分",
], "直通＋徒歩締めは場所への到着まで書く");

// 直通・徒歩なし（行き先はバス停そのもの）。
checkItin("direct", {
  originName: "上保田窪", dep: at(19, 57), arr: at(20, 21), route: 0, head: 0, index: 5,
  arrStopName: "水道町",
}, null, null, [
  "上保田窪 → 水道町 の行き方",
  "19:57 上保田窪 発（H1-1 ／ 桜町バスターミナル行き）",
  "20:21 水道町 着",
  "所要 約24分",
], "徒歩が無ければ降車バス停が到着になる");

// 降りて歩く形（乗り換え地点から目的地まで徒歩）。
checkItin("walk", {
  originName: "上保田窪", dep1: at(21, 58), route1: 0, head1: 0, index1: 7,
  transferName: "須屋西", transferIds: ["y"],
}, { arr1: at(22, 20), total: at(22, 23), walkMinutes: 3, distance: 240 },
{ name: "菊南病院" }, [
  "上保田窪 → 行き先 の行き方",
  "21:58 上保田窪 発（H1-1 ／ 桜町バスターミナル行き）",
  "22:20 須屋西で降りる",
  "行き先まで徒歩 約3分（約240m）",
  "22:23 行き先 着",
  "所要 約25分",
], "降りて歩く形も目的地への到着で締める");

// 配線：案内と全体の時刻表の両方のボタンが、同じ shareItinerary を呼ぶ。
assert.ok(html.includes('$("share-itinerary")?.addEventListener("click", shareItinerary)'),
  "案内の共有ボタンの配線が無い");
assert.ok(html.includes('$("share-itin-detail")?.addEventListener("click", shareItinerary)'),
  "全体の時刻表の共有ボタンの配線が無い");
assert.ok(sliceFunction("shareItinerary").includes("buildItineraryShareText("),
  "shareItinerary が旅程の共有文章を組み立てていない");
assert.ok(sliceFunction("shareItinerary").includes("shareTextOrCopy("),
  "shareItinerary が共通の共有の流れを使っていない");

console.log("test-share: OK（共有文章 17 パターン＋旅程の共有文章 4 パターン）");
