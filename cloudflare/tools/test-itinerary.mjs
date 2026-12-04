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

const factory = new Function(
  "data",
  `${sliceFunction("routeLineLabel")}\n${sliceFunction("itineraryGuideSteps")}\n` +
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

// --- 直通：乗る → 降りる → 降りてから徒歩 ---
{
  const item = {
    originName: "上保田窪", dep: 1000, arr: 1900, route: 0, head: 0, index: 5,
    arrStopName: "水道町", walkDestMinutes: 4,
  };
  const steps = itineraryGuideSteps("direct", item, null, now);
  assert.equal(steps.length, 3);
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
  // タイムライン表示の材料：乗降は点のある行、最後の徒歩は点の無い行で、
  // 降りる行から徒歩の行への区間は "walk"。
  assert.equal(steps[0].stop, true);
  assert.equal(steps[0].link, "bus");
  assert.equal(steps[1].stop, true);
  assert.equal(steps[1].link, "walk");
  assert.equal(steps[2].stop, false);
  assert.equal(steps[2].divider, "walk");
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
  assert.equal(steps[2].sub, "待ち約1分");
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

// --- A3 の配線：案内の「今ここ」は運行情報の更新で書き換わり、
// 案内の便は取得対象に残る ---
assert.ok(html.includes("function refreshItineraryLive()"), "refreshItineraryLive が無い");
assert.ok(html.includes("refreshItineraryLive();"), "renderRealtime から refreshItineraryLive を呼んでいない");
assert.ok(html.includes("itineraryLiveTripIndex !== null"), "案内の便を取得対象に残す処理が無い");

console.log("test-itinerary: OK（直通・乗り換え・降りて歩く・徒歩つき直通の手順を検証）");
