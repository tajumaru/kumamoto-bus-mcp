// 行き先候補リストの整理（重複の統合・補足の分割）のテスト。
// 肩書き（特別史跡）や種別の言い換え（神社・大明神）だけで名前が
// 違う同じ場所を、座標が近い時だけ1つにまとめる。並び順は変えず、
// 統合の位置は先に来た候補のまま、代表は肩書きの無い短い名前にする。
// 名前が指す場所が違う候補（熊本城と熊本城前など）は近接しても
// まとめない。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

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

const factory = new Function(
  sliceFunction("placeShortLabel") +
  sliceFunction("placeLabelOf") +
  sliceFunction("distanceMeters") +
  sliceFunction("placeNameOf") +
  sliceFunction("placeNameKeys") +
  sliceFunction("samePlaceByName") +
  sliceFunction("placePreferredOver") +
  sliceFunction("dedupePlaces") +
  sliceFunction("placeLabelParts") +
  "\nreturn { dedupePlaces, samePlaceByName, placeLabelParts };",
);
const { dedupePlaces, samePlaceByName, placeLabelParts } = factory();

// 実データ（poi.json）の座標で候補を作る。label は検索時と同じ形。
const poi = (name, lat, lon, near) => ({
  name, lat, lon, label: near ? `${name}（${near}近く）` : name,
  display_name: near ? `${name}（${near}近く）` : name,
});

// --- 名前の「同じ場所」判定 ---
assert.equal(samePlaceByName("熊本城", "特別史跡 熊本城"), true, "肩書き違いは同じ場所");
assert.equal(samePlaceByName("熊本城稲荷大明神", "熊本城稲荷神社"), true, "種別の言い換えは同じ場所");
assert.equal(samePlaceByName("熊本城", "熊本城前"), false, "「前」が付くと別の場所");
assert.equal(samePlaceByName("熊本城稲荷神社", "白髭稲荷大明神"), false, "芯が違えば別の場所");
assert.equal(samePlaceByName("熊本城", "熊本城天然温泉"), false, "名前が伸びただけでは同じにしない");

// --- 統合（実データの座標） ---
// 熊本城（32.80536,130.70549）と特別史跡 熊本城（32.80602,130.70459）
// は約112m。肩書きの無い「熊本城」が代表になり、位置は先の候補のまま。
{
  const castle = poi("熊本城", 32.80536, 130.70549, "家庭裁判所前");
  const titled = poi("特別史跡 熊本城", 32.80602, 130.70459, "家庭裁判所前");
  const onsen = poi("熊本城天然温泉", 32.81084, 130.70153, "京町口");
  const kept = dedupePlaces([onsen, titled, castle]);
  assert.equal(kept.length, 2, "熊本城と特別史跡 熊本城は1つにまとまる");
  assert.equal(kept[0], onsen, "並び順は変えない");
  assert.equal(kept[1], castle, "代表は肩書きの無い名前で、先の位置に残る");
}
// 熊本城稲荷大明神と熊本城稲荷神社は約19m。代表は短い「神社」側。
{
  const daimyojin = poi("熊本城稲荷大明神", 32.80502, 130.70772, "市役所前（熊本）");
  const jinja = poi("熊本城稲荷神社", 32.80488, 130.70784, "市役所前（熊本）");
  const kept = dedupePlaces([daimyojin, jinja]);
  assert.equal(kept.length, 1, "稲荷大明神と稲荷神社は1つにまとまる");
  assert.equal(kept[0], jinja, "代表は熊本城稲荷神社");
}
// 近くにある別の小社（白髭稲荷大明神）は巻き込まない。
{
  const jinja = poi("熊本城稲荷神社", 32.80488, 130.70784, "市役所前（熊本）");
  const shirahige = poi("白髭稲荷大明神", 32.80495, 130.70774, "市役所前（熊本）");
  assert.equal(dedupePlaces([jinja, shirahige]).length, 2, "芯の違う近くの神社は残る");
}
// 名前が同じ場所でも、座標が離れていればまとめない（150m超）。
{
  const a = poi("熊本城稲荷神社", 32.80488, 130.70784, "市役所前（熊本）");
  const b = poi("熊本城稲荷大明神", 32.81000, 130.71500, "味噌天神前");
  assert.equal(dedupePlaces([a, b]).length, 2, "離れた同名施設は残る");
}
// バス停の「熊本城前」は、熊本城のすぐ近くでも別の候補として残る。
{
  const castle = poi("熊本城", 32.80536, 130.70549, "家庭裁判所前");
  const stop = { name: "熊本城前", label: "熊本城前", display_name: "熊本城前", lat: 32.80550, lon: 130.70560 };
  assert.equal(dedupePlaces([castle, stop]).length, 2, "熊本城前は統合しない");
}
// 支店名の付く候補は、近接した同名店舗でもまとめない。
{
  const a = { name: "セブンイレブン", branch: "熊本城前店", lat: 32.8050, lon: 130.7060, label: "セブンイレブン 熊本城前店", display_name: "セブンイレブン 熊本城前店" };
  const b = { name: "セブンイレブン", branch: "熊本市役所前店", lat: 32.8052, lon: 130.7061, label: "セブンイレブン 熊本市役所前店", display_name: "セブンイレブン 熊本市役所前店" };
  assert.equal(dedupePlaces([a, b]).length, 2, "支店が違う店舗は残る");
}

// --- 補足の分割と短縮 ---
assert.deepEqual(
  placeLabelParts(poi("熊本城稲荷神社", 32.80488, 130.70784, "市役所前（熊本）")),
  { main: "熊本城稲荷神社", near: "（市役所前近く）" },
  "停留所名のかっこ書きは落として短くする");
assert.deepEqual(
  placeLabelParts(poi("高野会高野病院", 32.79650, 130.73030, "帯山中学前（バイパス）")),
  { main: "高野会高野病院", near: "（帯山中学前近く）" },
  "入れ子のかっこ書きのある補足も分かれる");
assert.deepEqual(
  placeLabelParts(poi("熊本城", 32.80536, 130.70549, "家庭裁判所前")),
  { main: "熊本城", near: "（家庭裁判所前近く）" },
  "かっこ書きの無い補足はそのまま分ける");
assert.deepEqual(
  placeLabelParts(poi("熊本城山簡易郵便局", 32.77712, 130.65925, "城山小学校前（西回り）")),
  { main: "熊本城山簡易郵便局", near: "（城山小学校前近く）" },
  "長い補足も短くなる");
assert.deepEqual(
  placeLabelParts({ name: "熊本城前", label: "熊本城前", display_name: "熊本城前", lat: 32.8, lon: 130.7 }),
  { main: "熊本城前", near: "" },
  "補足の無い候補は名前だけ");

console.log("test-placechips: OK（同じ場所の重複を統合し、補足を分けて短くする）");
