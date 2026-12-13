// 看板の小見出しの下に出す、日本時間の今日の利用回数を確認する。
process.env.TZ = "UTC";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker, { RtStore, visitsWeekTotal, VISITS_WEEK_DAYS } from "../src/worker.js";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const homeSource = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

// --- 直近7日の合計：窓は今日を含む7暦日 ---
assert.equal(VISITS_WEEK_DAYS, 7, "窓は7日");
const today = "20261207";
assert.equal(visitsWeekTotal({
  "20261207": { total: 5, refs: {} },
  "20261206": { total: 31, refs: {} },
  "20261205": { total: 23, refs: {} },
  "20261201": { total: 10, refs: {} },
}, today), 69, "今日から6日前までを合計する");
assert.equal(visitsWeekTotal({
  "20261130": { total: 99, refs: {} },
  "20261207": { total: 5, refs: {} },
}, today), 5, "7日前（窓の外）は数えない");
assert.equal(visitsWeekTotal({
  "20261208": { total: 7, refs: {} },
  "20261207": { total: 5, refs: {} },
}, today), 5, "未来の日は数えない");
assert.equal(visitsWeekTotal({}, today), null, "記録が無ければ null（出さない）");
assert.equal(visitsWeekTotal(null, today), null, "集計そのものが無ければ null");
assert.equal(visitsWeekTotal({
  "20261101": { total: 40, refs: {} },
}, today), null, "窓の外の記録だけなら null");

// 日本時間の年越し前後で、保存済みの件数と当日の増分を確認する。
const storage = {
  async get(key) {
    assert.equal(key, "meta");
    return { visits: { days: { "20261231": { total: 5, refs: { direct: 5 } } } } };
  },
  async list() { return new Map(); },
};
const store = new RtStore({ storage }, {});
const env = { RT_STORE: { idFromName: name => name, get: () => store } };
async function fetchVisits() {
  const response = await worker.fetch(new Request("https://norukuma.com/api/visits"), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  return response.json();
}

const originalNow = Date.now;
try {
  Date.now = () => Date.parse("2026-12-31T14:59:59.999Z");
  store.countVisit("direct");
  assert.deepEqual(await fetchVisits(), { week: 6, today: 6 });
  assert.equal((await fetchVisits()).today, store.visitsSnapshot().days["20261231"].total);

  Date.now = () => Date.parse("2026-12-31T15:00:00.000Z");
  assert.deepEqual(await fetchVisits(), { week: 6, today: null });
  store.countVisit("direct");
  const visits = await fetchVisits();
  assert.deepEqual(visits, { week: 7, today: 1 });
  assert.equal(visits.today, store.visitsSnapshot().days["20270101"].total);
} finally {
  Date.now = originalNow;
}

// --- 配線：置き場所はヘッダー（看板の小見出しの下） ---
assert.ok(pageHtml.includes('id="usage-week"'),
  "使われ具合の置き場（#usage-week）が index.html にない");
assert.ok(pageHtml.indexOf('class="led-sub"') < pageHtml.indexOf('id="usage-week"'),
  "使われ具合は看板の小見出しの下に置く");
assert.ok(pageHtml.indexOf('id="usage-week"') < pageHtml.indexOf("<main"),
  "使われ具合はヘッダー側（<main> より前）に置く");
assert.ok(!pageHtml.includes('<section id="usage-week"'),
  "旧置き場所（現在地付近のバス直下のセクション）は残さない（二重に出さない）");
assert.ok(/id="usage-week"[^>]*\shidden>/.test(pageHtml),
  "初期状態では隠す（数字が取れた時だけ出す）");

// home.js の表示処理を実行し、週合計があっても当日分だけを描く。
const usageSource = homeSource.slice(
  homeSource.indexOf("let usageToday"),
  homeSource.indexOf("function weatherMarksFor"),
);
const box = {
  hidden: true,
  children: [],
  replaceChildren(...children) { this.children = children; },
};
let payload = { week: 5000, today: 1234 };
let requests = 0;
const loadUsageToday = new Function("$", "getJson", "element", "simpleMode",
  `${usageSource}\nreturn loadUsageToday;`);
const args = [
  id => { assert.equal(id, "usage-week"); return box; },
  async url => {
    assert.equal(url, "/api/visits");
    requests++;
    if (payload instanceof Error) throw payload;
    return payload;
  },
  (tag, text) => ({ tag, text }),
];
const load = loadUsageToday(...args, false);
for (const missing of [{ week: 5000 }, { today: null }, { today: 0 }, { today: "5" },
  new Error("offline")]) {
  payload = { week: 5000, today: 1234 };
  await load();
  assert.equal(box.hidden, false);
  assert.deepEqual(box.children, [{ tag: "strong", text: "1,234" }]);
  payload = missing;
  await load();
  assert.equal(box.hidden, true);
  assert.deepEqual(box.children, []);
}

const previousRequests = requests;
await loadUsageToday(...args, true)();
assert.equal(requests, previousRequests, "かんたんモードでは取得しない");
assert.equal(box.hidden, true);
assert.ok(css.includes("body.simple-mode .usage-week"),
  "かんたんモードでは CSS でも隠す");

console.log("test-usageweek: ok");
