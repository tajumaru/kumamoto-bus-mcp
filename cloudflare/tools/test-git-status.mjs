import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { publicScripts } from "./public-js.mjs";

const root = new URL("../", import.meta.url);
const tracked = execFileSync("git", ["ls-files", "-z", "--", "public/js/"], {
  cwd: root, encoding: "utf8",
}).split("\0").filter(file => file.endsWith(".js")).sort();
assert.deepEqual(await publicScripts(root), tracked, "public/js の実ファイルと Git の追跡対象が不一致");
console.log("test-git-status: OK");
