// 施設カテゴリ検索の重複除去（dedupePoiResults）のテスト
// （レビュー第5弾・低8）。表示ラベルと距離の丸め表示が同じでも、
// 別地点の同名店舗は落とさない。同名＋近接座標の真の重複だけ落とす。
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

const factory = new Function(
  `${sliceFunction("distanceMeters")}\n${sliceFunction("dedupePoiResults")}\n` +
  "return { dedupePoiResults, distanceMeters };",
);
const { dedupePoiResults, distanceMeters } = factory();

// 監査の再現条件：中心 (33.00155, 130.43666) から約2.8km の同名
// コンビニ2店。距離表示はどちらも「約2.8km」に丸まり、表示名も
// 同じ（最寄りバス停が同じ）ため、以前の除去では遠い方が消えた。
const center = { lat: 33.00155, lon: 130.43666 };
const mk = (name, lat, lon) => ({
  name, lat, lon, display_name: `${name}（イオンタウン近く）`,
  distance: distanceMeters(center.lat, center.lon, { lat, lon }),
});
const shopA = mk("セブン-イレブン", 33.02675, 130.43666); // 北へ約2.8km
const shopB = mk("セブン-イレブン", 32.97655, 130.43666); // 南へ約2.8km
assert.ok(Math.abs(shopA.distance - shopB.distance) < 100,
  "前提：2店の距離表示は同じ丸めになる");

const kept = dedupePoiResults([shopA, shopB].sort((a, b) => a.distance - b.distance));
assert.equal(kept.length, 2, "別地点の同名店舗は両方残る");

// 同名でも 50m 以内の近接は同じ施設の重複として1件に寄せる。
const dupNear = mk("セブン-イレブン", 33.02675 + 0.0002, 130.43666); // 約22m
const withDup = dedupePoiResults([shopA, dupNear, shopB].sort((a, b) => a.distance - b.distance));
assert.equal(withDup.length, 2, "近接した同名の重複は1件に寄せる");
assert.ok(withDup.includes(shopB), "離れた同名店舗は残る");

// 名前が違えば近接していても落とさない。
const other = mk("ファミリーマート", 33.02675 + 0.0002, 130.43666);
assert.equal(dedupePoiResults([shopA, other]).length, 2, "別名の近接施設は残る");

console.log("test-poidedupe: OK（別地点の同名店舗を落とさず、近接重複だけ寄せる）");
