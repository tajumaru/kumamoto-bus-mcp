// 誤変換された名前形式の路線お気に入りの救済テスト。
// 2026-12-23 の生成方法変更から v597 までの間に開いた端末で、番号形式の
// 登録が当時の（12-23 の）表で引かれて別の路線名で保存されたものを、
// 保守的な条件（候補は「そのバス停を通らない路線名」だけ、12-23 の表で
// 番号が1つに定まる時だけ、戻し先がそのバス停を今通る時だけ）で
// 元の名前に戻すことを検証する。曖昧なものは触らない。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");

// namedLineFavorite から rescueLineFavorites の終わりまでを一続きで切り出す。
const blockStart = html.indexOf("function namedLineFavorite");
assert.ok(blockStart >= 0, "namedLineFavorite が無い");
const rescueStart = html.indexOf("function rescueLineFavorites", blockStart);
assert.ok(rescueStart >= 0, "rescueLineFavorites が無い");
const blockEnd = html.indexOf("\n}\n", rescueStart) + 3;
const block = html.slice(blockStart, blockEnd);
assert.ok(block.includes("legacy-line-names-20261223.json"), "12-23 の凍結表の読み込みが救済処理に無い");

const factory = new Function(
  "favorites", "data", "getJson", "saveFavorites", "renderUsual",
  "stopsById", "stopIndexById", "stopRoutes",
  block + "\nreturn { rescueLineFavorites };",
);

// 凍結表（模擬）：12-23 の表で「誤った路線X」は番号3にだけ現れ、
// 当時（legacy）の番号3は「正しい路線Y」。「重複Z」は番号4と5に現れる。
const legacyTable = {
  routes: ["路線A", "路線B", "路線C", "正しい路線Y", "路線D", "路線E", "通らない路線W2"],
  heads: ["行き先X", "行き先Y"],
};
const dec23Table = {
  routes: ["路線A", "路線B", "路線C", "誤った路線X", "重複Z", "重複Z", "誤った路線W"],
};
// 今の表：「正しい路線Y」は番号0でバス停 s1 を通る。「誤った路線X」は
// 今の表に無い。「誤った路線W」は今の表にあるが s1 は通らない。
const currentData = {
  routes: ["正しい路線Y", "誤った路線W", "通らない路線W2", "路線A"],
  heads: ["行き先X", "行き先Y"],
};
const stopsById = new Map([["s1", { name: "バス停1" }]]);
const stopIndexById = new Map([["s1", 0]]);
const stopRoutes = [[0]]; // s1 を通るのは今の表の番号0（正しい路線Y）だけ

