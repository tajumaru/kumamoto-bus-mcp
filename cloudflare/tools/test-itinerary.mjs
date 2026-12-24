// public/index.html の旅程案内（選んだ旅程の手順組み立て）の単体テスト。
// インライン script から対象関数だけを切り出し、合成データで
// 直通・乗り換え1回・降りて歩く の3形について、手順の並びと文言、
// バス区間（詳細画面へ渡す leg）の内容を検証する。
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

// itineraryGuideSteps が使う乗り換え注意の判定（departures.js 側）も
// 一緒に切り出す。
function cautionParts() {
  const decl = /const TRANSFER_CAUTION_MARGIN_MINUTES = \d+;/.exec(html);
  assert.ok(decl, "TRANSFER_CAUTION_MARGIN_MINUTES が無い");
  return `${decl[0]}\n${sliceFunction("transferTimeText")}\n${sliceFunction("transferMarginMinutes")}\n${sliceFunction("transferCautionText")}\n`;
}

const factory = new Function(
  "data",
  `${sliceFunction("routeLineLabel")}\n${cautionParts()}${sliceFunction("itineraryGuideSteps")}\n` +
  "return { itineraryGuideSteps };",
);

const data = {
  routes: ["H1-1：九品寺・水前寺", "G1-4：県庁・水道町"],
  heads: ["桜町バスターミナル", "小峯営業所"],
};
const { itineraryGuideSteps } = factory(data);
const now = 1767225600; // 2026-01-01 09:00 JST 相当のダミー

function assertClean(steps) {
  for (const step of steps) {
    for (const text of [step.head, step.sub]) {
      assert.ok(!/NaN|undefined|null/.test(text), `壊れた文字列が混入: ${text}`);
    }
  }
}

// --- 直通：乗る → 降りる → 降りてから徒歩 → 行き先 着 ---
{
  const item = {
    originName: "上保田窪", dep: 1000, arr: 1900, route: 0, head: 0, index: 5,
    arrStopName: "水道町", walkDestMinutes: 4,
  };
  const steps = itineraryGuideSteps("direct", item, null, now);
  assert.equal(steps.length, 4);
  assert.equal(steps[0].time, 1000);
  assert.equal(steps[0].head, "上保田窪 発");
  assert.match(steps[0].sub, /桜町バスターミナル行き に乗ります/);
  assert.deepEqual(steps[0].leg,
    { index: 5, boardName: "上保田窪", boardTime: 1000, route: 0, head: 0 });
  assert.equal(steps[1].head, "水道町 着");
  assert.equal(steps[1].sub, "ここで降ります");
  assert.equal(steps[1].leg, null);
  // 運賃の目安を引くため、降りる行は降車停名を持つ。
  assert.equal(steps[1].alightName, "水道町");
  assert.equal(steps[0].alightName, undefined);
  assert.equal(steps[2].head, "行き先まで歩く");
  assert.match(steps[2].sub, /水道町から徒歩 約4分/);
  // 案内はバス停で終わらず、目的地への到着で締める。到着時刻は
  // 降車時刻＋徒歩分（A0）。
  assert.equal(steps[3].head, "行き先 着");
  assert.equal(steps[3].sub, "到着です");
  assert.equal(steps[3].time, 1900 + 4 * 60);
  // タイムライン表示の材料：乗降は点のある行、最後の徒歩は点の無い行で、
  // 降りる行から徒歩の行への区間は "walk"。
  assert.equal(steps[0].stop, true);
  assert.equal(steps[0].link, "bus");
  assert.equal(steps[1].stop, true);
  assert.equal(steps[1].link, "walk");
  assert.equal(steps[2].stop, false);
  assert.equal(steps[2].divider, "walk");
  assert.equal(steps[2].link, "walk");
  assert.equal(steps[3].stop, true);
  assert.equal(steps[3].link, null);
  // 徒歩の行にだけ歩く人のマークが付く（walk フラグ）。バスの行や
  // 到着の行には付かない。
  assert.equal(steps[2].walk, true);
  assert.equal(steps[0].walk, undefined);
  assert.equal(steps[1].walk, undefined);
  assert.equal(steps[3].walk, undefined);
  assertClean(steps);
}

