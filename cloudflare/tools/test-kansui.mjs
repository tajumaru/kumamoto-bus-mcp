// 冠水に注意の場所（公式の冠水想定箇所＋ハザードマップポータルの
// 洪水浸水想定区域タイル）のテスト。
// 設計書：~/workspace/your_files/busdoko-kansui/design.md。
// - 同梱データ kansui.json の形（件数・座標の範囲・管理番号の
//   重複なし・必須項目）
// - 画面側の出す条件（kansuiActive：帯の鮮度ルールの上に雨系の
//   警報＝warning 以上がある時だけ。注意報のみ・無関係の警報・
//   帯なしでは出ない）
// - 行き方の一言の判定（kansuiNoteLevel：行き先が近い＝strong、
//   通るだけ＝weak、どちらでもない＝null、strong が勝つ）
// - 配線（入口・凡例・出典・タイルURL・禁止表現の不在）を
//   index.html・各JS・CSS・sw.js で見る
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const kansuiJson = JSON.parse(
  await readFile(new URL("../public/kansui.json", import.meta.url), "utf8"));
const homeSource = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
const placesSource = await readFile(new URL("../public/js/places.js", import.meta.url), "utf8");
const routeSource = await readFile(new URL("../public/js/route.js", import.meta.url), "utf8");
const simpleSource = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
const indexSource = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const styleSource = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const swSource = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");

// --- 同梱データの形 ---
{
  assert.equal(typeof kansuiJson.checkedAt, "string", "確認日が無い");
  assert.ok(kansuiJson.source.includes("道路防災情報"), "出典が公式のものではない");
  const spots = kansuiJson.spots;
  assert.ok(Array.isArray(spots), "spots が配列ではない");
  assert.equal(spots.length, 11, "現行の公式一覧どおり11件のはず");
  const ids = new Set();
  for (const spot of spots) {
    assert.ok(spot.id && !ids.has(spot.id), `管理番号が重複している: ${spot.id}`);
    ids.add(spot.id);
    assert.ok(spot.name && spot.address && spot.ward, `必須項目が欠けている: ${spot.id}`);
    assert.ok(spot.address.startsWith("熊本市"), `熊本市外の住所が混ざっている: ${spot.id}`);
    assert.ok(Number.isFinite(spot.lat) && spot.lat >= 32.6 && spot.lat <= 32.95,
      `緯度が熊本市内の範囲外: ${spot.id} ${spot.lat}`);
    assert.ok(Number.isFinite(spot.lon) && spot.lon >= 130.55 && spot.lon <= 130.85,
      `経度が熊本市内の範囲外: ${spot.id} ${spot.lon}`);
  }
}

// --- 画面側の純関数（home.js・places.js から切り出し） ---
function sliceBetween(source, startMark, endMark) {
  const start = source.indexOf(startMark);
  assert.ok(start >= 0, `${startMark} が無い`);
  const end = source.indexOf(endMark, start);
  assert.ok(end >= 0, `${endMark} が無い`);
  return source.slice(start, end + endMark.length);
}
const NL = String.fromCharCode(10);
const FEND = NL + "}" + NL;
const clientFactory = new Function(
  [
    sliceBetween(placesSource, "function distanceMeters", FEND),
    sliceBetween(homeSource, "const bousaiStaleMs", ";"),
    sliceBetween(homeSource, "function bousaiVisibleWarnings", FEND),
    sliceBetween(homeSource, "const kansuiRainCodes", ";"),
    sliceBetween(homeSource, "const kansuiRadiusM", ";"),
    sliceBetween(homeSource, "function kansuiActive", FEND),
    sliceBetween(homeSource, "function kansuiNoteLevel", FEND),
    "return { kansuiActive, kansuiNoteLevel };",
  ].join(NL),
);
const { kansuiActive, kansuiNoteLevel } = clientFactory();

