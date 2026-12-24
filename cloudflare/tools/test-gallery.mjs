import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";

const root = new URL("../public/", import.meta.url);
const html = await readFile(new URL("gallery.html", root), "utf8");
assert.doesNotMatch(html, /<img/i);
for (const pattern of [
  /<dialog[^>]*>[\s\S]*?<canvas/, /new IntersectionObserver/, /fetch\(/, /\.blob\(/,
  /URL\.createObjectURL\(/, /\.drawImage\(/, /URL\.revokeObjectURL\(/,
  /contextmenu[^}]*preventDefault\(\)/, /-webkit-touch-callout:\s*none/, /user-select:\s*none/,
]) assert.match(html, pattern);

const works = [
  ["logo", "のるくまロゴ（一筆書き）", "2026"],
  ["salon", "美容室の絵", "2027"],
  ["grass", "草の上で", "2026"],
  ["milmake", "ミルメーク どっち？", "2026"],
  ["tsuruya", "通町筋", "2026"],
  ["jindaiko", "仁鼓", "2026"],
];
const pieces = html.split('<div class="piece">').slice(1);
assert.equal(pieces.length, works.length);
for (const [index, [name, title, year]] of works.entries()) {
  const path = `gallery/${name}.webp`;
  assert.ok((await stat(new URL(path, root))).size > 0);
  if (name === "tsuruya") {
    const preview = "gallery/tsuruya-preview.webp";
    const size = (await stat(new URL(preview, root))).size;
    assert.ok(size > 0 && size < (await stat(new URL(path, root))).size);
    assert.ok(pieces[index].includes(`data-src="/${preview}" data-original="/${path}"`));
  } else {
    assert.ok(pieces[index].includes(`data-src="/${path}"`));
  }
  assert.ok(pieces[index].includes(`class="t">${title}</div><div class="y">${year}</div>`));
}
const app = await readFile(new URL("index.html", root), "utf8");
const settings = app.match(/<main id="settings-view"[^>]*>([\s\S]*?)<\/main>/)[1];
assert.match(settings, /<a href="\/gallery"[^>]*>.*のるくまギャラリー<\/a>/);
console.log("gallery OK");
