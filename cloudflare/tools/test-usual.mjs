// 「いつものバス停」のノイズ対策のテスト。自動学習分は2回以上開いた
// バス停だけを表示対象（usualNames）にし、1回だけのバス停は記録
// （count の蓄積）だけ続ける。内部参照用（usualNamesAll）は記録全体
// から拾う従来どおりの顔ぶれを返すことを検証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 本体スクリプトは public/js/ へ分割済み。検査対象は index.html と、
// <script src> の読み込み順に連結した JS 全文とする（他のテストと同方式）。
const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const simpleJs = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
const homeJs = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
const realtimeJs = await readFile(new URL("../public/js/realtime.js", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

// usualStops の初期化ブロック（関数ではないので範囲で切り出す）。
function sliceUsualInit() {
  const start = html.indexOf("let usualStops = (() => {");
  assert.ok(start >= 0, "usualStops の初期化が無い");
  const end = html.indexOf("})();", start);
  assert.ok(end >= 0, "usualStops の初期化の終わりが無い");
  return html.slice(start, end + "})();".length);
}

const minCountLine = html.split("\n").find(line => line.startsWith("const usualDisplayMinCount"));
assert.ok(minCountLine, "usualDisplayMinCount が無い");
assert.match(minCountLine, /= 2;/, "表示の最低回数は2回");

function makeEnv({ saved = null, favorites = [] } = {}) {
  const store = new Map();
  if (saved !== null) store.set("kumamoto-bus-usual", JSON.stringify(saved));
  const localStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: key => { store.delete(key); },
  };
  const stopNames = ["駅前", "市役所前", "郊外", "病院前", "学校前"];
  const stopsByName = new Map(stopNames.map((name, i) => [name, [i + 1]]));
  const stopsById = new Map(stopNames.map((name, i) => [i + 1, { id: i + 1, name }]));
  const factory = new Function(
    "localStorage", "stopsByName", "stopsById", "favorites",
    [
      'const usualKey = "kumamoto-bus-usual";',
      minCountLine,
      sliceUsualInit(),
      'const favoriteKey = "kumamoto-bus-favs-v1";',
      'const savedLists = new Map();',
      sliceFunction("rememberList"), sliceFunction("readList"), sliceFunction("saveList"),
      "rememberList(usualKey, usualStops);",
      sliceFunction("saveUsualStops"),
      // 手動順（編集導線のPRで追加）は未保存＝空として、従来の
      // 頻度順のまま返る状態を再現する。
      'let usualOrder = [];',
      // 削除の記録も未保存＝空（何も消していない状態）を再現する。
      'let usualHidden = [];',
      sliceFunction("recordUsual"),
      sliceFunction("favoriteSelection"),
      sliceFunction("orderedUsualStops"),
      sliceFunction("isUsualHidden"),
      sliceFunction("usualNameList"),
      sliceFunction("usualNames"),
      sliceFunction("usualNamesAll"),
    ].join("\n") +
    "\nreturn { recordUsual, usualNames, usualNamesAll," +
    " savedUsual: () => JSON.parse(localStorage.getItem(usualKey) ?? '[]') };",
  );
  return factory(localStorage, stopsByName, stopsById, favorites);
}

// --- 記録は1回目から蓄積されるが、表示は2回目から ---
{
  const env = makeEnv();
  env.recordUsual({ stopName: "駅前" });
  assert.deepEqual(env.savedUsual().map(e => [e.name, e.count]), [["駅前", 1]],
    "1回開いたら記録には残る");
  assert.deepEqual(env.usualNames(), [], "1回だけでは表示対象にならない");
  assert.deepEqual(env.usualNamesAll(), ["駅前"], "内部参照用は1回でも拾う");
  env.recordUsual({ stopName: "駅前" });
  assert.deepEqual(env.savedUsual().map(e => [e.name, e.count]), [["駅前", 2]],
    "2回目で count が増える");
  assert.deepEqual(env.usualNames(), ["駅前"], "2回開いたら表示対象になる");
}

// --- 既存データ（count=1 が表示されていた人）は記録が残り、表示だけ消える ---
{
  const env = makeEnv({ saved: [
    { name: "駅前", count: 1, last: 300 },
    { name: "市役所前", count: 5, last: 200 },
    { name: "郊外", count: 2, last: 100 },
  ] });
  assert.deepEqual(env.usualNames(), ["市役所前", "郊外"],
    "count=1 の既存エントリは表示から外れる");
  assert.deepEqual(env.usualNamesAll(), ["駅前", "市役所前", "郊外"],
    "内部参照用は従来どおり記録全体の順で返す");
  assert.deepEqual(env.savedUsual().length, 3, "読み込みでは記録を消さない");
  env.recordUsual({ stopName: "駅前" });
  assert.deepEqual(env.usualNames(), ["市役所前", "駅前", "郊外"],
    "もう1回開けば count=2 になって表示に戻る（並びは回数順のまま）");
}

// --- お気に入り（バス停単位）は回数に関係なく常に表示対象 ---
{
  const env = makeEnv({
    saved: [{ name: "郊外", count: 1, last: 100 }],
    favorites: [{ sid: 4 }], // 病院前（id=4）のバス停単位お気に入り
  });
  assert.deepEqual(env.usualNames(), ["病院前"],
    "お気に入りは学習回数なしでも出る。学習分 count=1 は出ない");
  assert.deepEqual(env.usualNamesAll(), ["病院前", "郊外"],
    "内部参照用はお気に入り＋記録全体");
}

// --- 上限3件は表示用・内部参照用とも従来どおり ---
{
  const env = makeEnv({ saved: [
    { name: "駅前", count: 9, last: 500 },
    { name: "市役所前", count: 8, last: 400 },
    { name: "郊外", count: 7, last: 300 },
    { name: "病院前", count: 6, last: 200 },
    { name: "学校前", count: 1, last: 100 },
  ] });
  assert.deepEqual(env.usualNames(), ["駅前", "市役所前", "郊外"], "表示用は上限3件");
  assert.deepEqual(env.usualNamesAll(), ["駅前", "市役所前", "郊外"], "内部参照用も上限3件");
}

// --- 配線：表示側と内部参照側が混ざっていないこと ---
{
  const origin = sliceFunction("simpleVoiceOriginName");
  assert.ok(origin.includes("usualNamesAll()"),
    "声の行き方の出発地フォールバックは記録全体版を使う");
  assert.ok(!origin.includes("usualNames()"),
    "声の行き方の出発地フォールバックは表示用を使わない");
  assert.ok(simpleJs.includes("const names = data ? usualNames() : [];"),
    "かんたんホームの表示は表示用 usualNames のまま");
  assert.ok(realtimeJs.includes("for (const name of usualNames())"),
    "リアルタイム収集の対象は表示用 usualNames（表示しないバス停は集めない）");
  const renderUsual = sliceFunction("renderUsual");
  assert.ok(renderUsual.includes("usualDisplayMinCount"),
    "通常ホームの描画でも学習分を最低回数で絞る");
  assert.ok(homeJs.includes("function usualNames()") && homeJs.includes("function usualNamesAll()"),
    "表示用と内部参照用の両方が home.js にある");
}

console.log("test-usual: ok");
