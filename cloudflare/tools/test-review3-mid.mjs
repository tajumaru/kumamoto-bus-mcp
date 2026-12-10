// public/index.html の Codex レビュー第3弾「中」6件（#4・#6・#8・#9）
// の回帰テスト。ブラウザ向けのインライン script から対象関数だけを
// 切り出し、合成データで検証する（#5 は test-chunks、#7 は
// test-route 側で検証）。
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

// --- #4：対応表は時刻表の版が一致する時だけ採用する ---
{
  const factory = new Function("data", `
    let tripMap = [], routeMap = [];
    ${sliceFunction("adoptTripMap")}
    ${sliceFunction("adoptRouteMap")}
    return { adoptTripMap, adoptRouteMap, maps: () => ({ tripMap, routeMap }) };`);
  const env = factory({ version: "v2", tripCount: 3, trips: [0, 0, 0], routes: ["r0", "r1"] });
  // 版付きで一致 → 採用。
  assert.equal(env.adoptTripMap({ version: "v2", entries: ["a", "b"] }), true);
  assert.deepEqual(env.maps().tripMap, ["a", "b"]);
  // 版が違う → 採用しない（別便の運行情報を当ててしまうため）。
  assert.equal(env.adoptTripMap({ version: "v1", entries: ["x"] }), false);
  assert.deepEqual(env.maps().tripMap, ["a", "b"], "版ずれの対応表で置き換えない");
  // 版なし（旧形式）は件数が合う時だけ採用。
  assert.equal(env.adoptTripMap(["p", "q", "r"]), true);
  assert.equal(env.adoptTripMap(["p", "q"]), false);
  // 壊れた形は採用しない。
  assert.equal(env.adoptTripMap(null), false);
  assert.equal(env.adoptTripMap({ version: "v2" }), false);
  // route-map も同じ。
  assert.equal(env.adoptRouteMap({ version: "v2", entries: ["m"] }), true);
  assert.equal(env.adoptRouteMap({ version: "v9", entries: ["m"] }), false);
  assert.equal(env.adoptRouteMap(["m", "n"]), true);
  assert.equal(env.adoptRouteMap(["m"]), false);
}

// --- #6：起動時に採用するデータの形の確認 ---
{
  const factory = new Function(`
    ${sliceFunction("validLiteData")}
    ${sliceFunction("validFullData")}
    return { validLiteData, validFullData };`);
  const { validLiteData, validFullData } = factory();
  const lite = { stops: [], routes: [], heads: [], groups: [], version: "v" };
  const full = { ...lite, trips: [], times: {} };
  assert.equal(validLiteData(lite), true);
  assert.equal(validLiteData({}), false, "空データは lite として採用しない");
  assert.equal(validLiteData(null), false);
  assert.equal(validLiteData({ ...lite, version: "" }), false);
  assert.equal(validLiteData({ ...lite, stops: {} }), false);
  assert.equal(validFullData(full), true);
  assert.equal(validFullData(lite), false, "本体には trips / times も要る");
  assert.equal(validFullData({}), false, "空データは復旧口の応答でも採用しない");
  assert.equal(validFullData({ ...full, groups: null }), false);
}

// --- #8：「今日の便」は実際の発車日で分ける ---
{
  const jst = 9 * 3600;
  const daySeconds = 86400;
  const start = 1767193200; // 2026-01-01 00:00 JST
  const serviceDay = dayStart => ({ start: dayStart });
  const factory = new Function("targetStopIds", "busesAtStop", "serviceDay", "jst", "daySeconds",
    `${html.match(/^const UNCONFIRMED_DEPARTURE_WINDOW_SEC = .*;$/m)[0]}\n` +
    `${sliceFunction("unconfirmedDeparture")}\n` +
    `${sliceFunction("matchingBuses")} return { matchingBuses };`);
  const bus = (dayStart, at) => ({ day: { start: dayStart }, scheduled: at, predicted: at });
  const makeEnv = buses => factory(() => ["s"], () => buses, serviceDay, jst, daySeconds);

  // 23時台：残っているのは当日サービス分の25:30（実発車は明日）だけ。
  // 「今日の便が残っている」と数えると終バス後の案内が出ないため、
  // 翌日分も含めた全件が返る（＝今日分は終わった扱い）こと。
  {
    const now = start + 23 * 3600;
    const env = makeEnv([
      bus(start, start + 22 * 3600),               // 今日の日中便（出発済み）
      bus(start, start + 25 * 3600 + 30 * 60),     // 25:30（実発車は明日）
      bus(start + daySeconds, start + daySeconds + 6 * 3600), // 翌日の始発
    ]);
    const { matches } = env.matchingBuses({}, now);
    assert.equal(matches.length, 3, "25時台の便は「今日の残り」に数えない");
  }
  // 0時台：前日サービス分の深夜便（実発車は今日）が残っている間は、
  // 翌日分を混ぜない。
  {
    const now = start + 20 * 60;
    const env = makeEnv([
      bus(start - daySeconds, start + 3600),       // 前日サービス分の1:00発
      bus(start, start + 6 * 3600),                // 今日の朝の便
      bus(start + daySeconds, start + daySeconds + 3600), // 翌日の便
    ]);
    const { matches } = env.matchingBuses({}, now);
    assert.equal(matches.length, 2, "深夜便が残る間は翌日分を混ぜない");
    assert.ok(matches.every(b => b.day.start <= start));
  }
}

// --- #9：毎日通知の便をダイヤ改正後も特定し直す ---
{
  const factory = new Function("data",
    `${sliceFunction("resolveDailyAnchor")} return { resolveDailyAnchor };`);
  const env = factory({
    times: { s1: { 0: [[600, 0, 0, 7], [700, 1, 1, 8]] } },
    routes: ["R0", "R1"], heads: ["H0", "H1"],
  });
  // 便番号がそのまま合えばそれを使う。
  assert.equal(env.resolveDailyAnchor({ anchorId: "s1", trip: 7, minutes: 600 }), 7);
  // 番号がずれていても、発車分・路線名・行き先名が同じ便を探す。
  assert.equal(env.resolveDailyAnchor(
    { anchorId: "s1", trip: 99, minutes: 700, routeName: "R1", headName: "H1" }), 8);
  // 同じ便が無ければ null（止まっている表示に使う）。
  assert.equal(env.resolveDailyAnchor(
    { anchorId: "s1", trip: 99, minutes: 800, routeName: "R1", headName: "H1" }), null);
  // 手掛かり（路線名・行き先名）が無い旧登録は、番号が合わなければ null。
  assert.equal(env.resolveDailyAnchor({ anchorId: "s1", trip: 99, minutes: 700 }), null);
  // 路線名が違えば別の便なので当てない。
  assert.equal(env.resolveDailyAnchor(
    { anchorId: "s1", trip: 99, minutes: 700, routeName: "RX", headName: "H1" }), null);
}

console.log("test-review3-mid: OK（#4 対応表の版、#6 起動時検証、#8 本日の切り分け、#9 毎日通知の便の特定）");
