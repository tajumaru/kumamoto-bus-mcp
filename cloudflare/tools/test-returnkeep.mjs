// 「今日の帰り」（一時置きカード）の単体テスト。
// 帰り検索で決まった便を保存できる形に組み立てること（その日限り・
// 翌日に持ち越さない・深夜の帰りだけ翌日3時まで）、失効した予定は
// 読み出し時に消えること、保存と取り消しの往復、そして両モードの
// ホームと帰り検索への配線を検証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const homeSource = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
const simpleSource = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
const routeSource = await readFile(new URL("../public/js/route.js", import.meta.url), "utf8");

function sliceFunction(source, name) {
  const start = source.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}

const keyLine = homeSource.match(/const returnKeepKey = "[^"]+";/)?.[0];
assert.ok(keyLine, "returnKeepKey が無い");

function makeStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
    has: key => map.has(key),
  };
}

const jst = 9 * 3600;
const daySeconds = 86400;
const start = 1767193200; // 2026-01-01 00:00 JST の epoch 秒
const at = minutes => start + minutes * 60;

function makeEnv() {
  const localStorage = makeStorage();
  const factory = new Function(
    "localStorage", "jst", "daySeconds",
    "let returnKeepPlan = null;\nlet simpleMode = false;\n" +
    "const renderReturnKeep = () => {};\nconst renderSimpleHome = () => {};\n" +
    `${keyLine}\n` +
    `${sliceFunction(homeSource, "returnKeepDayStart")}\n` +
    `${sliceFunction(homeSource, "returnKeepTimes")}\n` +
    `${sliceFunction(homeSource, "sanitizeReturnKeepItem")}\n` +
    `${sliceFunction(homeSource, "buildReturnKeepPlan")}\n` +
    `${sliceFunction(homeSource, "returnKeepPlanValid")}\n` +
    `${sliceFunction(homeSource, "loadReturnKeepPlan")}\n` +
    `${sliceFunction(homeSource, "saveReturnKeepPlan")}\n` +
    `${sliceFunction(homeSource, "clearReturnKeepPlan")}\n` +
    "return { buildReturnKeepPlan, returnKeepPlanValid, loadReturnKeepPlan, saveReturnKeepPlan, clearReturnKeepPlan, storage: localStorage };",
  );
  return factory(localStorage, jst, daySeconds);
}

const directItem = {
  originName: "帯山小学校入口", arrStopName: "上保田窪",
  dep: at(690), arr: at(705), route: 0, head: 0, index: 1,
  destination: { place: null }, destIds: new Set(["u"]), returnKeep: { startAt: at(600) },
};

// --- 組み立て：直通・乗り換えの発着を取り出し、保存できない項目は落とす ---
{
  const env = makeEnv();
  const plan = env.buildReturnKeepPlan("direct", directItem, null, at(600));
  assert.equal(plan.fromName, "帯山小学校入口", "乗るバス停は帰りの出発側");
  assert.equal(plan.toName, "上保田窪", "降りるバス停は行きで乗ったバス停");
  assert.equal(plan.dep, at(690), "発車時刻を持つ");
  assert.equal(plan.arr, at(705), "到着時刻を持つ");
  assert.equal(plan.dayStart, start, "探した日（JST 0時）を控える");
  assert.ok(!("destination" in plan.item), "行き先オブジェクトは保存しない");
  assert.ok(!("destIds" in plan.item), "ID 集合は保存しない");
  assert.ok(!("returnKeep" in plan.item), "検索時の印は保存しない");
  const transfer = env.buildReturnKeepPlan("transfer",
    { originName: "出発地", arrStopName: "目的地", dep1: at(700), destArrival: at(760) }, null, at(600));
  assert.equal(transfer.dep, at(700), "乗り換えは1本目の発車");
  assert.equal(transfer.arr, at(760), "乗り換えは最終到着");
  assert.equal(env.buildReturnKeepPlan("direct",
    { ...directItem, dep: at(590) }, null, at(600)), null,
    "探し始めた時刻より前の便は残さない");
  assert.equal(env.buildReturnKeepPlan("direct",
    { ...directItem, dep: at(1440 + 600), arr: at(1440 + 620) }, null, at(600)), null,
    "翌日の便は残さない（終バス後の翌日分を持ち越さない）");
  const lateNight = env.buildReturnKeepPlan("direct",
    { ...directItem, dep: at(1450), arr: at(1465) }, null, at(1410));
  assert.ok(lateNight, "日付をまたぐ深夜の帰り（23:30検索→0:10発）は残せる");
  assert.equal(lateNight.dayStart, start, "深夜の帰りも探した日に属する");
}

