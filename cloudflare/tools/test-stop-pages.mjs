import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";

const run = promisify(execFile);
const publicDir = new URL("../public/", import.meta.url);
const generator = fileURLToPath(new URL("./build-stop-pages.mjs", import.meta.url));
const site = "https://norukuma.com";
const stops = new Map([
  ["tsumachi-suji", "通町筋"],
  ["sakuramachi-bus-terminal", "桜町バスターミナル"],
  ["shiyakusho-mae", "市役所前（熊本）"],
  ["suidocho", "水道町"],
  ["kumamoto-eki-mae", "熊本駅前"],
  ["suizenji-eki-dori", "水前寺駅通り"],
  ["kuhonji-kosaten", "九品寺交差点"],
  ["miso-tenjin", "味噌天神（電車通り）"],
  ["kotsukyoku-mae", "交通局前"],
  ["suizenji-koen-mae", "水前寺公園前（電車通り）"],
]);
const read = path => readFile(new URL(path, publicDir), "utf8");
const files = [...stops.keys()].map(slug => `stop/${slug}/index.html`);
files.push("stop/stop-board.js", "sitemap.xml");

await run(process.execPath, [generator]);
const original = await Promise.all(files.map(read));
assert.deepEqual((await readdir(new URL("stop/", publicDir))).sort(), [...stops.keys(), "stop-board.js"].sort());
const source = JSON.parse(await read("data.json"));
const tripMap = JSON.parse(await read("trip-map.json"));
for (const [index, [slug, name]] of [...stops].entries()) {
  const page = original[index];
  assert.ok(page.includes(`<h1>${name}</h1>`));
  assert.ok(page.includes(`<title>${name}のバス あと何分・時刻表 | Kumamoto BusDoko</title>`));
  const url = `${site}/stop/${slug}/`;
  assert.ok(page.includes(`<link rel="canonical" href="${url}">`));
  const structuredData = page.match(/<script type="application\/ld\+json">(.+)<\/script>/);
  assert.ok(structuredData, slug);
  const matchingStops = source.stops.filter(stop => stop.name === name);
  const { lat, lon } = matchingStops[0];
  assert.ok(Number.isFinite(lat) && Number.isFinite(lon), slug);
  assert.deepEqual(JSON.parse(structuredData[1]), {
    "@context": "https://schema.org",
    "@type": "BusStop",
    name,
    url,
    geo: { "@type": "GeoCoordinates", latitude: lat, longitude: lon },
  });
  assert.ok(page.includes('<a href="/">トップページ</a>'), slug);
  assert.ok(page.includes(`href="${site}/?name=${encodeURIComponent(name)}"`));
  for (const type of ["平日", "土曜", "日曜・祝日"]) assert.ok(page.includes(`<h3>${type}</h3>`));
  assert.equal([...page.matchAll(/始発 \d+:\d{2} ／ 終バス \d+:\d{2}/g)].length, 3);
  assert.equal([...page.matchAll(/<h4>主な行き先<\/h4>/g)].length, 3);
  const embedded = page.match(/<script type="application\/json" id="stop-data">(.+)<\/script>/);
  assert.ok(embedded, slug);
  const { departures, heads, stopIds, feedTrips, groups, byType } = JSON.parse(embedded[1]);
  const matchingIds = matchingStops.map(stop => stop.id);
  assert.deepEqual(stopIds, matchingIds);
  let rowCount = 0;
  for (const [group, rows] of Object.entries(departures)) {
    assert.deepEqual(groups[group], source.groups[group]);
    for (const [minute, head, stop, trip] of rows) {
      assert.ok(heads[head]);
      assert.ok(source.times[stopIds[stop]][group].some(row => row[0] === minute && row[3] === trip));
      assert.deepEqual(feedTrips[trip], tripMap.entries[trip].map(([feedId]) => feedId));
      rowCount++;
    }
  }
  assert.equal(rowCount, matchingIds.flatMap(id => Object.values(source.times[id])).flat().length);
  assert.ok(Object.values(feedTrips).some(ids => ids.length));
  assert.equal(byType.length, 3);
  assert.ok(byType.every(indices => indices.length && indices.every(group => groups[group])));
}

