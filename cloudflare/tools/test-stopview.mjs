// public/index.html のバス停画面まわりの単体テスト。
// Codex 再レビュー指摘 #1（共有リンクで発車一覧が空になる）、
// #3（「今日の全便」に昨日の便が混ざる）、#9（絞り込みチップが
// 多すぎる）への対応を、対象関数を切り出して合成データで検証する。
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

const limitLine = html.split("\n").find(line => line.startsWith("const FILTER_CHIP_LIMIT"));
assert.ok(limitLine, "FILTER_CHIP_LIMIT が無い");

const jst = 9 * 3600;
const daySeconds = 86400;
const start = 1767193200; // 2026-01-01 00:00 JST の epoch 秒

const factory = new Function(
  "data", "stopsById", "stopsByName", "realtime", "tripMap", "jst", "daySeconds",
  [
    sliceFunction("groupKey"),
    sliceFunction("serviceDay"),
    sliceFunction("runsOn"),
    "let rtLastSuccessAt = 0;",
    "const RT_PREDICTION_TTL = 180;",
    sliceFunction("predictionsLive"),
    sliceFunction("currentTrip"),
    sliceFunction("eventPosition"),
    sliceFunction("estimate"),
    "const stopsByLabel = new Map();",
    "for (const stop of data.stops) { const key = groupKey(stop); if (!stopsByLabel.has(key)) stopsByLabel.set(key, []); stopsByLabel.get(key).push(stop.id); }",
    sliceFunction("targetStopIds"),
    sliceFunction("busesAtStop"),
    sliceFunction("fulldayBuses"),
    limitLine,
    sliceFunction("visibleFilterKeys"),
    "let headFilter = null;",
    sliceFunction("viaStopCall"),
    sliceFunction("busMatchesHead"),
    sliceFunction("busMatchesHeadFilter"),
  ].join("\n") +
  "\nreturn { busesAtStop, fulldayBuses, visibleFilterKeys, FILTER_CHIP_LIMIT, busMatchesHeadFilter, setHeadFilter: value => { headFilter = value; } };",
);

const everyday = { start: "20000101", end: "20991231", mask: "1111111", add: [], rem: [] };

function makeEnv(data) {
  const stopsById = new Map(data.stops.map(stop => [stop.id, stop]));
  const stopsByName = new Map();
  for (const { id, name } of data.stops) {
    if (!stopsByName.has(name)) stopsByName.set(name, []);
    stopsByName.get(name).push(id);
  }
  return factory(data, stopsById, stopsByName, { trips: {}, alerts: [] }, [], jst, daySeconds);
}

// --- #1：路線・行き先の指定なし（undefined・null・空文字）は絞らない ---
{
  const data = {
    stops: [{ id: "s1", name: "テスト駅前", pf: "", agency: "a" }],
    trips: [[[0, 600]], [[0, 700]], [[0, 800]]],
    times: { s1: { 0: [[600, 0, 0, 0], [700, 1, 0, 1], [800, 0, 1, 2]] } },
    routes: ["R0", "R1"],
    heads: ["H0", "H1"],
    groups: [everyday],
  };
  const env = makeEnv(data);
  const day = { start, key: "20260101", weekday: 3 };
  const count = target => env.busesAtStop("s1", target, [day]).length;
  assert.equal(count({}), 3, "指定なしは全便");
  assert.equal(count({ route: undefined, head: undefined }), 3, "undefined は指定なし");
  assert.equal(count({ route: null, head: null }), 3, "null は指定なし（共有リンクの読み取り漏れ対策）");
  assert.equal(count({ route: "", head: "" }), 3, "空文字は指定なし");
  assert.equal(count({ route: "0" }), 2, "路線だけの指定は効く");
  assert.equal(count({ route: "0", head: null }), 2, "片方だけ指定＋もう片方は null でも外れない");
  assert.equal(count({ route: "0", head: "" }), 2, "片方だけ指定＋もう片方は空文字でも外れない");
  assert.equal(count({ head: "1" }), 1, "行き先だけの指定は効く");
  assert.equal(count({ route: "0", head: "1" }), 1, "両方指定は重ねて効く");
  assert.equal(count({ route: "1", head: "1" }), 0, "組み合わせが無ければ 0 件（絞り込み自体は機能する）");
}