// --- 乗り換え1回：乗る → 降りる → 乗り換え → 乗る → 降りる ---
{
  const item = {
    originName: "上保田窪", dep1: 1000, route1: 0, head1: 1, index1: 7,
    transferName: "日赤病院前", transferIds: ["x"], arrTransfer: 1500,
    transferPfFrom: "", transferPfTo: "2",
    dep2: 1560, route2: 1, head2: 0, index2: 9, wait: 60,
    destArrival: 2100, arrStopName: "鶴田病院・鶴翔苑",
    transferWalkMinutes: 0,
  };
  const steps = itineraryGuideSteps("transfer", item, null, now);
  assert.equal(steps.length, 5);
  assert.equal(steps[0].head, "上保田窪 発");
  assert.equal(steps[0].leg.index, 7);
  assert.equal(steps[1].head, "日赤病院前 着");
  assert.equal(steps[1].sub, "ここで降ります");
  assert.equal(steps[1].alightName, "日赤病院前");
  assert.equal(steps[4].alightName, "鶴田病院・鶴翔苑");
  assert.equal(steps[2].head, "日赤病院前で乗り換え");
  assert.equal(steps[2].sub, "乗換1分（徒歩0分、余裕1分）");
  // 乗り換え先で乗るのりば番号も発車行に出す（一覧のカードと同じ情報。
  // 監査第6弾・B1）。
  assert.equal(steps[3].head, "日赤病院前 発（2のりば）");
  assert.deepEqual(steps[3].leg,
    { index: 9, boardName: "日赤病院前", boardTime: 1560, route: 1, head: 0 });
  assert.equal(steps[4].head, "鶴田病院・鶴翔苑 着");
  assert.equal(steps[4].time, 2100);
  // 乗り換えでは、降りる行から乗り換え行への区間が "break"（線を切る）で、
  // 乗り換え行自体は点の無い "break" 行。
  assert.equal(steps[1].link, "break");
  assert.equal(steps[2].stop, false);
  assert.equal(steps[2].divider, "break");
  assert.equal(steps[3].stop, true);
  assert.equal(steps[4].link, null);
  assertClean(steps);
}

// --- 乗り換え1回＋降りてから徒歩：最後は行き先 着で締める ---
{
  const item = {
    originName: "上保田窪", dep1: 1000, route1: 0, head1: 1, index1: 7,
    transferName: "日赤病院前", transferIds: ["x"], arrTransfer: 1500,
    transferPfFrom: "", transferPfTo: "2",
    dep2: 1560, route2: 1, head2: 0, index2: 9, wait: 60,
    destArrival: 2100, arrStopName: "鶴田病院・鶴翔苑",
    transferWalkMinutes: 0, walkDestMinutes: 7,
  };
  const steps = itineraryGuideSteps("transfer", item, null, now);
  assert.equal(steps.length, 7);
  assert.equal(steps[4].head, "鶴田病院・鶴翔苑 着");
  assert.equal(steps[4].link, "walk");
  assert.equal(steps[5].head, "行き先まで歩く");
  assert.match(steps[5].sub, /鶴田病院・鶴翔苑から徒歩 約7分/);
  assert.equal(steps[5].walk, true, "乗り換え後の徒歩の行にマークが付いていない");
  assert.equal(steps[6].head, "行き先 着");
  assert.equal(steps[6].time, 2100 + 7 * 60);
  assertClean(steps);
}

// --- 降りて歩く：乗る → 降りる＋徒歩 → 行き先 着 ---
{
  const item = {
    originName: "上保田窪", dep1: 1000, route1: 0, head1: 1, index1: 7,
    transferName: "九品寺交差点", transferIds: ["y"],
  };
  const walk = { arr1: 1700, total: 2300, walkMinutes: 10, distance: 783 };
  const steps = itineraryGuideSteps("walk", item, walk, now);
  assert.equal(steps.length, 3);
  assert.equal(steps[0].leg.index, 7);
  assert.equal(steps[1].head, "九品寺交差点で降りる");
  assert.equal(steps[1].alightName, "九品寺交差点");
  assert.match(steps[1].sub, /徒歩 約10分（約783m）/);
  assert.equal(steps[2].head, "行き先 着");
  assert.equal(steps[2].time, 2300);
  // 降りる行から行き先の行への区間は徒歩なので "walk"（点線になる）。
  assert.equal(steps[1].stop, true);
  assert.equal(steps[1].link, "walk");
  assert.equal(steps[2].stop, true);
  // 「降りて歩く」形でも、徒歩を担う降車の行にマークが付く。
  assert.equal(steps[1].walk, true);
  assert.equal(steps[0].walk, undefined);
  assert.equal(steps[2].walk, undefined);
  assertClean(steps);
}

