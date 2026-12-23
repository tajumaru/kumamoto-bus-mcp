import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../public/", import.meta.url);
const html = await readFile(new URL("pay.html", root), "utf8");
for (const [key, value] of Object.entries({
  type: "website",
  site_name: "Kumamoto BusDoko",
  title: "払い方 | くまもとバスどこ？",
  url: "https://norukuma.com/pay",
  image: "https://norukuma.com/og.png",
  "image:width": "1200",
  "image:height": "630",
  "image:type": "image/png",
})) assert.ok(html.includes(`property="og:${key}" content="${value}"`), key);
assert.match(html, /name="twitter:card" content="summary_large_image"/);

const [bus, tram, sources] = html.split(/<h2>(?:熊本市電|根拠)<\/h2>/);
assert.match(bus, /使えない<\/strong>全国の交通系IC/);
assert.match(bus, /両方タッチ/);
assert.match(bus, /2027年9月30日/);
assert.match(tram, /200円/);
assert.match(tram, /降りる時だけタッチ/);
for (const host of ["www.kotsu-kumamoto.jp", "kyusanko.co.jp", "www.higobank.co.jp"]) {
  assert.ok(sources.includes(`href="https://${host}/`), host);
}
const app = await readFile(new URL("index.html", root), "utf8");
assert.match(app, /id="itinerary-pay-note".*<\/p>\s*<p[^>]*><a href="\/pay">/);
