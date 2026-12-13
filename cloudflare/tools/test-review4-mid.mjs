// Codex レビュー第4弾・中8／中9 の回帰テスト。
// 中8: かんたんモードでは通常モードの「高速・特急・空港のみ」絞り込みが
//      運行情報の取得対象からも外れないこと（画面に出ている便の位置・
//      遅れが届くこと）。
// 中9: 「翌日」の印が、時刻表のサービス日ではなく実際の発車日（定刻）
//      で決まること（当日分の24時以降の発車に付き、前日分の深夜便には
//      付かないこと）。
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
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

// --- 中9: 翌日の印は定刻の発車日で決める ---
{
  const factory = new Function("daySeconds",
    `${sliceFunction("nextDayPrefix")}\nreturn { nextDayPrefix };`);
  const { nextDayPrefix } = factory(86400);
  const midnight = 1767193200; // ある日の 0:00（物差しとして使う）
  assert.equal(nextDayPrefix({ scheduled: midnight + 1441 * 60 }, midnight), "翌日 ",
    "当日分の時刻表の24時01分発（実発車は翌日0時01分）に付く");
  assert.equal(nextDayPrefix({ scheduled: midnight + 1439 * 60 }, midnight), "",
    "当日23時59分発には付けない");
  assert.equal(nextDayPrefix({ scheduled: midnight + 30 * 60 }, midnight), "",
    "前日分の深夜便（実発車は当日0時30分）には付けない");
  assert.equal(nextDayPrefix({ scheduled: midnight + 86400 + 600 * 60 }, midnight), "翌日 ",
    "翌日分の便には付く");
}

// --- 中8: かんたんモードでは絞り込みを取得対象に効かせない ---
{
  const nowSec = Math.floor(Date.now() / 1000);
  const factory = new Function(
    "data", "tripMap",
    "let selection = { stopName: \"テスト駅前\" };\n" +
    "let activeBus = null;\nlet expressOnly = false;\nlet simpleMode = false;\n" +
    // 行き方案内の「今ここ」定期更新（監査第6弾・A3）の依存スタブ。
    "let itineraryLiveTripIndex = null;\nconst $ = () => ({ hidden: true });\n" +
    "const ensureStopDepartures = () => false;\n" +
    "const ensureStopDeparturesFirst = () => false;\n" +
    "const targetStopIds = () => [];\n" +
    `const stubBuses = [
      { index: 0, predicted: ${nowSec + 600}, scheduled: ${nowSec + 600} },
      { index: 1, predicted: ${nowSec + 900}, scheduled: ${nowSec + 900} },
    ];\n` +
    "const matchingBuses = () => ({ matches: stubBuses });\n" +
    "const usualNames = () => [];\n" +
    "const lineFavorites = () => [];\n" +
    "const myRouteRealtimeBuses = () => [];\n" +
    "const routeBadge = bus => bus.index === 0 ? \"高速\" : null;\n" +
    `${html.match(/^const UNCONFIRMED_DEPARTURE_WINDOW_SEC = .*;$/m)[0]}\n` +
    `${sliceFunction("unconfirmedDeparture")}\n` +
    `${html.match(/^const RT_PASSED_SETTLE_SEC = .*;$/m)[0]}\n` +
    `${sliceFunction("recentRtDeparture")}\n` +
    `${sliceFunction("currentRtKeys")}\n` +
    "return { currentRtKeys, " +
    "setModes: (express, simple) => { expressOnly = express; simpleMode = simple; } };",
  );
  const tripMap = { 0: [["rt:express"]], 1: [["rt:local"]] };
  const env = factory({}, tripMap);
  env.setModes(false, false);
  assert.deepEqual(env.currentRtKeys(), ["rt:express", "rt:local"],
    "絞り込みなしでは全便が取得対象");
  env.setModes(true, false);
  assert.deepEqual(env.currentRtKeys(), ["rt:express"],
    "通常モードでは絞り込みが取得対象にも効く");
  env.setModes(true, true);
  assert.deepEqual(env.currentRtKeys(), ["rt:express", "rt:local"],
    "かんたんモードでは絞り込みにかかわらず画面の便を取得する");
}

console.log("test-review4-mid: OK（中8 かんたんモードの取得対象、中9 翌日の印）");
