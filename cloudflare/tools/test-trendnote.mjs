// public/index.html の遅れ傾向の表示文（発車カードの短文／詳細画面の
// 根拠つき文／記録中の表示）のテスト。
// 記録と集計は Worker 側（tools/test-trend.mjs で検証済み）で、ここでは
// /api/rt の trends / trendProgress を画面の文にする部分だけを見る。
// - 条件を満たした便は詳細画面に「平均○分ほど遅れがちです（○日分の
//   記録から）」と根拠つきで出る。
// - 蓄積途中（trendProgress だけ）の便は「記録中」だけが出て、傾向は
//   出ない。どちらも無い便は何も出ない。
// - 値が壊れて届いても NaN 等の壊れた文字列を画面に出さない。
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
  "const el = { hidden: true, textContent: '' };\n" +
  "const $ = id => (id === 'detail-trend' ? el : undefined);\n" +
  "let tripMap = {};\n" +
  "let realtime = {};\n" +
  `${sliceFunction("trendOf")}\n` +
  `${sliceFunction("trendNote")}\n` +
  `${sliceFunction("trendDetailNote")}\n` +
  `${sliceFunction("trendProgressNote")}\n` +
  `${sliceFunction("renderDetailTrend")}\n` +
  "return { set: (tm, rt) => { tripMap = tm; realtime = rt; }, trendNote, trendDetailNote, trendProgressNote, renderDetailTrend, el };",
);

const bus = { index: 0 };
const mapFor = id => ({ 0: [[id]] });

// --- 条件を満たした便：詳細は根拠つき、カードは短文 ---
{
  const env = factory();
  env.set(mapFor("kumabus:T1"), { trends: { "kumabus:T1": { days: 7, avg: 330 } } });
  assert.equal(env.trendDetailNote(bus), "この便は平均6分ほど遅れがちです（7日分の記録から）",
    "平均は分に丸め、日数を根拠として添える");
  assert.equal(env.trendNote(bus), "いつも6分ほど遅れがち", "発車カードは短文のまま");
  env.renderDetailTrend(bus);
  assert.equal(env.el.hidden, false);
  assert.equal(env.el.textContent, "この便は平均6分ほど遅れがちです（7日分の記録から）");
}

// --- 平均の境界：180秒ちょうどは3分 ---
{
  const env = factory();
  env.set(mapFor("kumabus:T1"), { trends: { "kumabus:T1": { days: 5, avg: 180 } } });
  assert.equal(env.trendDetailNote(bus), "この便は平均3分ほど遅れがちです（5日分の記録から）");
}

// --- 蓄積途中：傾向は出ず「記録中」だけ（詳細のみ） ---
{
  const env = factory();
  env.set(mapFor("kumabus:T2"), { trendProgress: { "kumabus:T2": { days: 3 } } });
  assert.equal(env.trendDetailNote(bus), null, "蓄積途中は傾向を出さない");
  assert.equal(env.trendNote(bus), null, "発車カードにも出さない");
  env.renderDetailTrend(bus);
  assert.equal(env.el.hidden, false);
  assert.equal(env.el.textContent, "遅れ傾向を記録中です（3日分）");
}

for (const days of [undefined, "3", 1.5, NaN, 0, -1]) {
  const env = factory();
  env.set(mapFor("kumabus:T2"), { trendProgress: { "kumabus:T2": { days } } });
  env.renderDetailTrend(bus);
  assert.equal(env.el.textContent, "遅れ傾向を記録中です", "不正な日数は表示しない");
}

// --- 傾向と記録中が両方ある便は傾向が優先 ---
{
  const env = factory();
  env.set(mapFor("kumabus:T3"), {
    trends: { "kumabus:T3": { days: 9, avg: 600 } },
    trendProgress: { "kumabus:T3": { days: 9 } },
  });
  env.renderDetailTrend(bus);
  assert.equal(env.el.textContent, "この便は平均10分ほど遅れがちです（9日分の記録から）");
}

// --- 記録が無い便は何も出ない ---
{
  const env = factory();
  env.set(mapFor("kumabus:T4"), { trips: {} });
  assert.equal(env.trendDetailNote(bus), null);
  env.renderDetailTrend(bus);
  assert.equal(env.el.hidden, true, "要素は隠れたまま");
}

// --- 壊れた値：壊れた文字列を出さない ---
{
  const env = factory();
  env.set(mapFor("kumabus:T5"), { trends: { "kumabus:T5": { days: 6, avg: NaN } } });
  assert.equal(env.trendDetailNote(bus), null, "平均が読めなければ傾向自体を出さない");
  env.set(mapFor("kumabus:T5"), { trends: { "kumabus:T5": { avg: 240 } } });
  const note = env.trendDetailNote(bus);
  assert.equal(note, "この便は平均4分ほど遅れがちです", "日数が読めなければ根拠だけ落とす");
  assert.ok(!/NaN|undefined/.test(note));
}

console.log("test-trendnote: OK（傾向の根拠つき表示・記録中・データ不足・壊れた値の防御）");