function makeEnv({ favorites = [], jsonError = null } = {}) {
  const calls = { getJson: [], save: [], renderUsual: 0 };
  const getJson = async url => {
    calls.getJson.push(url);
    if (jsonError) throw jsonError;
    return url.includes("20261223") ? dec23Table : legacyTable;
  };
  const api = factory(
    favorites, currentData, getJson,
    next => { calls.save.push(next); },
    () => { calls.renderUsual += 1; },
    stopsById, stopIndexById, stopRoutes,
  );
  return { api, calls };
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

// 1) 誤変換の救済：凍結表がそろうまで保存せず、そろったら当時の名前に戻す。
{
  const entry = { t: "line", sid: "s1", rname: "誤った路線X", hname: "行き先Y" };
  const { api, calls } = makeEnv({ favorites: [entry] });
  api.rescueLineFavorites();
  assert.equal(calls.save.length, 0, "凍結表が届く前に保存してはいけない");
  assert.equal(calls.getJson.length, 2, "凍結表を2つとも読みにいく");
  await tick();
  assert.equal(calls.renderUsual, 1, "凍結表がそろったら描き直して救済を続ける");
  api.rescueLineFavorites();
  assert.equal(calls.save.length, 1, "救済結果を保存する");
  assert.deepEqual(calls.save[0], [{ t: "line", sid: "s1", rname: "正しい路線Y", hname: "行き先Y" }]);
  api.rescueLineFavorites();
  assert.equal(calls.save.length, 1, "救済は1回だけ");
}

// 2) 正しい登録（そのバス停を通る路線名）は候補にならず、凍結表も読まない。
{
  const entry = { t: "line", sid: "s1", rname: "正しい路線Y", hname: "行き先Y" };
  const { api, calls } = makeEnv({ favorites: [entry] });
  api.rescueLineFavorites();
  await tick();
  assert.equal(calls.getJson.length, 0);
  assert.equal(calls.save.length, 0);
}

// 3) 12-23 の表で同じ名前が複数の番号にある場合は、定まらないので触らない。
{
  const entry = { t: "line", sid: "s1", rname: "重複Z", hname: "行き先Y" };
  const { api, calls } = makeEnv({ favorites: [entry] });
  api.rescueLineFavorites();
  await tick();
  api.rescueLineFavorites();
  assert.equal(calls.save.length, 0, "番号が定まらない名前は直してはいけない");
}

// 4) 戻し先の路線がそのバス停を今通らない場合は触らない。
{
  const entry = { t: "line", sid: "s1", rname: "誤った路線W", hname: "行き先Y" };
  const { api, calls } = makeEnv({ favorites: [entry] });
  api.rescueLineFavorites();
  await tick();
  api.rescueLineFavorites();
  assert.equal(calls.save.length, 0, "戻し先がバス停を通らなければ直してはいけない");
}

// 5) 凍結表が届かない時は直さず、読み込みも繰り返さない（次に開いた時にやり直す）。
{
  const entry = { t: "line", sid: "s1", rname: "誤った路線X", hname: "行き先Y" };
  const { api, calls } = makeEnv({ favorites: [entry], jsonError: new Error("offline") });
  api.rescueLineFavorites();
  await tick();
  api.rescueLineFavorites();
  await tick();
  assert.equal(calls.getJson.length, 2);
  assert.equal(calls.save.length, 0);
  assert.equal(calls.renderUsual, 0);
}

// 6) 実物の凍結表どうしで、実際に救済できる登録が存在し、条件どおり戻せる。
{
  const legacy = JSON.parse(await readFile(new URL("../public/legacy-line-names.json", import.meta.url), "utf8"));
  const dec23 = JSON.parse(await readFile(new URL("../public/legacy-line-names-20261223.json", import.meta.url), "utf8"));
  const current = JSON.parse(await readFile(new URL("../public/stops-routes.json", import.meta.url), "utf8"));
  assert.equal(legacy.routes.length, 1258);
  assert.equal(dec23.routes.length, 1900);
  assert.equal(current.routes.length, 1899);
  assert.equal(dec23.routes[1], current.routes[1], "12-23 の表の番号1は今の表と同じはず");
  assert.notEqual(legacy.routes[1], dec23.routes[1], "当時の表の番号1は 12-23 の表と別の路線のはず");

  const dec23Counts = new Map();
  for (const name of dec23.routes) dec23Counts.set(name, (dec23Counts.get(name) ?? 0) + 1);
  const currentIndexByName = new Map();
  current.routes.forEach((name, index) => {
    if (!currentIndexByName.has(name)) currentIndexByName.set(name, []);
    currentIndexByName.get(name).push(index);
  });
  // 実データから「救済できるはず」の登録を1件組み立てて、実際に戻せることを確かめる。
  let sample = null;
  for (let rid = 0; rid < legacy.routes.length && !sample; rid += 1) {
    const wrong = dec23.routes[rid];
    const fixed = legacy.routes[rid];
    if (wrong === fixed || dec23Counts.get(wrong) !== 1) continue;
    const fixedIndexes = currentIndexByName.get(fixed) ?? [];
    const wrongIndexes = new Set(currentIndexByName.get(wrong) ?? []);
    if (!fixedIndexes.length) continue;
    for (let stopIndex = 0; stopIndex < current.stopRoutes.length; stopIndex += 1) {
      const serving = current.stopRoutes[stopIndex] ?? [];
      if (!serving.some(index => fixedIndexes.includes(index))) continue;
      if (serving.some(index => wrongIndexes.has(index))) continue;
      sample = { rid, wrong, fixed, stopIndex };
      break;
    }
  }
  assert.ok(sample, "実データで救済できる登録が見つからない");
  const realStopsById = new Map([["s1", { name: "バス停1" }]]);
  const realStopIndexById = new Map([["s1", sample.stopIndex]]);
  const calls = { save: [] };
  const getJson = async url => (url.includes("20261223") ? dec23 : legacy);
  const api = factory(
    [{ t: "line", sid: "s1", rname: sample.wrong, hname: "行き先" }],
    { routes: current.routes, heads: current.heads },
    getJson,
    next => { calls.save.push(next); },
    () => {},
    realStopsById, realStopIndexById, current.stopRoutes,
  );
  api.rescueLineFavorites();
  await tick();
  api.rescueLineFavorites();
  assert.equal(calls.save.length, 1, "実データの登録が救済されるはず");
  assert.equal(calls.save[0][0].rname, sample.fixed);
}

console.log("test-favrescue: OK");