// --- 出発バス停まで歩く場合は先頭に徒歩の手順が付く ---
{
  const item = {
    originName: "上保田窪", dep: 1000, arr: 1900, route: 0, head: 0, index: 5,
    arrStopName: "水道町", walkOriginMinutes: 6,
  };
  const steps = itineraryGuideSteps("direct", item, null, now);
  assert.equal(steps.length, 3);
  assert.equal(steps[0].head, "上保田窪まで歩く");
  assert.match(steps[0].sub, /徒歩 約6分/);
  assert.equal(steps[1].leg.index, 5);
  // 先頭の徒歩は点の無い "walk" 行で、乗る行への区間も "walk"。
  assert.equal(steps[0].stop, false);
  assert.equal(steps[0].divider, "walk");
  assert.equal(steps[0].link, "walk");
  // 出発側の徒歩にもマークが付く。
  assert.equal(steps[0].walk, true);
  assertClean(steps);
}

// --- 案内から詳細へ渡す便の復元（itineraryLegBus）：同じバス停を
// 2度通る便では、選んだ発車の方の停車位置を返す（監査第6弾・A2） ---
{
  const start = 1767193200; // 2026-01-01 00:00 JST
  const loopData = {
    stops: [
      { id: "a", name: "A" }, { id: "b", name: "B" }, { id: "c", name: "C" },
    ],
    // 便0は A を 8:00 と 8:30 の2度通る（ループ便の合成データ）。
    trips: [[[0, 480], [1, 500], [0, 510], [2, 530]]],
    times: { a: { 0: [[480, 0, 0, 0], [510, 0, 0, 0]] } },
    groups: [{ start: "20260101", end: "20261231", mask: "1111111", add: [], rem: [] }],
    routes: [], heads: [],
  };
  const legFactory = new Function(
    "data", "stopsByName", "estimate", "jst", "daySeconds",
    `${sliceFunction("serviceDay")}\n${sliceFunction("runsOn")}\n${sliceFunction("itineraryLegBus")}\n` +
    "return { itineraryLegBus };",
  );
  const env = legFactory(loopData, new Map([["A", ["a"]]]), () => ({}), 9 * 3600, 86400);
  const second = env.itineraryLegBus(
    { index: 0, boardName: "A", boardTime: start + 510 * 60, route: 0, head: 0 });
  assert.ok(second, "8:30発の区間が復元できる");
  assert.equal(second.position, 2, "2度目の停車位置を返す（1度目にずれない）");
  assert.equal(second.day.start, start, "運行日は当日の0時起点");
  assert.equal(second.stopId, "a");
  const first = env.itineraryLegBus(
    { index: 0, boardName: "A", boardTime: start + 480 * 60, route: 0, head: 0 });
  assert.equal(first.position, 0, "8:00発は1度目の停車位置");
}

