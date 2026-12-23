import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../public/", import.meta.url);
const html = await readFile(new URL("pay.html", root), "utf8");
for (const [key, value] of Object.entries({
  type: "website",
  site_name: "Kumamoto BusDoko",
  title: "払い方 | くまもとバスどこ？",
  description: "路線バスと熊本市電で使える支払い方法とタッチのタイミング。",
  url: "https://norukuma.com/pay",
  image: "https://norukuma.com/og.png",
  "image:width": "1200",
  "image:height": "630",
  "image:type": "image/png",
})) assert.ok(html.includes(`property="og:${key}" content="${value}"`), key);
assert.match(html, /name="twitter:card" content="summary_large_image"/);

const table = html.match(/<table>([\s\S]*?)<\/table>/)[1];
assert.doesNotMatch(table, /QR決済/);
assert.match(html, /<\/table>\s*<p>市電はQR決済も使えます<\/p>/);
const plain = (cell) => cell.replace(/<[^>]+>/g, "").trim();
const headers = [...table.matchAll(/<th scope="col">([\s\S]*?)<\/th>/g)];
assert.deepEqual(headers.map((m) => plain(m[1]).replace(/\s/g, "")), [
  "路線バス九州産交バス・産交バス・熊本電鉄・熊本バス・熊本都市バス",
  "熊本市電均一運賃（大人200円）",
]);

const rows = [...table.matchAll(/<tr>\s*<th scope="row"(?: class="kumamon")?>(.*?)<\/th>([\s\S]*?)<\/tr>/g)];
const both = "乗る時と降りる時、両方タッチ";
assert.deepEqual(rows.map(([, label, cells]) => [
  plain(label),
  ...[...cells.matchAll(/<td>([\s\S]*?)<\/td>/g)].map((m) => plain(m[1])),
]), [
  ["全国の交通系IC", "使えないSuica・SUGOCA・nimocaなど2024年11月に終了", "使える" + both],
  ["タッチ決済", "使えるクレジットカード等" + both, "使える降りる時だけタッチ"],
  ["くまモンのICカード", "使える2027年9月30日まで", "使える" + both],
  ["現金", "使える乗る時に整理券を取り、降りる時に払う。おつりは出ません（両替機あり）", "使える"],
]);
assert.match(rows[0][2], /^\s*<td><strong class="unavailable">使えない<\/strong>/);
assert.equal(table.match(/<strong>使える<\/strong>/g)?.length, 7);

const sources = html.match(/<footer>\s*<h2>根拠<\/h2>([\s\S]*?)<\/footer>/)[1];
assert.match(sources, /2026年12月に確認/);
for (const host of ["www.kotsu-kumamoto.jp", "kyusanko.co.jp", "www.higobank.co.jp"]) {
  assert.ok(sources.includes(`href="https://${host}/`), host);
}
const app = await readFile(new URL("index.html", root), "utf8");
assert.match(app, /id="itinerary-pay-note".*<\/p>\s*<p[^>]*><a href="\/pay">/);
