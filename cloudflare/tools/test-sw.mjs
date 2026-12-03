// public/sw.js の静的テスト。
// 構文チェックと、キャッシュ／Push 受け口の要所が残っていることを検証する。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const sw = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");

// --- 構文チェック ---
const file = join(tmpdir(), `busdoko-sw-${process.pid}.js`);
await writeFile(file, sw);
try {
  await run(process.execPath, ["--check", file]);
} catch (error) {
  assert.fail(`sw.js の構文エラー:\n${error.stderr || error.message}`);
} finally {
  await rm(file, { force: true });
}

// --- キャッシュまわり（既存の fetch ハンドラを壊していないこと） ---
assert.match(sw, /const CACHE_NAME = "busdoko-v12";/, "キャッシュ名は busdoko-v12");
assert.ok(sw.includes('addEventListener("fetch"'), "fetch ハンドラがある");
assert.ok(sw.includes('url.pathname.startsWith("/api/")'), "/api/ をキャッシュしない分岐が残っている");
assert.ok(sw.includes('"/stops-lite.json"'), "install 時に stops-lite.json を先読みキャッシュする");

// --- Push の受け口 ---
assert.ok(sw.includes('addEventListener("push"'), "push ハンドラがある");
assert.ok(sw.includes("showNotification"), "push で通知を表示する");
assert.ok(sw.includes('addEventListener("notificationclick"'), "notificationclick ハンドラがある");
assert.ok(sw.includes("openWindow"), "通知タップでアプリを開く分岐がある");

console.log("test-sw: OK（sw.js の構文、キャッシュ分岐、push / notificationclick ハンドラを確認）");
