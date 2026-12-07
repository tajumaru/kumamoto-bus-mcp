// バス停詳細の空状態（今日の便が無い時）の案内文の単体テスト。
// 本日分が終わったことと翌日分も無いことを別々の文で出すと、同じ
// ことを2回言っているように聞こえる（2026-12-07 本人の指摘）ので、
// 文は emptyDayMessage で1つの流れにまとめる。あわせて、空状態の中に
// 「本日の全便を見る」ボタンを重ねて出さない（上部のモード切替で
// 足りる）こともソースで固定する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const departuresJs = await readFile(new URL("../public/js/departures.js", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

const factory = new Function(
  `${sliceFunction("emptyDayMessage")}\nreturn { emptyDayMessage };`,
);
const { emptyDayMessage } = factory();

// --- 終バス後・翌日分なし：1つの流れにまとまる ---
assert.equal(
  emptyDayMessage(true, false),
  "本日の終バスは出発済みです。翌日の便も時刻表にありません。",
  "終バス後で翌日分なしは2文を続ける",
);

// --- 今日の運行自体が無い日・翌日分なし：既存分岐の文を保つ ---
assert.equal(
  emptyDayMessage(false, false),
  "本日の残りの便はありません。翌日の便も時刻表にありません。",
  "運行なしの日も同じ形で続ける",
);

// --- 翌日分がある時：本日分の文だけ（下に翌日の始発一覧が続く） ---
assert.equal(
  emptyDayMessage(true, true),
  "本日の終バスは出発済みです。",
  "翌日分がある時は本日分の文だけ",
);
assert.equal(
  emptyDayMessage(false, true),
  "本日の残りの便はありません。",
  "翌日分がある時は本日分の文だけ（運行なし分岐）",
);

// --- 配線：描画側がヘルパーを使っている ---
assert.ok(
  departuresJs.includes("emptyDayMessage(hadService, upcoming.length > 0)"),
  "renderDepartures が emptyDayMessage を使っていない",
);

// --- 旧文言が残っていない ---
assert.ok(
  !html.includes("翌日までの時刻表に出発便がありません"),
  "旧文言「翌日までの時刻表に出発便がありません」が残っている",
);

// --- 「本日の全便を見る」は上部のモード切替の1か所だけ ---
const fulldayLabelCount = departuresJs.split("本日の全便を見る").length - 1;
assert.equal(fulldayLabelCount, 1, "「本日の全便を見る」が空状態にも重ねて出ている");

console.log("test-emptystate: ok");