// --- #3：「今日の全便」は実発車日が今日の便だけ ---
{
  const data = {
    stops: [{ id: "s1", name: "テスト駅前", pf: "", agency: "a" }],
    trips: [[[0, 600]], [[0, 1500]]],
    times: { s1: { 0: [[600, 0, 0, 0], [1500, 0, 0, 1]] } },
    routes: ["R0"],
    heads: ["H0"],
    groups: [everyday],
  };
  const env = makeEnv(data);
  const now = start + 12 * 3600; // 2026-01-01 12:00 JST
  const { buses } = env.fulldayBuses({ stopName: "テスト駅前" }, now);
  const scheduled = buses.map(bus => bus.scheduled).sort((a, b) => a - b);
  assert.deepEqual(scheduled, [start + 3600, start + 36000],
    "前日サービス日の深夜便（今日 1:00）と当日の便（今日 10:00）だけが残る" +
    "（前日の日中便と、実発車が明日の深夜便は出ない）");
}

// --- #9：絞り込みチップは既定で一部だけ、選択中は先頭 ---
{
  const env = makeEnv({
    stops: [{ id: "s1", name: "テスト駅前", pf: "", agency: "a" }],
    trips: [], times: {}, routes: [], heads: [], groups: [everyday],
  });
  const keys = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
  assert.equal(env.FILTER_CHIP_LIMIT, 8, "チップの既定表示は8件まで");
  assert.deepEqual(env.visibleFilterKeys(keys, null, false), keys.slice(0, 8),
    "折りたたみ時は先頭8件");
  assert.deepEqual(env.visibleFilterKeys(keys, "9", false), ["9", ...keys.slice(0, 7)],
    "選択中のキーは折りたたみ時でも先頭に出る");
  assert.deepEqual(env.visibleFilterKeys(keys, "9", true), ["9", ...keys.slice(0, 9)],
    "展開時は全件（選択中が先頭）");
  assert.deepEqual(env.visibleFilterKeys(keys, null, true), keys, "展開時は全件");
  assert.deepEqual(env.visibleFilterKeys(keys.slice(0, 3), null, false), keys.slice(0, 3),
    "上限以下なら全部出す");
  assert.deepEqual(env.visibleFilterKeys(keys, "x", false), keys.slice(0, 8),
    "選択中が一覧に無ければ並びは変えない");
}

// --- 行き先の絞り込み：途中で停まる便も残す ---
{
  // 停留所：0 乗車地 → 1 水道町 → 2 桜町バスターミナル（終点）
  const data = {
    stops: [
      { id: "s0", name: "乗車地", pf: "", agency: "a" },
      { id: "s1", name: "水道町", pf: "", agency: "a" },
      { id: "s2", name: "桜町バスターミナル", pf: "", agency: "a" },
      { id: "s3", name: "別の終点", pf: "", agency: "a" },
    ],
    trips: [
      [[0, 600], [1, 610], [2, 620]], // 水道町に停まって桜町BTが終点
      [[0, 700], [3, 720]],           // 水道町に停まらない
    ],
    times: {}, routes: [], heads: ["桜町バスターミナル", "水道町", "別の終点"], groups: [everyday],
  };
  const env = makeEnv(data);
  const throughBus = { head: 0, index: 0, stopId: "s0" };
  const directBus = { head: 1, index: 0, stopId: "s0" };
  const otherBus = { head: 2, index: 1, stopId: "s0" };
  env.setHeadFilter(null);
  assert.equal(env.busMatchesHeadFilter(otherBus), true, "絞り込みなしでは全部残る");
  env.setHeadFilter("1"); // 水道町で絞る
  assert.equal(env.busMatchesHeadFilter(throughBus), true, "途中で水道町に停まる便は残る");
  assert.equal(env.busMatchesHeadFilter(directBus), true, "終点が水道町の便は残る");
  assert.equal(env.busMatchesHeadFilter(otherBus), false, "水道町に停まらない便は外れる");
  env.setHeadFilter("0"); // 桜町BTで絞る
  assert.equal(env.busMatchesHeadFilter(throughBus), true, "終点が桜町BTの便は残る");
  assert.equal(env.busMatchesHeadFilter(otherBus), false, "桜町BTに停まらない便は外れる");
}

// --- レビュー第4弾・中6：同じ行が二重に入っていても発車は1件 ---
{
  const data = {
    stops: [{ id: "s1", name: "テスト駅前", pf: "", agency: "a" }],
    trips: [[[0, 600]], [[0, 700]]],
    times: { s1: { 0: [[600, 0, 0, 0], [600, 0, 0, 0], [700, 0, 0, 1]] } },
    routes: ["R0"],
    heads: ["H0"],
    groups: [everyday],
  };
  const env = makeEnv(data);
  const day = { start, key: "20260101", weekday: 3 };
  const buses = env.busesAtStop("s1", {}, [day]);
  assert.equal(buses.length, 2, "同一の行（同じ便・同じ発車）は1件にまとめる");
  assert.deepEqual(buses.map(bus => bus.scheduled), [start + 600 * 60, start + 700 * 60]);
}

