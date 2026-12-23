import { strictElements } from "./strict-elements.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";

const run = promisify(execFile);
const publicDir = new URL("../public/", import.meta.url);
const site = "https://norukuma.com";
const stops = JSON.parse(await readFile(new URL("stop-pages.json", import.meta.url), "utf8"));
assert.equal(stops.length, 100);
assert.equal(new Set(stops.map(({ slug }) => slug)).size, 100);
const { slug: miyoshiSlug, yomi: miyoshiYomi } = stops.find(({ name }) => name === "御代志");
assert.equal(miyoshiSlug, "miyoshi");
assert.equal(miyoshiYomi, "みよし");
const read = path => readFile(new URL(path, publicDir), "utf8");
const files = stops.map(({ slug }) => `stop/${slug}/index.html`);
files.push("stop/index.html", "stop/stop-board.js", "sitemap.xml");

const tempDir = await mkdtemp(join(tmpdir(), "busdoko-stop-pages-"));
const tempRoot = pathToFileURL(tempDir + sep);
const original = [];
try {
  await mkdir(new URL("tools/", tempRoot));
  await mkdir(new URL("public/", tempRoot));
  const inputs = [
    "tools/build-stop-pages.mjs",
    "tools/stop-pages.json",
    "public/data.json",
    "public/poi.json",
    "public/trip-map.json",
  ];
  await Promise.all(inputs.map(path => copyFile(
    new URL(`../${path}`, import.meta.url),
    new URL(path, tempRoot),
  )));
  await run(process.execPath, [fileURLToPath(new URL("tools/build-stop-pages.mjs", tempRoot))]);
  for (const path of files) {
    const committed = await readFile(new URL(path, publicDir));
    const generated = await readFile(new URL(`public/${path}`, tempRoot));
    assert.ok(committed.equals(generated), `public/${path} が再生成結果と一致しません`);
    original.push(committed.toString("utf8"));
  }
} finally {
  await rm(tempDir, { recursive: true, force: true });
}
assert.deepEqual((await readdir(new URL("stop/", publicDir))).sort(), [...stops.map(({ slug }) => slug), "index.html", "stop-board.js"].sort());
const source = JSON.parse(await read("data.json"));
assert.ok(typeof source.version === "string" && source.version.length > 0);
for (const [index, path] of files.entries()) {
  if (!path.endsWith(".html")) continue;
  const versions = original[index].split("\n").filter(line => line.includes('name="busdoko-data-version"'));
  assert.deepEqual(versions, [`<meta name="busdoko-data-version" content="${source.version}">`], path);
}
const tripMap = JSON.parse(await read("trip-map.json"));
for (const [index, { slug, name, yomi, lat, lon }] of stops.entries()) {
  const page = original[index];
  assert.ok(page.includes(`<h1 class="stopname">${name}</h1>`));
  assert.ok(page.includes(`<title>${name}のバス あと何分・時刻表 | Kumamoto BusDoko</title>`));
  const url = `${site}/stop/${slug}/`;
  assert.ok(page.includes(`<link rel="canonical" href="${url}">`));
  const structuredData = page.match(/<script type="application\/ld\+json">(.+)<\/script>/);
  assert.ok(structuredData, slug);
  const matchingStops = source.stops.filter(stop => stop.name === name);
  assert.ok(page.includes(`<p class="yomi">${yomi}</p>`), slug);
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
  for (const type of ["平日", "土曜", "日曜・祝日"]) assert.ok(page.includes(`<h2>時刻表（${type}）</h2>`));
  assert.equal([...page.matchAll(/<h[23]>主な行き先<\/h[23]>/g)].length, 3);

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
  assert.ok(byType.every(indices => indices.every(group => groups[group])), slug);
  const formatTime = minute => `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")}`;
  for (const [label, end] of [["始発", 0], ["終バス", -1]]) {
    const times = byType.map(indices => {
      const minutes = indices.flatMap(group => departures[group].map(([minute]) => minute)).sort((a, b) => a - b);
      return minutes.length ? formatTime(minutes.at(end)) : "運行なし";
    });
    const pattern = new RegExp(`<div class="k">${label}</div><div class="v">([^<]+)</div>`, "g");
    assert.deepEqual([...page.matchAll(pattern)].map(([, time]) => time), times, slug);
  }
  const weekdayHeads = new Set(byType[0].flatMap(group => departures[group].map(([, head]) => head)));
  assert.equal([...page.matchAll(/<div class="row">/g)].length, Math.min(5, weekdayHeads.size), slug);
}

