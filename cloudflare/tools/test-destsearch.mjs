// 行き先検索の同梱候補（searchStopPlaces と統合検索 searchLocalPlaces）の単体テスト。
// 地名検索（Nominatim / Overpass）は熊本周辺に範囲を絞っているため、
// 県外のバス停は同梱のバス停データからでないと行き先に選べない。
// その検索の照合（駅の付け外し・段付け・汎用語の除外）を、
// stops-lite.json / stops-geo.json の実データで検証する。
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

function sliceBetween(startMarker, endMarker) {
  const start = html.indexOf(startMarker);
  assert.ok(start >= 0, `開始マーカーが無い: ${startMarker}`);
  const end = html.indexOf(endMarker, start);
  assert.ok(end >= 0, `終了マーカーが無い: ${endMarker}`);
  return html.slice(start, end + endMarker.length);
}

const normalizeSource = sliceBetween("const dakutenFold", "dakutenFold[ch]);");
const tierStart = html.indexOf("function stopMatchTier");
assert.ok(tierStart >= 0, "stopMatchTier が無い");
const tierSource = html.slice(tierStart, html.indexOf("\n}\n", tierStart) + 3);
const categoriesSource = sliceBetween("const poiCategories = {", "};");
const fnStart = html.indexOf("async function searchStopPlaces");
assert.ok(fnStart >= 0, "searchStopPlaces が無い");
const fnSource = html.slice(fnStart, html.indexOf("\n}\n", fnStart) + 3);

// 実データで索引を組み立てる（buildStopIndexes と同じ形）。
const lite = JSON.parse(await readFile(new URL("../public/stops-lite.json", import.meta.url), "utf8"));
const geo = JSON.parse(await readFile(new URL("../public/stops-geo.json", import.meta.url), "utf8")).geo;
const { normalize } = new Function(`${normalizeSource}\nreturn { normalize };`)();
const stops = lite.stops.map(stop => ({ ...stop }));
const stopSearch = stops.map(stop => ({
  stop,
  search: normalize(`${stop.name}\n${stop.yomi ?? ""}`),
  nameKey: normalize(stop.name),
  yomiKey: normalize(stop.yomi ?? ""),
}));
const ensureGeo = async () => {
  stops.forEach((stop, index) => {
    if (geo[index]) { stop.lat = geo[index][0]; stop.lon = geo[index][1]; }
  });
};
const searchStopPlaces = new Function("stopSearch", "normalize", "ensureGeo",
  `${tierSource}\n${categoriesSource}\n${sliceFn("distanceMeters")}\n${fnSource}\nreturn searchStopPlaces;`,
)(stopSearch, normalize, ensureGeo);

// 施設検索と統合検索も実データで組み立てる（表示名は照合・並びに
// 影響しないため、poiLabel は枝番つきの形だけを再現するスタブ）。
// 照合の補助関数（緩いキー・索引・段付け・地名ヒント）と索引の保持
// 変数も一緒に切り出す。
function sliceFn(name, prefix = "function ") {
  const start = html.indexOf(prefix + name);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}
const poiFnStart = html.indexOf("async function searchPoiPlaces");
assert.ok(poiFnStart >= 0, "searchPoiPlaces が無い");
const poiFnSource = html.slice(poiFnStart, html.indexOf("\n}\n", poiFnStart) + 3);
const poiData = JSON.parse(await readFile(new URL("../public/poi.json", import.meta.url), "utf8"));
const indexDeclStart = html.indexOf("let poiSearchIndex");
assert.ok(indexDeclStart >= 0, "poiSearchIndex の宣言が無い");
const indexDecl = html.slice(indexDeclStart, html.indexOf(";", indexDeclStart) + 1);
const poiHelpers = [
  indexDecl,
  sliceFn("distanceMeters"),
  sliceFn("nearestStopNameWide"),
  sliceFn("poiMatchKey"),
  sliceFn("poiEntryKeys"),
  sliceFn("poiIndexFor"),
  sliceFn("poiRankFor"),
  sliceFn("applyPoiPlaceHints"),
].join("\n");
const searchPoiPlaces = new Function("loadPoiData", "normalize", "poiLabel", "data",
  `${poiHelpers}\n${poiFnSource}\nreturn searchPoiPlaces;`,
)(async () => poiData, normalize, (name, branch) => (branch ? `${name} ${branch}` : name), { stops });
const localFnStart = html.indexOf("async function searchLocalPlaces");
assert.ok(localFnStart >= 0, "searchLocalPlaces が無い");
const localFnSource = html.slice(localFnStart, html.indexOf("\n}\n", localFnStart) + 3);
const searchLocalPlaces = new Function("searchPoiPlaces", "searchStopPlaces",
  `${localFnSource}\nreturn searchLocalPlaces;`,
)(searchPoiPlaces, searchStopPlaces);