// --- 全体の時刻表（itineraryDetailPlan）：案内の区間を、乗り換え
// 込みで1本につながった経由の並びに展開する。区間は乗車から降車
// までで止まり、便の終点までは伸ばさない ---
{
  const start = 1767193200; // 2026-01-01 00:00 JST
  const planData = {
    stops: [
      { id: "a", name: "上保田窪" }, { id: "b", name: "中間" },
      { id: "c", name: "味噌天神（電車通り）" }, { id: "d", name: "高速中間" },
      { id: "e", name: "筑紫野（福岡線）" }, { id: "f", name: "終点X" },
    ],
    trips: [
      // 1本目：上保田窪 6:56 → 中間 → 味噌天神 7:04 → 終点X
      [[0, 416], [1, 420], [2, 424], [5, 430]],
      // 2本目：味噌天神 7:17 → 高速中間 → 筑紫野 8:50 → 終点X
      [[2, 437], [3, 480], [4, 530], [5, 540]],
    ],
    times: { a: { 0: [[416, 0, 0, 0]] }, c: { 0: [[437, 1, 1, 1]] } },
    groups: [{ start: "20260101", end: "20261231", mask: "1111111", add: [], rem: [] }],
    routes: ["H1-1：長嶺団地", "産交：福岡空港"],
    heads: ["長嶺団地", "福岡空港国際線ターミナル"],
  };
  const planFactory = new Function(
    "data", "stopsByName", "estimate", "jst", "daySeconds",
    `${sliceFunction("routeLineLabel")}\n${sliceFunction("serviceDay")}\n${sliceFunction("runsOn")}\n` +
    `${cautionParts()}${sliceFunction("itineraryGuideSteps")}\n${sliceFunction("itineraryLegBus")}\n${sliceFunction("itineraryDetailPlan")}\n` +
    "return { itineraryDetailPlan };",
  );
  const env = planFactory(planData,
    new Map([["上保田窪", ["a"]], ["味噌天神（電車通り）", ["c"]]]),
    () => ({}), 9 * 3600, 86400);
  const item = {
    originName: "上保田窪", dep1: start + 416 * 60, route1: 0, head1: 0, index1: 0,
    transferName: "味噌天神（電車通り）", transferIds: ["c"], arrTransfer: start + 424 * 60,
    transferPfFrom: "", transferPfTo: "",
    dep2: start + 437 * 60, route2: 1, head2: 1, index2: 1, wait: 13 * 60,
    destArrival: start + 530 * 60, arrStopName: "筑紫野（福岡線）",
    transferWalkMinutes: 1,
  };
  const plan = env.itineraryDetailPlan("transfer", item, null);
  assert.deepEqual(plan.rows.map(row => row.row),
    ["board", "stop", "alight", "divider", "board", "stop", "alight"],
    "乗り換え込みで、乗車→経由→降車→区切り→乗車→経由→降車 の順に並ぶ");
  assert.equal(plan.rows[0].title, "上保田窪 発");
  assert.equal(plan.rows[0].time, start + 416 * 60);
  assert.equal(plan.rows[1].title, "中間");
  assert.equal(plan.rows[1].time, start + 420 * 60);
  assert.equal(plan.rows[2].title, "味噌天神（電車通り） 着");
  assert.equal(plan.rows[2].time, start + 424 * 60);
  assert.equal(plan.rows[2].link, "break", "降車行から乗り換えへの区間は線を切る");
  assert.equal(plan.rows[3].divider, "break");
  assert.match(plan.rows[3].sub, /乗換13分（徒歩1分、余裕12分）/);
  assert.equal(plan.rows[4].title, "味噌天神（電車通り） 発");
  assert.equal(plan.rows[4].time, start + 437 * 60);
  assert.equal(plan.rows[5].title, "高速中間");
  assert.equal(plan.rows[6].title, "筑紫野（福岡線） 着");
  assert.equal(plan.rows[6].time, start + 530 * 60);
  assert.ok(!plan.rows.some(row => row.title.includes("終点X")),
    "区間は降りるバス停で止まり、便の終点までは並べない");
  assert.equal(plan.legs.length, 2, "運賃用に2区間とも復元できている");
  assert.equal(plan.legs[0].alightName, "味噌天神（電車通り）");
  assert.equal(plan.legs[1].alightName, "筑紫野（福岡線）");

  // 直通：区間は1つだけで、区切り行は入らない。
  const direct = env.itineraryDetailPlan("direct", {
    originName: "上保田窪", dep: start + 416 * 60, arr: start + 424 * 60,
    route: 0, head: 0, index: 0, arrStopName: "味噌天神（電車通り）",
  }, null);
  assert.deepEqual(direct.rows.map(row => row.row), ["board", "stop", "alight"]);
  assert.equal(direct.legs.length, 1);

  // 直通＋降りてから徒歩：全体の時刻表でも、徒歩の区切り行には
  // 歩く人のマークが伝わり、それ以外の行には付かない。
  const directWalk = env.itineraryDetailPlan("direct", {
    originName: "上保田窪", dep: start + 416 * 60, arr: start + 424 * 60,
    route: 0, head: 0, index: 0, arrStopName: "味噌天神（電車通り）",
    walkDestMinutes: 5,
  }, null);
  const walkDivider = directWalk.rows.find(row => row.row === "divider");
  assert.equal(walkDivider?.divider, "walk");
  assert.equal(walkDivider?.walk, true, "全体の時刻表の徒歩行にマークが伝わっていない");
  assert.ok(!directWalk.rows.filter(row => row.row !== "divider").some(row => row.walk),
    "徒歩でない行にマークが付いている");
}