const [boardScript, sitemap] = original.slice(-2);
assert.deepEqual([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url), [
  `${site}/`, ...[...stops.keys()].map(slug => `${site}/stop/${slug}/`),
]);
await run(process.execPath, [generator]);
assert.deepEqual(await Promise.all(files.map(read)), original);

// 平日の運休と臨時便、日付をまたぐ便、遅れの取得失敗をブラウザーの代わりに再現する。
const today = Date.parse("2026-12-10T00:00:00+09:00");
let now = today + 30 * 60000;
let fail = false;
const requests = [];
let refresh;
const board = { replaceChildren(list) { this.textContent = list.items.map(item => item.textContent).join("\n"); } };
const base = { start: "20261201", end: "20261231", mask: "1111100", add: [], rem: [] };
const fixture = {
  groups: {
    0: { ...base, rem: ["20261210"] },
    1: { ...base, mask: "0000000", add: ["20261210"] },
  },
  departures: {
    0: [[1480, 0, 0, 1], [360, 1, 0, 2]],
    1: Array.from({ length: 9 }, (_, index) => [480 + index, 2, 0, 3 + index]),
  },
  heads: ["深夜", "朝", "臨時"],
  stopIds: ["operator:stop"],
  feedTrips: Object.fromEntries(Array.from({ length: 11 }, (_, index) => [index + 1, [`feed:${index + 1}`]])),
};
const document = {
  hidden: false,
  getElementById: id => id === "stop-board" ? board : { textContent: JSON.stringify(fixture) },
  createElement: () => ({ items: [], append(item) { this.items.push(item); } }),
  addEventListener: (type, handler) => {
    assert.equal(type, "visibilitychange");
    assert.equal(typeof handler, "function");
  },
};
const openBoard = () => runInNewContext(boardScript, {
  document,
  Date: class extends Date { static now() { return now; } },
  AbortSignal,
  setInterval: (callback, interval) => {
    assert.equal(interval, 30000);
    refresh = callback;
  },
  fetch: async url => {
    assert.equal(url.split("?")[0], "/api/rt");
    const ids = new URL(url, site).searchParams.get("trips").split(",");
    requests.push(ids);
    if (fail) throw new Error("offline");
    return new Response(JSON.stringify({ trips: {
      "feed:1": { date: "20261209", delayAt: now / 1000, stops: { stop: { delay: 59 } } },
      "feed:3": { date: "20261210", delayAt: now / 1000, stops: { stop: { dep: today / 1000 + 482 * 60 } } },
    } }));
  },
});
openBoard();
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(requests[0], ["feed:1", "feed:3", "feed:4", "feed:5", "feed:6", "feed:7", "feed:8", "feed:9"]);
assert.match(board.textContent, /深夜方面 · 定刻 24:40 · あと11分 · 定刻通り/);
assert.match(board.textContent, /臨時方面 · 定刻 8:00 .*約2分遅れ/);
assert.equal(board.textContent.split("\n").length, 8);
assert.doesNotMatch(board.textContent, /朝方面/);
document.hidden = true;
await refresh();
assert.equal(requests.length, 1);
document.hidden = false;
fail = true;
await refresh();
assert.doesNotMatch(board.textContent, /約2分遅れ/);
assert.match(board.textContent, /深夜方面 · 定刻 24:40$/m);
assert.doesNotMatch(board.textContent, /定刻通り|あと/);
now = today + 10 * 3600000;
await refresh();
assert.match(board.textContent, /本日の運行は終了しました。翌日の始発は 6:00（朝方面）/);
assert.equal(requests.length, 2);

// Open a new page after the scheduled time with no cached predictions.
now = today + 481 * 60000;
fail = false;
openBoard();
await new Promise(resolve => setImmediate(resolve));
assert.equal(requests.length, 3);
assert.ok(requests.at(-1).includes("feed:3"), "定刻後に初めて表示した便のIDも照会する");
assert.match(board.textContent, /臨時方面 · 定刻 8:00 .*約2分遅れ/);

console.log("OK 停留所ページ10件、サイトマップ11件、再生成と発車表示");