// --- 出す条件の境界 ---
{
  const t0 = Date.parse("2026-12-07T06:00:00+09:00");
  const payload = warnings => ({ fetchedAt: t0, warnings });
  assert.equal(kansuiActive(payload([{ code: "03", level: "warning" }]), t0), true, "大雨警報で出すはず");
  assert.equal(kansuiActive(payload([{ code: "04", level: "warning" }]), t0), true, "洪水警報で出すはず");
  assert.equal(kansuiActive(payload([{ code: "33", level: "special" }]), t0), true, "大雨特別警報で出すはず");
  assert.equal(kansuiActive(payload([{ code: "49", level: "special" }]), t0), true, "土砂災害危険警報で出すはず");
  assert.equal(kansuiActive(payload([{ code: "49", level: "warning" }]), t0), true, "土砂災害危険警報（warning）で出すはず");
  assert.equal(kansuiActive(payload([
    { code: "14", level: "advisory" }, { code: "03", level: "warning" },
  ]), t0), true, "注意報と混ざっていても警報があれば出すはず");
  assert.equal(kansuiActive(payload([{ code: "14", level: "advisory" }]), t0), false, "雷注意報だけでは出さないはず");
  assert.equal(kansuiActive(payload([{ code: "10", level: "advisory" }]), t0), false, "大雨注意報だけでは出さないはず");
  assert.equal(kansuiActive(payload([{ code: "18", level: "advisory" }]), t0), false, "洪水注意報だけでは出さないはず");
  assert.equal(kansuiActive(payload([{ code: "03", level: "advisory" }]), t0), false, "雨系でも注意報級では出さないはず");
  assert.equal(kansuiActive(payload([{ code: "15", level: "warning" }]), t0), false, "強風警報（雨系でない）では出さないはず");
  assert.equal(kansuiActive(payload([{ code: "05", level: "warning" }]), t0), false, "暴風警報（雨系でない）では出さないはず");
  assert.equal(kansuiActive(payload([]), t0), false, "警報が無ければ出さないはず");
  assert.equal(kansuiActive(null, t0), false, "データが無ければ出さないはず");
  assert.equal(kansuiActive({ fetchedAt: null, warnings: [{ code: "03", level: "warning" }] }, t0), false,
    "取得失敗（fetchedAt=null）では出さないはず");
  assert.equal(kansuiActive(payload([{ code: "03", level: "warning" }]), t0 + 30 * 60 * 1000 + 1), false,
    "30分を超えた古いデータでは出さないはず");
}

// --- 行き方の一言の判定 ---
{
  const spots = kansuiJson.spots;
  const higashibaru = spots.find(spot => spot.name === "東原地下道");
  assert.ok(higashibaru, "東原地下道がデータに無い");
  // 行き先そのものが想定箇所の場所なら strong。
  const strong = kansuiNoteLevel(spots, [], { lat: higashibaru.lat, lon: higashibaru.lon });
  assert.equal(strong?.level, "strong", "行き先が想定箇所なら strong のはず");
  assert.equal(strong.spot.name, "東原地下道");
  // 道順の地点が近くを通るだけなら weak（近い箇所の名前つき）。
  // 東原地下道から東へ約100mの地点。
  const nearPoint = { lat: higashibaru.lat, lon: higashibaru.lon + 0.001 };
  const weak = kansuiNoteLevel(spots, [nearPoint], { lat: 32.8032, lon: 130.7058 });
  assert.equal(weak?.level, "weak", "近くを通るだけなら weak のはず");
  assert.equal(weak.spot.name, "東原地下道", "一番近い箇所の名前を出すはず");
  // 行き先も道順も遠ければ null（熊本城の地点は全箇所から300m超）。
  const none = kansuiNoteLevel(spots, [{ lat: 32.8062, lon: 130.7058 }], { lat: 32.8062, lon: 130.7058 });
  assert.equal(none, null, "一帯から遠ければ一言は出ないはず");
  // 行き先が近く、道順も別の箇所に近い時は strong が勝つ。
  const tanoshima = spots.find(spot => spot.name === "田井島横断地下道");
  const both = kansuiNoteLevel(
    spots,
    [{ lat: tanoshima.lat, lon: tanoshima.lon }],
    { lat: higashibaru.lat, lon: higashibaru.lon });
  assert.equal(both?.level, "strong", "行き先が近い時は strong が勝つはず");
  assert.equal(both.spot.name, "東原地下道");
  // データが無ければ何も出ない。
  assert.equal(kansuiNoteLevel([], [nearPoint], { lat: higashibaru.lat, lon: higashibaru.lon }), null);
  assert.equal(kansuiNoteLevel(null, [nearPoint], null), null);
}

