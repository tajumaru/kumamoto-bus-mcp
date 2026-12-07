// 使われ具合（ヘッダーの数字だけ表示）の単体テスト。
// 本人の決め（2026-12-07）：置き場所はヘッダー（看板の小見出し
// の下）にさりげなく、言葉は一切付けず数字だけを置く
// （「数字だけいうたやん」「ヘッダーにさりげなく」）。
// 数字は利用カウント（/api/diag の visits と同じ元データ）の
// 直近7日合計。取れない時・記録が無い時は出さない（0や推定は
// 出さない）。かんたんモードには出さない。
// ここでは7日合計の純粋な部分と、配線（窓口・置き場所・文の形・
// かんたんモードに出ないこと）をソースの形で固定する。
process.env.TZ = "Asia/Tokyo";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { visitsWeekTotal, VISITS_WEEK_DAYS } from "../src/worker.js";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const homeSource = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const workerSource = await readFile(new URL("../src/worker.js", import.meta.url), "utf8");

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

// --- Worker 側の窓口：/api/visits が DO へ届き、visitsWeek で答える ---
assert.ok(workerSource.includes('requestUrl.pathname !== "/api/visits"'),
  "外側の振り分けで /api/visits を DO へ通す");
assert.ok(workerSource.includes('url.pathname === "/api/visits"'),
  "DO 側に /api/visits の受け口がある");
assert.ok(workerSource.includes("visitsWeek()"),
  "DO が直近7日の合計（visitsWeek）で答える");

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

// --- 文の形：言葉は一切付けず、数字だけを出す ---
assert.ok(homeSource.includes('"/api/visits"'),
  "画面側は /api/visits から数字を取る");
assert.ok(!homeSource.includes('createTextNode("今週 ")'),
  "「今週」の言葉は付けない（本人の決め：数字だけ）");
assert.ok(!homeSource.includes('createTextNode("回")'),
  "「回」の言葉は付けない（本人の決め：数字だけ）");
assert.ok(!homeSource.includes("使われました"),
  "説明文（〜使われました）は付けない（本人の決め：数字だけ）");
assert.ok(homeSource.includes('element("strong"'),
  "数字は strong で主役にする");

// --- 取れない時は出さない ---
assert.ok(homeSource.includes("Number.isFinite(usageWeek)"),
  "数字が有限でない時は出さない");
assert.ok(homeSource.includes("usageWeek = null"),
  "取得に失敗したら数字を落とす（前の値や推定を残さない）");

// --- かんたんモードには出さない ---
assert.ok(css.includes("body.simple-mode .usage-week"),
  "かんたんモードでは CSS で隠す（ヘッダーは共通部品のため）");
assert.ok(homeSource.includes("if (simpleMode) return;"),
  "かんたんモードでは取りに行かない");
assert.ok(homeSource.includes("simpleMode || !Number.isFinite(usageWeek)"),
  "かんたんモードでは描かない（paintUsageWeek のガード）");
assert.ok(css.includes(".usage-week"), "書式（.usage-week）が CSS にない");

console.log("test-usageweek: ok");