const names = results => results.map(place => place.name);

// --- 県外のバス停が行き先候補に出る ---
assert.deepEqual(names(await searchStopPlaces("博多駅")), ["博多バスターミナル（高速）"],
  "「博多駅」はバス停名と少しずれても博多バスターミナル（高速）に届く");
assert.deepEqual(names(await searchStopPlaces("はかたえき")), ["博多バスターミナル（高速）"],
  "読み（ひらがな）でも同じく届く");
assert.deepEqual(names(await searchStopPlaces("博多")), ["博多バスターミナル（高速）"]);
assert.ok(names(await searchStopPlaces("天神")).includes("西鉄天神高速バスターミナル"),
  "「天神」で西鉄天神高速バスターミナルが出る");
assert.deepEqual(names(await searchStopPlaces("福岡空港")),
  ["福岡空港国内線ターミナル", "福岡空港国際線ターミナル"]);
assert.ok(names(await searchStopPlaces("大分駅")).includes("要町（大分駅）"),
  "「大分駅」で大分駅のバス停（要町）が出る");
assert.equal(names(await searchStopPlaces("別府駅"))[0], "別府駅前本町");
assert.equal(names(await searchStopPlaces("延岡駅"))[0], "延岡駅");

// --- 同名の別バス停（監査ラウンド7・A6） ---
// 座標が離れた同名のバス停は畳まず両方を候補に残し、ごく近い
// 同名だけを同一地点として1件にまとめる。
{
  const synthStops = [
    { id: "a:1", name: "同名原", lat: 32.80, lon: 130.70 },
    { id: "a:2", name: "同名原", lat: 32.90, lon: 130.85 },
    { id: "a:3", name: "同名原", lat: 32.8001, lon: 130.7001 },
  ];
  const synthSearch = synthStops.map(stop => ({
    stop,
    search: normalize(stop.name),
    nameKey: normalize(stop.name),
    yomiKey: "",
  }));
  const synthSearchStopPlaces = new Function("stopSearch", "normalize", "ensureGeo",
    `${tierSource}\n${categoriesSource}\n${sliceFn("distanceMeters")}\n${fnSource}\nreturn searchStopPlaces;`,
  )(synthSearch, normalize, async () => {});
  const results = await synthSearchStopPlaces("同名原");
  assert.equal(results.length, 2, "離れた同名のバス停は2件とも候補に残る");
  assert.deepEqual(results.map(place => [place.lat, place.lon]),
    [[32.80, 130.70], [32.90, 130.85]], "近い方の重複だけが畳まれる");
}

// --- 候補の形（座標つき・同一地点の同名は1つ・最大5件） ---
for (const query of ["博多駅", "天神", "大分駅", "熊本駅"]) {
  const results = await searchStopPlaces(query);
  assert.ok(results.length >= 1 && results.length <= 5, `「${query}」の候補は1〜5件`);
  // 同名でも別地点なら両方出る（A6）。同一地点（100m以内）の同名
  // 重複だけが無いことを確かめる。
  for (let i = 0; i < results.length; i++) {
    for (let j = i + 1; j < results.length; j++) {
      if (results[i].name !== results[j].name) continue;
      const apart = Math.abs(results[i].lat - results[j].lat) + Math.abs(results[i].lon - results[j].lon);
      assert.ok(apart > 0.001, `「${query}」に同一地点の同名重複がある`);
    }
  }
  for (const place of results) {
    assert.ok(Number.isFinite(place.lat) && Number.isFinite(place.lon),
      `「${query}」の候補 ${place.name} に座標がある`);
    assert.equal(place.display_name, place.name, "候補は場所と同じ形（display_name）を持つ");
  }
}