// --- 配線と文言 ---
{
  // 入口の置き場所（通常・かんたん・行き方・地図モーダル）。
  assert.ok(indexSource.includes('id="kansui-entry"'), "通常モードの入口が無い");
  assert.ok(indexSource.includes('id="simple-kansui"'), "かんたんモードの入口が無い");
  assert.ok(indexSource.includes('id="place-map-extra"'), "地図下の付け足し置き場が無い");
  assert.ok(indexSource.includes('id="itinerary-kansui-note"'), "行き方の一言の置き場が無い");
  // 入口の見出しと注意書き（実況と混同させない文言）。
  assert.ok(homeSource.includes("冠水に注意の場所"), "入口の見出しが無い");
  assert.ok(homeSource.includes("いま冠水している、という情報ではありません"), "実況でない旨の注意書きが無い");
  assert.ok(homeSource.includes("冠水した道・アンダーパスには入らないでください"), "入らないで、の注意書きが無い");
  assert.ok(homeSource.includes("冠水に注意の場所を見る"), "かんたんモードの入口文言が無い");
  // 地図：公式タイル（統合版＋熊本県版）と出典と凡例。
  assert.ok(placesSource.includes(
    "https://disaportaldata.gsi.go.jp/raster/01_flood_l2_shinsuishin_data/{z}/{x}/{y}.png"),
    "統合版の洪水タイルURLが無い");
  assert.ok(placesSource.includes(
    "https://disaportaldata.gsi.go.jp/raster/01_flood_l2_shinsuishin_pref_data/43/{z}/{x}/{y}.png"),
    "熊本県版の洪水タイルURLが無い");
  assert.ok(placesSource.includes("出典：ハザードマップポータルサイト"), "タイルの出典表記が無い");
  for (const color of ["#F7F5A9", "#FFD8C0", "#FFB7B7", "#FF9191", "#F285C9", "#DC7ADC"]) {
    assert.ok(placesSource.includes(color), `凡例の色 ${color} が無い`);
  }
  assert.ok(placesSource.includes("想定最大規模"), "区域の説明（想定最大規模）が無い");
  // 行き方の一言の配線と文言（強い方は設計書どおり）。
  assert.ok(routeSource.includes("paintItineraryKansuiNote"), "行き方への配線が無い");
  assert.ok(homeSource.includes("行き先は冠水しやすい場所です。様子を見て、無理をしないでください"),
    "強い方の一言が設計書どおりでない");
  assert.ok(homeSource.includes("の一帯）を通ります"), "弱い方の一言が無い");
  assert.ok(simpleSource.includes("paintSimpleKansui()"), "かんたんモードへの配線が無い");
  // 読み上げには足さない（警報そのものの読み上げを邪魔しない）。
  assert.ok(!homeSource.includes("bousaiSpeechSentence(kansui"), "読み上げに冠水を足してはいけない");
  // CSS と SW の配線。
  assert.ok(styleSource.includes(".kansui-entry-card {"), "入口のCSSが無い");
  assert.ok(styleSource.includes(".kansui-note-strong"), "強い方の一言のCSSが無い");
  assert.ok(styleSource.includes(".kansui-legend-swatch"), "凡例のCSSが無い");
  assert.ok(swSource.includes('"/kansui.json"'), "SW のデータ一覧に kansui.json が無い");
  // 益本氏のマップへのリンク・投稿データは使わない（本人の決定）。
  for (const [name, source] of [
    ["home.js", homeSource], ["places.js", placesSource], ["route.js", routeSource],
    ["simple.js", simpleSource], ["index.html", indexSource],
  ]) {
    assert.ok(!source.includes("masumototakeshi"), `${name} に益本氏のマップへの導線がある`);
  }
  // 実況の言い方は画面のどこにも使わない。
  for (const [name, source] of [
    ["home.js", homeSource], ["places.js", placesSource], ["route.js", routeSource],
    ["simple.js", simpleSource], ["index.html", indexSource],
  ]) {
    assert.ok(!source.includes("冠水しています"), `${name} に実況表現「冠水しています」がある`);
    assert.ok(!source.includes("冠水中"), `${name} に実況表現「冠水中」がある`);
  }
}

console.log("test-kansui: ok");
