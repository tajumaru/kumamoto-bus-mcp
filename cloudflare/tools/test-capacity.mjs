// public/index.html の「時刻表キャッシュの掃除」（容量改善）のテスト。
// 時刻表の版に紐づく大きなファイル（分割ファイル・本体 data.json・運賃・
// 対応表）は SW のデータキャッシュに残り続ける。ダイヤ改正で時刻表が
// 差し替わると、旧版の分割ファイルが版不一致→本体（約19MB）取り直しに
// 化けるうえ、旧版の分が端末に残り続けた。あわせて、本体と分割ファイルの
// 二重保持（合計で最大約37MB）を片方に寄せる掃除が入ったので、その対象
// 範囲と保持ルールを固定する：
// - 指紋の変化を検知したら、版に紐づく分を全部消す（軽量データは残す）。
// - 本体採用時は本体だけ残す。分割ファイルが正常な時は本体を消す。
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
  };
}

// Cache Storage の最小の偽物。URL の集合だけを持つ。
function makeCaches() {
  const urls = new Set();
  const cache = {
    keys: async () => [...urls].map(url => ({ url })),
    delete: async request => { urls.delete(typeof request === "string" ? request : request.url); },
  };
  return {
    open: async () => cache,
    seed: paths => paths.forEach(path => urls.add(`https://example.test${path}`)),
    paths: () => [...urls].map(url => new URL(url).pathname).sort(),
  };
}

const factory = new Function(
  "localStorage",
  "caches",
  "const els = {\n" +
  "  'data-update-text': { textContent: '' },\n" +
  "  'data-update': { hidden: true },\n" +
  "  'data-period': { textContent: '' },\n" +
  "};\n" +
  "const $ = id => els[id];\n" +
  "let data = null;\n" +
  `${sliceFunction("dataLastDayText")}\n` +
  `${sliceLine("const dataFingerprintKey")}` +
  `${sliceFunction("dataFingerprint")}\n` +
  `${sliceLine("const dataCacheName")}` +
  `${sliceLine("const versionedDataPath")}` +
  `${sliceFunction("deleteDataCacheEntries")}\n` +
  `${sliceFunction("purgeVersionedDataCache")}\n` +
  `${sliceLine("let fullTimetableCacheDropped")}` +
  `${sliceFunction("dropFullTimetableCache")}\n` +
  `${sliceFunction("checkDataUpdate")}\n` +
  "return { setData: d => { data = d; }, checkDataUpdate, purgeVersionedDataCache, dropFullTimetableCache };",
);

const validGroups = [{ start: "20261202", end: "20270306" }];
const baseData = groups => ({ groups, stops: [], tripCount: 10, trips: [] });

const versionedPaths = [
  "/data.json", "/fares.json", "/trip-map.json", "/route-map.json",
  "/arrivals-chunks/arrivals-3.json",
  "/times-chunks/times-3.json", "/times-chunks/times-31.json",
  "/trips-chunks/trips-0.json", "/trips-chunks/trips-255.json",
];
const keptPaths = ["/stops-lite.json", "/stops-routes.json", "/stops-geo.json", "/poi.json"];

async function flush() {
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
}

// --- 指紋の変化で、版に紐づく分が全部消え、軽量データは残る ---
{
  const storage = makeStorage();
  storage.setItem("kumamoto-bus-data-fingerprint", "old-fingerprint");
  const caches = makeCaches();
  caches.seed([...versionedPaths, ...keptPaths]);
  const env = factory(storage, caches);
  env.setData(baseData(validGroups));
  env.checkDataUpdate();
  await flush();
  assert.deepEqual(caches.paths(), keptPaths.slice().sort(),
    "時刻表が差し替わったら版に紐づくキャッシュを全部消し、軽量データは残す");
}

// --- 指紋が同じなら何も消さない ---
{
  const storage = makeStorage();
  const caches = makeCaches();
  caches.seed([...versionedPaths, ...keptPaths]);
  const env = factory(storage, caches);
  env.setData(baseData(validGroups));
  env.checkDataUpdate(); // 初回は指紋を保存するだけ
  await flush();
  assert.deepEqual(caches.paths(), [...versionedPaths, ...keptPaths].sort(),
    "初回（指紋の保存だけ）では消さない");
  env.checkDataUpdate(); // 指紋が同じ
  await flush();
  assert.deepEqual(caches.paths(), [...versionedPaths, ...keptPaths].sort(),
    "指紋が同じなら消さない");
}

// --- 本体採用時：本体だけ残して他を消す ---
{
  const caches = makeCaches();
  caches.seed([...versionedPaths, ...keptPaths]);
  const env = factory(makeStorage(), caches);
  env.purgeVersionedDataCache("/data.json");
  await flush();
  assert.deepEqual(caches.paths(), ["/data.json", ...keptPaths].sort(),
    "本体採用時は本体だけを残す");
}

// --- 分割ファイルが正常な時：本体だけを消す ---
{
  const caches = makeCaches();
  caches.seed([...versionedPaths, ...keptPaths]);
  const env = factory(makeStorage(), caches);
  env.dropFullTimetableCache();
  await flush();
  assert.deepEqual(caches.paths(), versionedPaths.filter(p => p !== "/data.json").concat(keptPaths).sort(),
    "分割ファイル側に一本化する時は本体だけを消す");
  // 2回目以降は走らない（セッション中1回だけ）。消した分が戻ることもない。
  env.dropFullTimetableCache();
  await flush();
  assert.ok(!caches.paths().includes("/data.json"));
}

console.log("test-capacity: ok");