// --- 汎用語・種類の言葉はバス停候補で塞がない（従来の地名検索に進ませる） ---
assert.deepEqual(await searchStopPlaces("病院"), [], "カテゴリの言葉（病院）は対象外");
assert.deepEqual(await searchStopPlaces("駅"), [], "カテゴリの言葉（駅）は対象外");
assert.deepEqual(await searchStopPlaces(""), [], "空の検索語は対象外");

// --- 県内のバス停も行き先に選べる ---
assert.equal(names(await searchStopPlaces("熊本駅"))[0], "熊本駅前");
assert.equal(names(await searchStopPlaces("桜町"))[0], "桜町バスターミナル");

// --- 統合検索: 施設とバス停を両方探し、一致の強さで並べる ---
// 施設の弱い一致がバス停の強い一致を隠さないこと。
assert.deepEqual(names(await searchLocalPlaces("博多")), ["博多バスターミナル（高速）"],
  "「博多」は博多バスターミナル（高速）が先頭に出る");
assert.deepEqual(names(await searchLocalPlaces("博多駅")), ["博多バスターミナル（高速）"]);
assert.deepEqual(names(await searchLocalPlaces("はかた")), ["博多バスターミナル（高速）"]);
{
  const merged = names(await searchLocalPlaces("すずかけ台"));
  assert.equal(merged[0], "すずかけ台",
    "「すずかけ台」はバス停の完全一致が施設の前方一致（保育園）より上に出る");
  assert.ok(merged.includes("すずかけ台保育園"), "施設の候補も消えずに残る");
}
{
  const merged = names(await searchLocalPlaces("ゆめタウン"));
  assert.equal(merged[0], "ゆめタウン", "施設の完全一致は従来どおり先頭");
  assert.ok(merged.includes("ゆめタウン光の森"), "バス停の候補も一緒に出る");
}
{
  const merged = names(await searchLocalPlaces("ひばり"));
  assert.equal(merged[0], "ひばり保育園", "同じ強さ（前方一致）では施設が先（従来の出方を維持）");
  assert.ok(merged.some(name => name.startsWith("ひばりヶ丘")), "バス停の前方一致も出る");
}
assert.deepEqual(names(await searchLocalPlaces("福岡空港")),
  ["福岡空港国内線ターミナル", "福岡空港国際線ターミナル"],
  "バス停だけの結果は従来どおりの並び");
// 郵便局の収録が増えたため、大牟田の桜町にある郵便局も弱い候補
// （部分一致）として後ろに付く。先頭は従来どおりバスターミナル。
assert.deepEqual(names(await searchLocalPlaces("桜町")),
  ["桜町バスターミナル", "大牟田桜町郵便局"]);
assert.deepEqual(names(await searchLocalPlaces("病院")), names(await searchPoiPlaces("病院")),
  "カテゴリの言葉ではバス停候補は混ざらない");
assert.deepEqual(await searchLocalPlaces("スーパー"), [],
  "同梱のどちらにも無ければ空（従来の地名検索に進む）");
{
  // 片方の検索が失敗しても、もう片方の候補は出る。
  const resilient = new Function("searchPoiPlaces", "searchStopPlaces",
    `${localFnSource}\nreturn searchLocalPlaces;`,
  )(searchPoiPlaces, async () => { throw new Error("geo load failed"); });
  assert.deepEqual(names(await resilient("福田病院")), names(await searchPoiPlaces("福田病院")),
    "バス停側が失敗しても施設の候補は出る");
  const resilient2 = new Function("searchPoiPlaces", "searchStopPlaces",
    `${localFnSource}\nreturn searchLocalPlaces;`,
  )(async () => { throw new Error("poi load failed"); }, searchStopPlaces);
  assert.deepEqual(names(await resilient2("博多")), ["博多バスターミナル（高速）"],
    "施設側が失敗してもバス停の候補は出る");
}