const [indexPage, boardScript, sitemap] = original.slice(-3);
assert.ok(indexPage.includes(`<link rel="canonical" href="${site}/stop/">`));
assert.ok(indexPage.includes('<a class="cta" href="/">トップページ</a>'));
const indexLinks = html => [...html.matchAll(/<a class="row" href="\/stop\/([^/]+)\/"><div>([^<]+)<br><span class="cnt">([^<]+)<\/span><\/div><\/a>/g)]
  .map(([, slug, name, reading]) => ({ slug, name, reading }));
const sections = [...indexPage.matchAll(/<section class="card">\s*<h2>([^<]+)<\/h2>\s*<ul>([\s\S]*?)<\/ul>\s*<\/section>/g)];
const expectedRows = [
  ["あ行", /^[ぁ-お]/], ["か行", /^[か-こゕゖ]/], ["さ行", /^[さ-そ]/],
  ["た行", /^[た-と]/], ["な行", /^[な-の]/], ["は行", /^[は-ほ]/],
  ["ま行", /^[ま-も]/], ["や行", /^[ゃ-よ]/], ["ら行", /^[ら-ろ]/],
];
assert.deepEqual(sections.map(([, label]) => label), expectedRows.map(([label]) => label));
assert.ok(!indexPage.includes("<h2>わ行</h2>"));
const readings = stops.map(({ slug, name, yomi }) => ({
  slug, name, reading: yomi.normalize("NFKC").split("(")[0],
}));
const expectedLinks = expectedRows.flatMap(([label, initial], index) => {
  const links = readings.filter(({ reading }) => initial.test(reading.normalize("NFD")))
    .sort((a, b) => a.reading.localeCompare(b.reading, "ja"))
    .map(({ slug, name, reading }) => ({ slug, name, reading }));
  assert.ok(links.length, label);
  assert.deepEqual(indexLinks(sections[index][2]), links, label);
  return links;
});
assert.deepEqual(indexLinks(indexPage), expectedLinks);
assert.deepEqual(expectedLinks.map(({ slug }) => slug).sort(), stops.map(({ slug }) => slug).sort());
assert.deepEqual([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url), [
  `${site}/`, `${site}/stop/`, ...stops.map(({ slug }) => `${site}/stop/${slug}/`),
]);

// 平日の運休と臨時便、日付をまたぐ便、遅れの取得失敗をブラウザーの代わりに再現する。
const today = Date.parse("2026-12-10T00:00:00+09:00");
let now = today + 30 * 60000;
let fail = false;
const requests = [];
let refresh;
const createElement = tag => ({
  tag,
  className: "",
  children: [],
  label: "",
  append(...children) { this.children.push(...children); },
  replaceChildren(...children) { this.label = ""; this.children = children; },
  get textContent() { return this.label + this.children.map(child => child.textContent).join(""); },
  set textContent(label) { this.label = label; this.children = []; },
});
const board = createElement("div");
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
  getElementById: strictElements({
    "stop-board": board, "stop-data": { textContent: JSON.stringify(fixture) },
  }),
  createElement,
  addEventListener: (type, handler) => {
    assert.equal(type, "visibilitychange");
    assert.equal(typeof handler, "function");
  },
};
assert.throws(() => document.getElementById("unknown"), /未知のID: unknown/);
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
assert.equal(board.children[0].textContent, "11分深夜方面24:40 発");
assert.deepEqual(board.children[1].children.map(item => item.textContent), [
  "そのつぎ 定刻 8:01臨時方面",
  "さらに 452分臨時方面",
]);
assert.doesNotMatch(board.textContent, /朝方面|8:02/);
document.hidden = true;
await refresh();
assert.equal(requests.length, 1);
document.hidden = false;
fail = true;
await refresh();
assert.equal(board.children[0].textContent, "24:40深夜方面定刻");
assert.deepEqual(board.children[1].children.map(item => item.textContent), [
  "そのつぎ 定刻 8:00臨時方面",
  "さらに 定刻 8:01臨時方面",
]);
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
assert.equal(board.children[1].children[0].textContent, "そのつぎ 1分臨時方面");

console.log("OK 停留所ページ100件、一覧1件、サイトマップ102件、再生成と発車表示");
