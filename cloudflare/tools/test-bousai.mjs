// 防災の帯（気象庁の警報・注意報、熊本市）のテスト。
// 設計書：~/workspace/your_files/busdoko-bousai/design.md。
// - Worker の parseBousaiWarnings は、気象庁の現在状態JSON（r8）の
//   2026-12-06 実データから抜いた断片で検証する（熊本市 4310000 の
//   抽出、現象ごとの電文の合成、深刻さ順の並び、解除の除外、
//   同じコードは新しい電文が勝つこと）
// - fetchBousaiWarnings は取得を差し替えて、失敗が例外になること
// - /api/bousai の経路は、取得を差し替えて「成功は整形済みJSON、
//   失敗は 200 で帯なし（空）」になることを見る（失敗＝沈黙）
// - 画面側は home.js から鮮度ルール（bousaiVisibleWarnings：古い
//   データは出さない）、発表時刻の表示（bousaiTimeLabel）、
//   読み上げ文（bousaiSpeechSentence）を切り出して検証し、
//   index.html・各JS・CSS の配線も見る
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseBousaiWarnings, fetchBousaiWarnings } from "../src/worker.js";
import worker from "../src/worker.js";

// --- r8 の断片（2026-12-06 21:28 取得の実データから、熊本市と
// 比較用の他エリアだけを残し、parser が読まない properties は省略）。
// この日、熊本市には土砂災害危険警報・大雨警報・強風注意報・
// 雷注意報が出ていた（weather.com の警報表示とも一致を確認済み）。
const r8Fixture = [
  {
    reportDatetime: "2026-12-06T20:06:00+09:00", infoType: "発表", publishingOffice: "熊本地方気象台",
    headlineText: "熊本地方、阿蘇地方では、低い土地の浸水や河川の増水に警戒してください。",
    warning: { class20Items: [
      { areaCode: "4310000", kinds: [{ code: "03", status: "継続" }] },
      { areaCode: "4320400", kinds: [{ code: "03", status: "発表" }] },
    ] },
  },
  {
    reportDatetime: "2026-12-06T20:06:00+09:00", infoType: "発表", publishingOffice: "熊本地方気象台",
    headlineText: "熊本地方では、土砂災害に厳重に警戒してください。",
    warning: { class20Items: [
      { areaCode: "4310000", kinds: [{ code: "49", status: "発表" }] },
      { areaCode: "4320400", kinds: [{ code: "29", status: "継続" }] },
    ] },
  },
  {
    reportDatetime: "2026-12-06T03:22:00+09:00", infoType: "発表", publishingOffice: "熊本地方気象台",
    headlineText: "熊本、阿蘇、天草・芦北地方では、強風に注意してください。",
    warning: { class20Items: [
      { areaCode: "4310000", kinds: [{ code: "15", status: "継続" }] },
    ] },
  },
  {
    reportDatetime: "2026-12-05T21:43:00+09:00", infoType: "発表", publishingOffice: "熊本地方気象台",
    headlineText: "天草・芦北地方では、高波に注意してください。",
    warning: { class20Items: [
      { areaCode: "4310000", kinds: [{ status: "発表警報・注意報はなし" }] },
    ] },
  },
  {
    reportDatetime: "2026-12-05T16:19:00+09:00", infoType: "発表", publishingOffice: "熊本地方気象台",
    headlineText: "熊本県では、竜巻などの激しい突風や急な強い雨、落雷に注意してください。",
    warning: { class20Items: [
      { areaCode: "4310000", kinds: [{ code: "14", status: "発表" }] },
    ] },
  },
];

// --- parseBousaiWarnings：熊本市の抽出と深刻さ順 ---
{
  const warnings = parseBousaiWarnings(r8Fixture);
  assert.deepEqual(warnings.map(w => w.code), ["49", "03", "15", "14"],
    "熊本市の警報・注意報が深刻さ順（危険警報→警報→注意報）になっていない");
  assert.deepEqual(warnings.map(w => w.name),
    ["土砂災害危険警報", "大雨警報", "強風注意報", "雷注意報"],
    "警報コード→正式名称の変換がずれている");
  assert.deepEqual(warnings.map(w => w.level), ["special", "warning", "advisory", "advisory"],
    "深刻さ（special/warning/advisory）の付け方がずれている");
  assert.equal(warnings[0].headlineText, "熊本地方では、土砂災害に厳重に警戒してください。",
    "見出し文は電文の公式文言そのままのはず");
  assert.equal(warnings[0].office, "熊本地方気象台", "発表元が取れていない");
  assert.equal(warnings[0].reportDatetime, "2026-12-06T20:06:00+09:00", "発表時刻が取れていない");
  // 他エリア（4320400）は混ざらない。そのエリアで引けば、その
  // エリアの顔ぶれ（49 ではなく 29 土砂災害注意報）になる。
  const other = parseBousaiWarnings(r8Fixture, "4320400");
  assert.deepEqual(other.map(w => w.code), ["03", "29"],
    "対象エリアの指定が効いていない");
}