// --- 配線: 行き先検索は統合検索（searchLocalPlaces）を使い、
//     それでも無ければ従来の地名検索（キャッシュ→外部）へ進む ---
const localCall = html.indexOf("await withLocalDeadline(searchLocalPlaces(query))");
const cacheCall = html.indexOf("placeCache.get(query)");
assert.ok(localCall >= 0, "行き先検索は searchLocalPlaces を使う");
assert.ok(cacheCall > localCall, "同梱候補でも無ければ従来の地名検索に進む");
assert.ok(localFnSource.includes("searchPoiPlaces(query)") &&
  localFnSource.includes("searchStopPlaces(query)"),
  "searchLocalPlaces は施設とバス停の両方を探す");

// fetch や JSON 本文の読み取りが abort 後も保留されたときに、
// 実際のフォーム送信が検索中の表示を抜けることを確かめる。
const submitSource = sliceBetween('$("place-form").addEventListener("submit",', "\n});");
const searchHelpers = [
  "updateRouteOptionsVisibility",
  "timeoutSignal", "anySignal", "placeSearchSignal", "withLocalDeadline",
  "isAdminAreaResult", "fetchNominatim", "waitPlaceSlot", "overpassQuery",
  "overpassPlaces", "overpassNameSearch", "withPlaceSearchAbort",
].map(name => sliceFn(name, html.includes(`async function ${name}(`)
  ? "async function " : "function ")).join("\n");

for (const stalled of ["fetch", "body", "overpass"]) {
  const nodes = new Map();
  const getNode = id => {
    if (!nodes.has(id)) nodes.set(id, { replaceChildren() {} });
    return nodes.get(id);
  };
  const pending = new Promise(() => {});
  const cache = new Map();
  const timers = [];
  let now = 10000;
  const schedule = (callback, delay) => timers.push({ callback, at: now + delay });
  let submit;
  let stalledSignal;
  getNode("place-form").addEventListener = (_, listener) => { submit = listener; };
  getNode("place-query").value = "ゾロ";
  const factory = new Function("$", "fetch", "pending", "placeCache", "setTimeout", `
    const data = {};
    const overpassEndpoints = ["https://overpass.example/api"];
    const performance = { now: () => 10000 };
    let placeLastRequest = -Infinity;
    let routeDestination, routeOrigin;
    const hideDutyBlock = () => {};
    const clearStatusError = () => {};
    const showStatusError = (status, message) => { status.textContent = message; };
    const beginPlaceSearch = () => new AbortController();
    const searchLocalPlaces = () => pending;
    const poiCategoryWordMatch = () => null;
    // 実時間を待たず、同梱とオンラインの締切を発火させる。
    const AbortSignal = undefined;
    ${searchHelpers}
    ${submitSource}
  `);
  factory(getNode, async (url, { signal }) => {
    if (stalled === "overpass" && String(url).includes("nominatim")) {
      return { ok: true, json: async () => [] };
    }
    stalledSignal = signal;
    return stalled === "fetch" ? pending : { ok: true, json: () => pending };
  }, pending, cache, schedule);

  getNode("route-time").hidden = getNode("nearby").hidden = true;
  const completion = submit({ preventDefault() {} });
  assert.equal(getNode("route-time").hidden, false, "再検索で時間指定を戻す");
  assert.equal(getNode("nearby").hidden, false);
  assert.equal(getNode("nearby-heading").hidden, true, "行き先が未選択の間は見出しを出さない");
  while (timers.length) {
    timers.sort((a, b) => a.at - b.at);
    const { callback, at } = timers.shift();
    now = at;
    callback();
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(stalledSignal?.aborted, true, `${stalled}: 通信の中断を確認`);
  assert.match(getNode("place-status").textContent, /地名検索に時間がかかりました/,
    `${stalled}: 中断後も検索中の表示が残る`);
  await completion;
  assert.equal(cache.has("ゾロ"), false, `${stalled}: 時間切れの結果をキャッシュしない`);
}

console.log("test-destsearch: ok");
