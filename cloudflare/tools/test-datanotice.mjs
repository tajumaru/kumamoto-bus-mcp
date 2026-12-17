// public/index.html の「時刻表データが新しくなりました」通知と期限日表示の
// テスト。速度改善4（PR #165）で groups が stops-routes.json 側へ移り、
// lite 起動直後は data.groups が空のまま checkDataUpdate が走るようになった。
// その状態で dataLastDayText が Math.max(...[]) = -Infinity を整形し、
// 「-Inf年NaN月NaN日までの時刻表」と表示された実バグの再発防止。
// - groups が空・終了日が壊れている時は期限日を出さない（空文字）。
// - groups が届くまでは checkDataUpdate は指紋を保存せず判定しない。
// - 帯の文面に NaN / Inf が絶対に混ざらない。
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
  let start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  if (html.slice(start - 6, start) === "async ") start -= 6;
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

function sliceLine(marker) {
  const start = html.indexOf(marker);
  assert.ok(start >= 0, `${marker} が無い`);
  return html.slice(start, html.indexOf("\n", start) + 1);
}

function makeStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    map,
  };
}

const factory = new Function(
  "localStorage",
  "const els = {\n" +
  "  'data-update-text': { textContent: '' },\n" +
  "  'data-update': { hidden: true },\n" +
  "  'data-period': { textContent: '' },\n" +
  "  'timetable-source': { textContent: '' },\n" +
  "};\n" +
  "const $ = id => els[id];\n" +
  "let data = null;\n" +
  `${sliceFunction("dataLastDayText")}\n` +
  `${sliceFunction("showDataPeriod")}\n` +
  `${sliceLine("const dataFingerprintKey")}` +
  `${sliceFunction("dataFingerprint")}\n` +
  `${sliceLine("const dataCacheName")}` +
  `${sliceLine("const versionedDataPath")}` +
  `${sliceFunction("deleteDataCacheEntries")}\n` +
  `${sliceFunction("purgeVersionedDataCache")}\n` +
  `${sliceLine("let fullTimetableCacheDropped")}` +
  `${sliceFunction("dropFullTimetableCache")}\n` +
  `${sliceFunction("checkDataUpdate")}\n` +
  "return { setData: d => { data = d; }, dataLastDayText, showDataPeriod, checkDataUpdate, els };",
);

const validGroups = [
  { start: "20261202", end: "20270306" },
  { start: "20261202", end: "20261231" },
];
const baseData = groups => ({ groups, stops: [], tripCount: 10, trips: [] });

// --- dataLastDayText ---
{
  const env = factory(makeStorage());
  env.setData(baseData(validGroups));
  assert.equal(env.dataLastDayText(), "2027年3月6日", "通常は最大の終了日を整形する");

  env.setData(baseData([]));
  assert.equal(env.dataLastDayText(), "", "groups が空なら期限日を出さない（-Inf の回帰）");

  env.setData(baseData([{ start: "20261202", end: null }, { start: "20261202", end: "abc" }]));
  assert.equal(env.dataLastDayText(), "", "終了日が読めなければ期限日を出さない");

  env.setData(baseData([{ start: "20261202", end: "20271340" }]));
  assert.equal(env.dataLastDayText(), "", "月日が範囲外なら期限日を出さない");

  env.setData(baseData([{ start: "20261202", end: "xyz" }, { start: "20261202", end: "20270115" }]));
  assert.equal(env.dataLastDayText(), "2027年1月15日", "壊れた値は除いて有効な最大を使う");
}

// --- showDataPeriod ---
{
  const env = factory(makeStorage());
  env.setData(baseData([]));
  env.showDataPeriod();
  assert.equal(env.els["data-period"].textContent, "", "groups が空なら期間表示を出さない");
  assert.equal(env.els["timetable-source"].textContent, "", "groups が空なら時刻表の出典行も出さない");
  env.setData(baseData(validGroups));
  env.showDataPeriod();
  assert.equal(env.els["data-period"].textContent, "時刻表データは2027年3月6日までの分です。");
  assert.equal(env.els["timetable-source"].textContent, "時刻表データ：バスきたくまさん（熊本県バス協会）・各事業者のGTFSデータをもとにしています（2027年3月6日までの分）", "時刻表画面の末尾に、出典と時点を1行出す");
}

// --- checkDataUpdate ---
{
  // groups がまだ届いていない間は、指紋を保存せず帯も出さない。
  const storage = makeStorage();
  storage.setItem("kumamoto-bus-data-fingerprint", "old-fingerprint");
  const env = factory(storage);
  env.setData(baseData([]));
  env.checkDataUpdate();
  assert.equal(env.els["data-update"].hidden, true, "groups が空なら帯を出さない");
  assert.equal(storage.getItem("kumamoto-bus-data-fingerprint"), "old-fingerprint",
    "groups が空なら指紋を上書きしない");
}
{
  // 初回（保存なし）は指紋だけ保存して知らせない。
  const storage = makeStorage();
  const env = factory(storage);
  env.setData(baseData(validGroups));
  env.checkDataUpdate();
  assert.equal(env.els["data-update"].hidden, true, "初回は帯を出さない");
  assert.ok(storage.getItem("kumamoto-bus-data-fingerprint"), "初回は指紋を保存する");
}
{
  // 指紋が変わっていたら、正しい期限日つきで帯を出す。
  const storage = makeStorage();
  storage.setItem("kumamoto-bus-data-fingerprint", "old-fingerprint");
  const env = factory(storage);
  env.setData(baseData(validGroups));
  env.checkDataUpdate();
  assert.equal(env.els["data-update"].hidden, false, "更新があれば帯を出す");
  const text = env.els["data-update-text"].textContent;
  assert.equal(text, "時刻表データが新しくなりました（2027年3月6日までの時刻表）。");
  assert.ok(!/NaN|Inf/.test(text), "帯の文面に NaN / Inf を混ぜない");
}
{
  // 終了日が全部壊れていても、帯は期限日なしの文面だけにする。
  const storage = makeStorage();
  storage.setItem("kumamoto-bus-data-fingerprint", "old-fingerprint");
  const env = factory(storage);
  env.setData(baseData([{ start: "20261202", end: "broken" }]));
  env.checkDataUpdate();
  assert.equal(env.els["data-update"].hidden, false);
  const text = env.els["data-update-text"].textContent;
  assert.equal(text, "時刻表データが新しくなりました。");
  assert.ok(!/NaN|Inf/.test(text), "壊れた期限日を帯に出さない");
}

console.log("test-datanotice: ok");