// --- 失効：発車を過ぎたら消え、深夜の帰りも翌日3時で切れる ---
{
  const env = makeEnv();
  const plan = env.buildReturnKeepPlan("direct", directItem, null, at(600));
  assert.equal(env.returnKeepPlanValid(plan, at(689)), true, "発車前は生きている");
  assert.equal(env.returnKeepPlanValid(plan, at(690)), false, "発車時刻ちょうどで失効");
  assert.equal(env.returnKeepPlanValid(plan, at(800)), false, "発車後は失効");
  const lateNight = env.buildReturnKeepPlan("direct",
    { ...directItem, dep: at(1450), arr: at(1465) }, null, at(1410));
  assert.equal(env.returnKeepPlanValid(lateNight, at(1445)), true,
    "日付が変わっても発車前なら生きている");
  assert.equal(env.returnKeepPlanValid(lateNight, at(1440 + 180)), false,
    "翌日3時を過ぎたら失効（持ち越さない）");
  assert.equal(env.returnKeepPlanValid(null, at(600)), false, "予定が無ければ無効");
  assert.equal(env.returnKeepPlanValid({ v: 2 }, at(600)), false, "形が違う保存は無効");
}

// --- 保存と読み出し：往復でき、失効分は読み出し時に消え、取り消せる ---
{
  const env = makeEnv();
  const saved = env.saveReturnKeepPlan("direct", directItem, null, at(600));
  assert.ok(saved, "保存できる");
  assert.ok(env.storage.has("kumamoto-bus-return-keep-v1"), "端末内に保存される");
  const loaded = env.loadReturnKeepPlan(at(620));
  assert.equal(loaded.dep, at(690), "読み直しても同じ便");
  assert.equal(loaded.fromName, "帯山小学校入口", "読み直しても同じ区間");
  assert.equal(env.loadReturnKeepPlan(at(700)), null, "発車を過ぎたら読み出せない");
  assert.ok(!env.storage.has("kumamoto-bus-return-keep-v1"), "失効分は保存ごと消える");
  env.saveReturnKeepPlan("direct", directItem, null, at(600));
  env.clearReturnKeepPlan();
  assert.equal(env.loadReturnKeepPlan(at(620)), null, "取り消したら読み出せない");
  assert.ok(!env.storage.has("kumamoto-bus-return-keep-v1"), "取り消しで保存も消える");
}

// 昼の12:39に「自宅に帰る」を開く。保存した便の有無では終バスは分からない。
for (const state of ["予定なし", "発車済み", "読み込み失敗"]) {
  const env = makeEnv();
  if (state === "発車済み") assert.ok(env.saveReturnKeepPlan("direct", directItem, null, at(600)));
  if (state === "読み込み失敗") env.storage.getItem = () => { throw new Error("保存領域を読めない"); };
  const nodes = [];
  const box = { replaceChildren() { nodes.length = 0; }, append(...items) { nodes.push(...items); } };
  let focused = false;
  const query = { focus() { focused = true; } };
  const render = new Function("$", "element", "button", "loadReturnKeepPlan", "show",
    'let simpleView = "return"; const renderSimpleViews = () => show(simpleView);\n' +
    sliceFunction(simpleSource, "renderSimpleReturnDetail") + "renderSimpleReturnDetail();");
  let view;
  render(id => ({ "simple-return-detail": box, "simple-query": query })[id],
    (tag, text) => ({ tag, text }),
    (text, click) => ({ text, click, classList: { add() {} } }),
    () => env.loadReturnKeepPlan(at(12 * 60 + 39)), value => { view = value; });
  const message = nodes.map(node => node.text).join("");
  assert.doesNotMatch(message, /終わった|もうなか/, state);
  assert.match(message, /帰りの予定/, state);
  nodes.find(node => node.text === "乗るバス停を探す").click();
  assert.equal(view, "home", state);
  assert.ok(focused, state);
}

// --- 配線：両モードのホーム、帰り検索、案内の保存 ---
{
  assert.ok(pageHtml.includes('id="return-keep-section"'), "通常ホームに置き場所がある");
  assert.doesNotMatch(pageHtml, /id="simple-(return-keep|home-return)"/);
  assert.ok(pageHtml.includes('id="simple-return-view"'), "かんたん用の大きな帰り表示がある");
  assert.ok(sliceFunction(homeSource, "renderUsual").includes("renderReturnKeep();"),
    "通常ホームの描き直しでカードも描き直す");
  assert.doesNotMatch(simpleSource, /renderSimpleReturnKeep|paintSimpleHomeReturn/);
  assert.ok(sliceFunction(simpleSource, "renderSimpleViews").includes('simpleView === "return"'),
    "かんたんの帰り表示が画面遷移に入っている");
  assert.ok(sliceFunction(routeSource, "searchItineraryReturn").includes("saveReturnKeepPlan("),
    "帰り検索で決まった便を保存する");
  assert.ok(sliceFunction(routeSource, "showItinerary").includes("item?.returnKeep"),
    "案内で選んだ便に残し直す");
  const collect = sliceFunction(routeSource, "collectRouteCards");
  assert.ok(collect.includes('kind: "direct"') && collect.includes('kind: "transfer"'),
    "候補に種別を持たせて保存へ渡す");
  assert.ok(sliceFunction(homeSource, "openReturnKeepPlan").includes("showItinerary("),
    "通常モードのカードは保存した便の案内を開く");
  assert.ok(sliceFunction(homeSource, "openReturnKeepPlan").includes('simpleView = "return"'),
    "かんたんモードのカードは大きな帰り表示を開く");
}

console.log("test-returnkeep: ok");