// --- parseBousaiWarnings：解除の除外と、新しい電文が勝つこと ---
{
  const released = [
    { reportDatetime: "2026-12-06T10:00:00+09:00", publishingOffice: "熊本地方気象台", headlineText: "古い",
      warning: { class20Items: [{ areaCode: "4310000", kinds: [{ code: "03", status: "継続" }] }] } },
    { reportDatetime: "2026-12-06T11:00:00+09:00", publishingOffice: "熊本地方気象台", headlineText: "新しい",
      warning: { class20Items: [{ areaCode: "4310000", kinds: [{ code: "03", status: "解除" }] }] } },
  ];
  assert.deepEqual(parseBousaiWarnings(released), [], "解除された警報が出てしまっている");
  assert.deepEqual(parseBousaiWarnings([...released].reverse()), [],
    "電文の並び順に引きずられて古い電文が勝ってしまっている");
  assert.deepEqual(parseBousaiWarnings(null), [], "入力が壊れていても空で返すべき");
  assert.deepEqual(parseBousaiWarnings([{ warning: {} }]), [], "class20Items が無くても空で返すべき");
}

// --- fetchBousaiWarnings：取得の差し替え ---
{
  const okFetcher = async () => ({ ok: true, json: async () => r8Fixture });
  const payload = await fetchBousaiWarnings(okFetcher, 1234567890);
  assert.equal(payload.fetchedAt, 1234567890, "取得時刻（fetchedAt）が入っていない");
  assert.equal(payload.warnings.length, 4, "整形後の件数がずれている");
  await assert.rejects(
    () => fetchBousaiWarnings(async () => ({ ok: false }), 0),
    "取得失敗は例外になるはず（呼び出し側が帯なしに倒す）");
}

// --- /api/bousai 経路：成功は整形済み、失敗は 200 で帯なし ---
{
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ ok: true, json: async () => r8Fixture });
    const okResponse = await worker.fetch(new Request("https://example.com/api/bousai"), {});
    assert.equal(okResponse.status, 200);
    const okPayload = await okResponse.json();
    assert.equal(okPayload.warnings.length, 4, "経路の応答に警報が入っていない");
    assert.ok(Number.isFinite(okPayload.fetchedAt), "経路の応答に fetchedAt が無い");

    globalThis.fetch = async () => { throw new Error("network down"); };
    const failResponse = await worker.fetch(new Request("https://example.com/api/bousai"), {});
    assert.equal(failResponse.status, 200, "取得失敗でも 200（帯なし）で返すべき");
    const failPayload = await failResponse.json();
    assert.deepEqual(failPayload.warnings, [], "取得失敗時は空（帯なし）であるべき");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- 画面側の純関数（home.js から切り出し） ---
function sliceBetween(source, startMark, endMark) {
  const start = source.indexOf(startMark);
  assert.ok(start >= 0, `home.js に ${startMark} が無い`);
  const end = source.indexOf(endMark, start);
  assert.ok(end >= 0, `home.js に ${endMark} が無い`);
  return source.slice(start, end + endMark.length);
}
const homeSource = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
const clientFactory = new Function(
  `${sliceBetween(homeSource, "const bousaiStaleMs", ";")}\n`
  + `${sliceBetween(homeSource, "function bousaiVisibleWarnings", "\n}\n")}\n`
  + `${sliceBetween(homeSource, "function bousaiTimeLabel", "\n}\n")}\n`
  + `${sliceBetween(homeSource, "function bousaiSpeechSentence", "\n}\n")}\n`
  + `${sliceBetween(homeSource, "function bousaiAdvisoryOnly", "\n}\n")}\n`
  + `${sliceBetween(homeSource, "function bousaiCompactLine", "\n}\n")}\n`
  + "return { bousaiVisibleWarnings, bousaiTimeLabel, bousaiSpeechSentence, bousaiAdvisoryOnly, bousaiCompactLine };",
);
const { bousaiVisibleWarnings, bousaiTimeLabel, bousaiSpeechSentence, bousaiAdvisoryOnly, bousaiCompactLine } = clientFactory();

// 鮮度ルール：30分を超えたデータは出さない（古い警報を見せ続けない）。
{
  const t0 = Date.parse("2026-12-06T21:00:00+09:00");
  const payload = { fetchedAt: t0, warnings: [{ code: "03", name: "大雨警報" }] };
  assert.equal(bousaiVisibleWarnings(payload, t0).length, 1, "新しいデータが出ない");
  assert.equal(bousaiVisibleWarnings(payload, t0 + 30 * 60 * 1000).length, 1, "30分ちょうどは出すはず");
  assert.deepEqual(bousaiVisibleWarnings(payload, t0 + 30 * 60 * 1000 + 1), [], "30分を超えたら出してはいけない");
  assert.deepEqual(bousaiVisibleWarnings(null, t0), [], "データが無ければ帯なし");
  assert.deepEqual(bousaiVisibleWarnings({ warnings: [] }, t0), [], "fetchedAt が無ければ帯なし");
  assert.deepEqual(bousaiVisibleWarnings({ fetchedAt: t0, warnings: [] }, t0), [], "警報が無ければ帯なし");
}

