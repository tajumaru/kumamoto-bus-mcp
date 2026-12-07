// 行政区域の境界を、行き先の候補に出さないことのテスト。
// Nominatim は区域名の検索で区・市町村の境界（category=boundary）を
// 返し、その代表点は区域のだいたいの中心でしかない。実際に熊本市の
// 5区が候補ボタンとして並び、近くのバス停一覧の上を5行も埋めた
// （2026-12-08 実機報告）。本人の「区の絞り込みを消す」決定により、
// オンライン地名検索（Nominatim と Overpass の両方）で区域そのもの
// を候補から外す。施設・駅など実際の場所は従来どおり残ること。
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
const poiJs = await readFile(new URL("../public/js/poi.js", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

function sliceAsyncFunction(name) {
  const start = html.indexOf(`async function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

const factory = new Function(
  sliceFunction("timeoutSignal") +
  sliceFunction("anySignal") +
  sliceFunction("isAdminAreaResult") +
  sliceAsyncFunction("fetchNominatim") +
  sliceFunction("overpassPlaces") +
  "\nreturn { isAdminAreaResult, fetchNominatim, overpassPlaces };",
);
const { isAdminAreaResult, fetchNominatim, overpassPlaces } = factory();

// --- 判定そのもの ---
assert.equal(isAdminAreaResult({ category: "boundary", type: "administrative", addresstype: "suburb", name: "中央区" }), true,
  "区の境界が区域と判定されない");
assert.equal(isAdminAreaResult({ category: "boundary", type: "administrative", addresstype: "city", name: "熊本市" }), true,
  "市の境界が区域と判定されない");
assert.equal(isAdminAreaResult({ class: "boundary", type: "administrative", name: "東区" }), true,
  "class 表記の境界が区域と判定されない");
assert.equal(isAdminAreaResult({ category: "amenity", type: "townhall", name: "熊本市役所" }), false,
  "市役所（施設）が区域と判定されている");
assert.equal(isAdminAreaResult({ category: "railway", type: "station", name: "熊本城・市役所前" }), false,
  "駅が区域と判定されている");
assert.equal(isAdminAreaResult(null), false, "null が区域と判定されている");
assert.equal(isAdminAreaResult({}), false, "素性不明の結果が区域と判定されている");

// --- Nominatim の応答から区域だけが落ち、実際の場所が順序どおり残る ---
{
  const fixture = [
    { name: "中央区", category: "boundary", type: "administrative", addresstype: "suburb", lat: "32.8031228", lon: "130.7079265", display_name: "中央区, 熊本市, 熊本県, 日本" },
    { name: "東区", category: "boundary", type: "administrative", addresstype: "suburb", lat: "32.8177", lon: "130.7680", display_name: "東区, 熊本市, 熊本県, 日本" },
    { name: "熊本市役所", category: "amenity", type: "townhall", addresstype: "amenity", lat: "32.80335", lon: "130.70805", display_name: "熊本市役所, 手取本町, 中央区, 熊本市, 熊本県, 日本" },
    { name: "南区", category: "boundary", type: "administrative", addresstype: "suburb", lat: "32.7548", lon: "130.6874", display_name: "南区, 熊本市, 熊本県, 日本" },
    { name: "北区", category: "boundary", type: "administrative", addresstype: "suburb", lat: "32.8893", lon: "130.7019", display_name: "北区, 熊本市, 熊本県, 日本" },
    { name: "西区", category: "boundary", type: "administrative", addresstype: "suburb", lat: "32.7948", lon: "130.6687", display_name: "西区, 熊本市, 熊本県, 日本" },
  ];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => fixture });
  try {
    const results = await fetchNominatim("区", new AbortController().signal);
    assert.deepEqual(results.map(place => place.name), ["熊本市役所"],
      "Nominatim の候補に区が残っている、または実際の場所まで落ちている");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- Overpass でも境界リレーションが落ち、通常の要素は残る ---
{
  const places = overpassPlaces({
    elements: [
      { type: "relation", center: { lat: 32.80312, lon: 130.70792 }, tags: { name: "中央区", type: "boundary", boundary: "administrative" } },
      { type: "relation", center: { lat: 32.8177, lon: 130.7680 }, tags: { name: "東区", boundary: "administrative" } },
      { type: "node", lat: 32.80335, lon: 130.70805, tags: { name: "熊本市役所", amenity: "townhall" } },
      { type: "relation", center: { lat: 32.80500, lon: 130.70500 }, tags: { name: "熊本城", type: "multipolygon", historic: "castle" } },
    ],
  });
  assert.deepEqual(places.map(place => place.display_name), ["熊本市役所", "熊本城"],
    "Overpass の候補に区域が残っている、または通常の要素まで落ちている");
}

// --- 配線（fetchNominatim が判定を通していること） ---
assert.ok(poiJs.includes("results.filter(place => !isAdminAreaResult(place))"),
  "fetchNominatim が区域の除外を通していない");

console.log("test-areafilter: OK（区域の境界を候補に出さない）");
