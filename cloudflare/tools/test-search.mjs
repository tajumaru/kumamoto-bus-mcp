// public/index.html のバス停検索（ローマ字→かな変換と結果の並び）の単体テスト。
// ブラウザ向けのインライン script から純粋関数だけを切り出して評価し、
// stops-lite.json の実データで並びを検証する。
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

function sliceBetween(startMarker, endMarker) {
  const start = html.indexOf(startMarker);
  assert.ok(start >= 0, `開始マーカーが無い: ${startMarker}`);
  const end = html.indexOf(endMarker, start);
  assert.ok(end >= 0, `終了マーカーが無い: ${endMarker}`);
  return html.slice(start, end + endMarker.length);
}

const normalizeSource = sliceBetween("const dakutenFold", "dakutenFold[ch]);");
const romajiSource = sliceBetween("// --- ローマ字変換ここから ---", "// --- ローマ字変換ここまで ---");
const romajiToKanaSource = sliceBetween("// --- ローマ字→かな変換ここから ---", "// --- ローマ字→かな変換ここまで ---");
const tierStart = html.indexOf("function stopMatchTier");
assert.ok(tierStart >= 0, "stopMatchTier が無い");
const tierSource = html.slice(tierStart, html.indexOf("\n}\n", tierStart) + 3);

const { normalize, romajiToKana, stopMatchTier } = new Function(
  `${normalizeSource}\n${romajiSource}\n${romajiToKanaSource}\n${tierSource}\n` +
  "return { normalize, romajiToKana, stopMatchTier };",
)();

// --- romajiToKana ---
assert.equal(romajiToKana("suizenji"), "すいぜんじ");
assert.equal(romajiToKana("kumamoto"), "くまもと");
assert.equal(romajiToKana("kouen"), "こうえん", "ou は おう と読む");
assert.equal(romajiToKana("toukyou"), "とうきょう");
assert.equal(romajiToKana("matcha"), "まっちゃ", "tch は っ+ち");
assert.equal(romajiToKana("kanna"), "かんな", "nn は ん+な");
assert.equal(romajiToKana("hommachi"), "ほんまち", "m は m の前で ん");
assert.equal(romajiToKana("si"), "し", "訓令式 si も受ける");
assert.equal(romajiToKana("sakura-machi"), "さくらまち", "ハイフン・空白は落とす");
assert.equal(romajiToKana("jasm"), null, "変換できない語は null（元の語で検索させる）");

// --- 実データでの並び ---
const lite = JSON.parse(await readFile(new URL("../public/stops-lite.json", import.meta.url), "utf8"));
const entries = lite.stops.map(stop => ({
  stop,
  search: normalize(`${stop.name}\n${stop.yomi ?? ""}`),
  nameKey: normalize(stop.name),
  yomiKey: normalize(stop.yomi ?? ""),
}));

// renderStopResults の名前検索と同じ並びを再現する。
function rank(rawQuery, priority = new Set()) {
  const query = normalize(rawQuery);
  const seen = new Set();
  return entries.filter(entry => entry.search.includes(query))
    .map(entry => ({ entry, tier: stopMatchTier(entry, query) }))
    .sort((a, b) => (a.tier - b.tier) ||
      (Number(priority.has(b.entry.stop.name)) - Number(priority.has(a.entry.stop.name))))
    .map(({ entry }) => entry.stop.name)
    .filter(name => !seen.has(name) && seen.add(name));
}

const suizenji = rank("すいぜんじ");
assert.ok(suizenji.indexOf("水前寺駅前") >= 0, "水前寺駅前が当たる");
assert.ok(suizenji.indexOf("水前寺駅前") < suizenji.indexOf("東水前寺（国道）"),
  "読み前方一致（水前寺駅前）が部分一致（東水前寺）より先に来る");

const kumamoto = rank("くまもと");
assert.ok(kumamoto.indexOf("熊本駅前") >= 0, "熊本駅前が当たる");
assert.ok(kumamoto.indexOf("熊本駅前") < kumamoto.indexOf("アンビー熊本"),
  "読み前方一致（熊本駅前）が部分一致（アンビー熊本）より先に来る");

const exact = rank("水前寺駅前");
assert.equal(exact[0], "水前寺駅前", "完全一致が先頭に来る");

// 同じ段の中では、お気に入り・いつものバス停が先に来る（段は越えない）。
const fav = rank("すいぜんじ", new Set(["東水前寺（京塚線）"]));
assert.ok(fav.indexOf("東水前寺（京塚線）") < fav.indexOf("東水前寺（国道）"),
  "部分一致の段の中では優先バス停が先に来る");
assert.ok(fav.indexOf("水前寺駅前") < fav.indexOf("東水前寺（京塚線）"),
  "優先バス停でも前方一致の段は越えない");

// ローマ字入力：変換したかなで同じ並びになる。
const romajiRank = query => rank(normalize(romajiToKana(query)));
assert.deepEqual(romajiRank("suizenji"), suizenji, "suizenji が すいぜんじ と同じ結果になる");
assert.deepEqual(romajiRank("kumamoto"), kumamoto, "kumamoto が くまもと と同じ結果になる");

{
  const source = sliceBetween("let indexedStopRoutes;", "let lastStopSearch = null;");
  const stops = ["同名", "別", "同名", "対象外"].map((name, index) => ({ name, index }));
  let scans = 0;
  const rows = [[1], new Set([0, 1]), [0], null];
  rows.forEach = callback => {
    scans++;
    Array.prototype.forEach.call(rows, callback);
  };
  const search = new Function("data", `
    let stopRoutes;
    ${source}
    return (rows, routes) => {
      stopRoutes = rows;
      return stopsForRoutes(new Set(routes));
    };
  `)({ stops });
  assert.deepEqual(search(rows, [0, 1]), [stops[0], stops[1]]);
  assert.equal(search(rows, [0])[1], stops[2]);
  assert.equal(scans, 1);
  assert.deepEqual(search([null, null, null, [0]], [0]), [stops[3]]);
}

console.log("test-search: OK（ローマ字→かな変換と検索の並びを実データで確認）");