// 発表時刻の表示：今日なら時刻だけ、別日なら日付も付ける。
{
  const now = Date.parse("2026-12-06T21:00:00+09:00");
  assert.equal(bousaiTimeLabel("2026-12-06T20:06:00+09:00", now), "20:06");
  assert.equal(bousaiTimeLabel("2026-12-05T21:43:00+09:00", now), "12月5日 21:43");
  assert.equal(bousaiTimeLabel("壊れた文字列", now), "", "読めない時刻は空にする");
}

// 読み上げ文：警報名＋見出し文（公式文言そのまま）。
{
  const sentence = bousaiSpeechSentence([
    { name: "土砂災害危険警報", headlineText: "熊本地方では、土砂災害に厳重に警戒してください。" },
    { name: "大雨警報", headlineText: "" },
    { name: "強風注意報", headlineText: "" },
  ]);
  assert.equal(sentence,
    "土砂災害危険警報が出ています。大雨警報と、強風注意報も出ています。熊本地方では、土砂災害に厳重に警戒してください。",
    "読み上げ文の組み立てがずれている");
  assert.equal(bousaiSpeechSentence([]), "", "警報が無ければ読み上げ文は空");
}

// かんたんモードの出し分け：注意報だけ＝小さい帯、警報以上が
// 混ざれば大きな表示（本人の決め 2026-12-08）。
{
  assert.equal(bousaiAdvisoryOnly([{ level: "advisory" }]), true, "注意報1件は小さい帯になるはず");
  assert.equal(bousaiAdvisoryOnly([{ level: "advisory" }, { level: "advisory" }]), true,
    "注意報が複数でも小さい帯になるはず");
  assert.equal(bousaiAdvisoryOnly([{ level: "warning" }, { level: "advisory" }]), false,
    "警報が混ざれば大きな表示になるはず");
  assert.equal(bousaiAdvisoryOnly([{ level: "special" }]), false, "特別警報は大きな表示になるはず");
  assert.equal(bousaiAdvisoryOnly([{ level: "advisory" }, { level: "warning" }]), false,
    "並び順にかかわらず警報が1つでもあれば大きな表示になるはず");
  assert.equal(bousaiAdvisoryOnly([]), false, "空なら帯なし（出し分け対象外）");
  assert.equal(bousaiAdvisoryOnly(null), false, "壊れた入力でも大きな表示側に倒す");
  assert.equal(bousaiCompactLine([{ name: "強風注意報" }]), "強風注意報 が出ています",
    "小さい帯の1行文（1件）がずれている");
  assert.equal(bousaiCompactLine([{ name: "強風注意報" }, { name: "雷注意報" }, { name: "大雨注意報" }]),
    "強風注意報・雷注意報・大雨注意報 が出ています",
    "小さい帯は複数の注意報を1行にまとめるはず");
  assert.equal(bousaiCompactLine([]), "", "警報が無ければ小さい帯の文も空");
}

// --- 配線（index.html・各JS・CSS） ---
const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const simpleSource = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
const departuresSource = await readFile(new URL("../public/js/departures.js", import.meta.url), "utf8");
assert.ok(html.includes('id="bousai-banner"'), "通常モードの帯（#bousai-banner）が index.html にない");
assert.ok(html.indexOf('id="bousai-banner"') < html.indexOf('id="alerts"'),
  "防災の帯は運行情報より上（ホーム最上部）に置くはず");
assert.ok(html.includes('id="simple-bousai"'), "かんたんモードの帯（#simple-bousai）が index.html にない");
assert.ok(html.indexOf('id="simple-bousai"') > html.indexOf('id="simple-home"')
  && html.indexOf('id="simple-bousai"') < html.indexOf('id="simple-dests"'),
  "かんたんモードの帯は行き先ボタンより上に置くはず");
assert.ok(homeSource.includes('getJson("/api/bousai")'), "home.js が /api/bousai を取っていない");
assert.ok(homeSource.includes("熊本市防災情報ポータルへ"), "避難情報ポータルへの誘導が無い");
assert.ok(simpleSource.includes("paintSimpleBousai()"), "かんたんホームが防災の帯を描いていない");
assert.ok(departuresSource.includes("bousaiSpeechText()"), "読み上げに防災の文が乗っていない");
for (const cls of ["bousai-advisory", "bousai-warning", "bousai-special"]) {
  assert.ok(css.includes(`#bousai-banner.${cls}`), `通常モードの帯の色（${cls}）が CSS にない`);
  assert.ok(css.includes(`#simple-bousai.${cls}`), `かんたんモードの帯の色（${cls}）が CSS にない`);
}
assert.ok(homeSource.includes("simple-bousai-compact"), "かんたんモードの小さい帯（simple-bousai-compact）への出し分けが home.js にない");
assert.ok(homeSource.includes("bousaiAdvisoryOnly(warnings)"), "paintSimpleBousai が注意報だけかどうかで出し分けていない");
assert.ok(css.includes("#simple-bousai.simple-bousai-compact"), "小さい帯の CSS がない");
assert.ok(css.includes(".simple-bousai-compact .simple-bousai-name"), "小さい帯の文字サイズ指定が CSS にない");

console.log("test-bousai: ok");
