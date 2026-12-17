import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "release-bump-"));
try {
  mkdirSync(join(dir, "tools"));
  mkdirSync(join(dir, "public/js"), { recursive: true });
  const paths = ["public/sw.js", "public/js/core.js", "public/index.html", "tools/test-sw.mjs"];
  for (const path of [...paths, "tools/release-bump.mjs"]) {
    writeFileSync(join(dir, path), readFileSync(new URL("../" + path, import.meta.url)));
  }
  const read = () => paths.map(path => readFileSync(join(dir, path), "utf8"));
  const bump = value => execFileSync(process.execPath, ["tools/release-bump.mjs", String(value)],
    { cwd: dir, stdio: "pipe" });
  const before = read();
  const current = Number(before[1].match(/const APP_VERSION = (\d+);/)[1]);
  const next = current + 1;
  const prefixes = ['const CACHE_NAME = "busdoko-v', "const APP_VERSION = ",
    '<meta name="busdoko-app-version" content="', 'const expectedCache = "busdoko-v'];
  bump(next);
  const after = read();
  for (const [i, prefix] of prefixes.entries()) {
    assert.ok(after[i].includes(prefix + next), paths[i]);
    assert.equal(after[i], before[i].replace(prefix + current, prefix + next));
  }
  assert.throws(() => bump(current), /現行版より小さい/);
  assert.throws(() => bump("1.5"), /正の整数/);
  assert.deepEqual(read(), after);
  writeFileSync(join(dir, paths[3]), before[3]);
  const mismatch = read();
  assert.throws(() => bump(next + 1), /一致しません/);
  assert.deepEqual(read(), mismatch);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log("test-release-bump: OK");
