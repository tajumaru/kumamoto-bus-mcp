import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";

const root = new URL("../public/", import.meta.url);
const html = await readFile(new URL("gallery.html", root), "utf8");
assert.doesNotMatch(html, /<img/i);
for (const pattern of [
  /<dialog[^>]*>[\s\S]*?<canvas/, /new IntersectionObserver/, /fetch\(/, /\.blob\(/,
  /URL\.createObjectURL\(/, /\.drawImage\(/, /URL\.revokeObjectURL\(/,
  /contextmenu[^}]*preventDefault\(\)/, /-webkit-touch-callout:\s*none/, /user-select:\s*none/,
]) assert.match(html, pattern);

const gallery = new URL("gallery/", root);
const works = JSON.parse(await readFile(new URL("gallery.json", gallery), "utf8"));
assert.ok(Array.isArray(works) && works.length > 0);
assert.match(html, /fetch\("\/gallery\/gallery\.json"\)/);
assert.match(html, /await response\.json\(\)/);
assert.doesNotMatch(html.replace(/<template[^>]*>[\s\S]*?<\/template>/g, ""), /class=["']piece["']/);
assert.doesNotMatch(html, /\.webp|data-(src|original)=/i);

const files = [];
for (const { file, original, title, year, width, height } of works) {
  assert.ok(typeof title === "string" && title.trim());
  assert.ok(!html.includes(title), title);
  assert.ok(Number.isInteger(year) && year >= 1000 && year <= 9999, title);
  for (const size of [width, height]) assert.ok(Number.isInteger(size) && size > 0, title);

  const names = original === undefined ? [file] : [file, original];
  for (const name of names) {
    assert.match(name, /^[\w-]+\.webp$/);
    const info = await stat(new URL(name, gallery));
    assert.ok(info.isFile() && info.size > 0, name);
    files.push(name);
  }
  if (original !== undefined) {
    assert.equal(original, !file.endsWith("-preview.webp")
      ? file.replace(/\.webp$/, "-original.webp")
      : file.replace(/-preview\.webp$/, ".webp"));
    assert.ok((await stat(new URL(file, gallery))).size < (await stat(new URL(original, gallery))).size);
  }
}
assert.deepEqual(files.sort(), (await readdir(gallery)).filter(name => name.endsWith(".webp")).sort());

const app = await readFile(new URL("index.html", root), "utf8");
const settings = app.match(/<main id="settings-view"[^>]*>([\s\S]*?)<\/main>/)[1];
assert.match(settings, /<a href="\/gallery"[^>]*>.*のるくまギャラリー<\/a>/);
console.log("gallery OK");
