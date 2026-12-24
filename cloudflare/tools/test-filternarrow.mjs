// public/js/departures.js の絞り込み「候補の相互絞り込み」の回帰テスト。
// 行き先とのりばが独立していた頃は、あり得ない組み合わせ（例：桜町
// バスターミナルで「天草産交行き」×「2のりば」）を選べて0件になった。
// 一方を選んだら、もう一方は実際に組み合わせがある候補だけを有効に
// する判定（platformsServedByHead / headsServedByPlatform）を、対象
// 関数を切り出して合成データで検証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

const factory = new Function(
  "data", "stopsById",
  [
    sliceFunction("viaStopCall"),
    sliceFunction("busMatchesHead"),
    sliceFunction("busPlatform"),
    sliceFunction("platformsServedByHead"),
    sliceFunction("headsServedByPlatform"),
  ].join("\n") +
  "\nreturn { busMatchesHead, busPlatform, platformsServedByHead, headsServedByPlatform };",
);

// 停留所：0・1 は同名ターミナルの 1／2 のりば、2 天草産交、3 木山産交、
// 4 水道町。便は「1のりば→天草」「2のりば→木山」「2のりば→水道町
// 経由→天草」の3本。
const data = {
  stops: [
    { id: "t1", name: "桜町バスターミナル", pf: "1", agency: "a" },
    { id: "t2", name: "桜町バスターミナル", pf: "2", agency: "a" },
    { id: "s-amakusa", name: "天草産交", pf: "", agency: "a" },
    { id: "s-kiyama", name: "木山産交", pf: "", agency: "a" },
    { id: "s-suido", name: "水道町", pf: "", agency: "a" },
  ],
  trips: [
    [[0, 600], [2, 700]],
    [[1, 600], [3, 700]],
    [[1, 800], [4, 850], [2, 900]],
  ],
  heads: ["天草産交", "木山産交", "水道町"],
};
const stopsById = new Map(data.stops.map(stop => [stop.id, stop]));
const env = factory(data, stopsById);

const busAmakusa1 = { head: 0, index: 0, stopId: "t1" }; // 天草行き・1のりば
const busKiyama2 = { head: 1, index: 1, stopId: "t2" };  // 木山行き・2のりば
const busAmakusa2 = { head: 0, index: 2, stopId: "t2" }; // 天草行き・2のりば（水道町経由）
const buses = [busAmakusa1, busKiyama2, busAmakusa2];
const headKeys = ["0", "1", "2"];
const pfKeys = ["1", "2"];

// --- のりばは便から引く ---
assert.equal(env.busPlatform(busAmakusa1), "1");
assert.equal(env.busPlatform(busKiyama2), "2");
assert.equal(env.busPlatform({ head: 0, index: 0, stopId: "unknown" }), "",
  "バス停が引けない便は pf なし（空文字）");

// --- 行き先 → 有効なのりば ---
assert.deepEqual([...env.platformsServedByHead(buses, "0")].sort(), ["1", "2"],
  "天草行きは 1・2 のりば両方から出る");
assert.deepEqual([...env.platformsServedByHead(buses, "1")], ["2"],
  "木山行きは 2 のりばだけ（1 のりばは選べなくなる）");
assert.deepEqual([...env.platformsServedByHead(buses, "2")], ["2"],
  "水道町は 2 のりば発の天草行きが途中で停まるので 2 だけ");

// --- のりば → 有効な行き先 ---
assert.deepEqual([...env.headsServedByPlatform(buses, "1", headKeys)], ["0"],
  "1 のりばからは天草行きだけ（木山・水道町は選べなくなる）");
assert.deepEqual([...env.headsServedByPlatform(buses, "2", headKeys)].sort(), ["0", "1", "2"],
  "2 のりばからは天草・木山と、水道町経由の便があるので水道町も有効");

// --- 双方向の整合：組み合わせが実在することと有効判定が一致する ---
for (const key of headKeys) {
  for (const pf of pfKeys) {
    const exists = buses.some(bus =>
      env.busPlatform(bus) === pf && env.busMatchesHead(bus, key));
    assert.equal(env.platformsServedByHead(buses, key).has(pf), exists,
      `行き先 ${key} × のりば ${pf} の有効判定（行き先→のりば）`);
    assert.equal(env.headsServedByPlatform(buses, pf, headKeys).has(key), exists,
      `行き先 ${key} × のりば ${pf} の有効判定（のりば→行き先）`);
  }
}

// --- 配線：描画側で無効チップを disabled にし、CSS で薄くする ---
const disabledCount = (html.match(/chip\.disabled = true/g) ?? []).length;
assert.equal(disabledCount, 2, "行き先・のりば両方のチップで disabled を付けている");
assert.match(css, /\.chip:disabled\s*\{[^}]*opacity/, "選べないチップは薄く表示する");

// --- 候補集合と実便集合の一致（監査ラウンド7・A7） ---
// のりば候補の母数は行き先チップと同じ chipSource（全便モードでは
// 全便、通常は未来の便）にそろえる。相互絞り込みの母数には
// 高速・特急・空港の絞り込みも反映する。適用中の絞り込みは、対象が
// 母数から消えても行ごと消えず、外す手段が残る。
const departuresJs = scriptParts.join("\n");
assert.ok(departuresJs.includes("new Set(chipSource.map(pfOf)"),
  "のりば候補の母数が行き先チップとそろっていない");
assert.ok(departuresJs.includes(".filter(bus => !expressOnly || routeBadge(bus))"),
  "相互絞り込みの母数に高速・特急・空港の絞り込みが反映されていない");
assert.ok(departuresJs.includes("if (expressOnly || pool.some(bus => routeBadge(bus)))"),
  "高速・特急・空港のトグルが適用中に消える");
assert.ok(departuresJs.includes("chipRows.childElementCount || activeFilters.length"),
  "適用中の条件の行がチップ行の有無で消える");
assert.ok(departuresJs.includes("headFilter !== null && !headRowShown"),
  "チップ行が出ない適用中条件を外す手段がない");

console.log("test-filternarrow: OK（行き先⇔のりばの相互絞り込み）");