// --- 全体の時刻表の配線：案内の区間からは単独詳細ではなく全体の
// 時刻表を開き、戻るボタンで案内へ戻る ---
assert.ok(html.includes("function showItineraryDetail()"), "showItineraryDetail が無い");
assert.ok(html.includes("const open = () => showItineraryDetail();"),
  "案内の区間のタップが全体の時刻表を開いていない");
assert.ok(!html.includes("openItineraryLeg"), "単独詳細へ渡す openItineraryLeg が残っている");
assert.ok(html.includes('$("itin-detail-back")?.addEventListener("click", closeItineraryDetail)'),
  "全体の時刻表から案内へ戻る配線が無い");

// --- A3 の配線：案内の「今ここ」は運行情報の更新で書き換わり、
// 案内の便は取得対象に残る ---
assert.ok(html.includes("function refreshItineraryLive()"), "refreshItineraryLive が無い");
assert.ok(html.includes("refreshItineraryLive();"), "renderRealtime から refreshItineraryLive を呼んでいない");
assert.ok(html.includes("itineraryLiveTripIndex !== null"), "案内の便を取得対象に残す処理が無い");

// --- 所要時間の文言：60分未満は分、60分からは時間に繰り上げる ---
{
  const durationFactory = new Function(`${sliceFunction("durationText")}\nreturn { durationText };`);
  const { durationText } = durationFactory();
  assert.equal(durationText(59), "約59分", "59分は分のまま");
  assert.equal(durationText(60), "約1時間", "60分ちょうどは1時間");
  assert.equal(durationText(61), "約1時間1分", "61分は1時間1分");
  assert.equal(durationText(120), "約2時間", "120分は2時間ちょうど");
  assert.equal(durationText(125), "約2時間5分", "125分は2時間5分");
  assert.equal(durationText(152), "約2時間32分", "152分は2時間32分");
  assert.equal(durationText(1), "約1分", "最小は約1分");
  assert.ok(!html.includes("所要 約${"), "所要の旧い分だけの整形が残っている");
}

// --- 歩くマークの配線：案内と全体の時刻表の両方が、点の代わりに
// 歩く人のピクトグラム（インラインSVG）を出す。色づけは style.css の
// .tl-walk が担い、区切り行では通常の点が隠れる所でもマークは見せる ---
assert.ok(html.includes("const WALK_ICON_SVG"), "歩く人のピクトグラムが無い");
assert.ok(html.includes('walk ? "tl-dot tl-walk" : tram ? "tl-dot tl-tram" : "tl-dot"'), "点とマークの出し分けが配線されていない");
assert.ok(html.includes("li.append(timelineDot(step.walk, !!step.leg?.tram));"), "案内が歩くマークを使っていない");
assert.ok(html.includes("li.append(timelineDot(row.walk, row.tram));"), "全体の時刻表が歩くマークを使っていない");
const styleCss = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
assert.ok(styleCss.includes(".tl-dot.tl-walk"), "style.css に歩くマークのスタイルが無い");
assert.ok(styleCss.includes("li.itin-divider .tl-dot.tl-walk"),
  "区切り行でも歩くマークを見せる上書きが無い");

// --- 市電マークの配線：市電に乗る行だけ、点の代わりに市電の
// ピクトグラム（インラインSVG）を出す。バスの行には付けない ---
assert.ok(html.includes("const TRAM_ICON_SVG"), "市電のピクトグラムが無い");
assert.ok(html.includes("tram: !!step.leg.tram"), "全体の時刻表の乗車行に市電の印が渡っていない");
assert.ok(styleCss.includes(".tl-dot.tl-tram"), "style.css に市電マークのスタイルが無い");
assert.ok(styleCss.includes("li.boarding .tl-dot.tl-tram"),
  "乗車行の塗り点を市電マークで打ち消す上書きが無い");

console.log("test-itinerary: OK（直通・乗り換え・降りて歩く・徒歩つき直通の手順を検証）");