// --- 読み上げは見出し右上のアイコン列に同格で置く（アイコン統一） ---
assert.ok(html.includes('speechBtn.classList.add("icon-btn", "speech-icon")'),
  "読み上げが .icon-btn（speech-icon）になっていない");
assert.ok(html.includes("headIcons.append(speechBtn)"),
  "読み上げアイコンが見出しのアイコン列に入っていない");
assert.ok(!html.includes('subActions.append(button(speechSpeaking'),
  "読み上げの文字ボタンが操作行に残っている");


// 路線お気に入りは実際の保存・再読込を経て busesAtStop に渡す。
{
  const data = {
    stops: [{ id: "s1", name: "駅前", pf: "", agency: "a" }],
    trips: [[[0, 600]], [[0, 700]], [[0, 800]]],
    times: { s1: { 0: [[600, 0, 0, 0], [700, 1, 0, 1], [800, 0, 1, 2]] } },
    groups: [everyday],
  };
  const day = { start, key: "20260101", weekday: 3 };
  const env = makeEnv(data);
  const open = new Function("data", "localStorage", "getJson", `
    const renderDepartures = () => {}, renderUsual = () => {};
    ${html.slice(html.indexOf("const favoriteKey ="), html.indexOf("function favoriteIconButton("))}
    ${sliceFunction("favoriteOrderId")}
    return { toggleFavorite, migrateLineFavorites, favoriteSelection, favoriteOrderId, entries: () => favorites };
  `);
  // 旧形式の移行は凍結した当時の表で引く。その表の代わり。
  const legacyStub = async () => ({ routes: ["R0", "R1"], heads: ["H0", "H1"] });
  let saved = "[]";
  let writes = 0;
  const storage = {
    getItem: key => key === "kumamoto-bus-favs-v1" ? saved : null,
    setItem(key, value) { saved = value; writes++; },
    removeItem() {},
  };
  let api;
  const matches = entry => env.busesAtStop("s1", api.favoriteSelection(entry), [day]).map(bus => bus.index);
  const named = { t: "line", sid: "s1", rname: "R0", hname: "H0" };
  const old = { t: "line", sid: "s1", rid: 0, hid: 0 };
  const invalid = { ...old, hid: 99 };
  saved = JSON.stringify([old, invalid]);
  api = open(data, storage, legacyStub);
  api.migrateLineFavorites();
  assert.equal(writes, 0);
  assert.equal(matches(named).length, 0, "名称一覧の読み込み前は一致しない");
  data.routes = ["R0", "R1"];
  data.heads = ["H0", "H1"];
  const blocked = open(data, { ...storage, setItem() { throw new Error("quota"); } }, legacyStub);
  blocked.migrateLineFavorites();
  assert.deepEqual(blocked.entries(), [old, invalid]);
  api.migrateLineFavorites();
  await new Promise(resolve => setTimeout(resolve, 0));
  api.migrateLineFavorites();
  assert.equal(writes, 1);
  assert.deepEqual(JSON.parse(saved), [named, invalid]);
  assert.deepEqual(matches(api.entries()[0]), [0]);
  assert.equal(api.favoriteOrderId(old), api.favoriteOrderId(named));

  saved = "[]";
  api = open(data, storage, legacyStub);
  api.toggleFavorite({ stopId: "s1", route: "0", head: "0" });
  api.toggleFavorite({ stopId: "s1", route: "0" });
  api.toggleFavorite({ stopId: "s1", head: "0" });
  api.toggleFavorite({ stopId: "s1", route: "0", head: "99" });
  assert.deepEqual(JSON.parse(saved), [named, { t: "line", sid: "s1", rname: "R0" },
    { t: "line", sid: "s1", hname: "H0" }, invalid]);
  data.routes.reverse();
  data.heads.reverse();
  data.times.s1[0] = [[600, 1, 1, 0], [700, 0, 1, 1], [800, 1, 0, 2]];
  api = open(data, storage, legacyStub);
  assert.deepEqual(api.entries().map(matches), [[0], [0, 2], [0, 1], []]);
  for (const filter of [{ rname: "0" }, { hname: "1" }, { rname: "" }, { hname: "廃止" }]) {
    assert.deepEqual(matches({ t: "line", sid: "s1", ...filter }), []);
  }
}
console.log("test-stopview: OK（指摘 #1・#3・#9 と路線お気に入りを確認）");
