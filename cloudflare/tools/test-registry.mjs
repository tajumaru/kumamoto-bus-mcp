import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

const excluded = new Set([
  // 除外するファイルを追加する場合は、ここにファイル名と理由を書く。
]);
const entries = await readdir(new URL("./", import.meta.url), { withFileTypes: true });
const files = new Set(entries
  .filter(entry => entry.isFile() && /^test-.*\.mjs$/.test(entry.name))
  .map(entry => entry.name));
const { scripts } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const registered = new Set([...scripts.test.matchAll(/\btools\/(test-[^\s"'&;|/]*\.mjs)\b/g)]
  .map(([, name]) => name));

const unregistered = [...files].filter(name => !registered.has(name) && !excluded.has(name));
const missing = [...registered].filter(name => !files.has(name));
assert.deepEqual({ unregistered, missing }, { unregistered: [], missing: [] });
console.log(`test-registry: OK（登録 ${registered.size} 本、除外 ${excluded.size} 本）`);
