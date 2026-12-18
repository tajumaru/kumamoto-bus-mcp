// node tools/check-version-gap.mjs: 未コミットの変更がなければ直近の版変更を検査する。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const path = "public/js/core.js";
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
function version(source) {
  const match = source.match(/^const APP_VERSION = (\d+);/m);
  if (!match) throw new Error("APP_VERSION を取得できません");
  return Number(match[1]);
}

const current = version(readFileSync(new URL(path, root), "utf8"));
let previous = version(git("show", "HEAD:./" + path));
if (previous === current) {
  // 通常のコミットや同じ版のマージを飛ばす。
  const history = git("log", "--first-parent", "-G", "^const APP_VERSION =", "--format=%H", "--", path);
  for (const hash of history.trim().split("\n").filter(Boolean)) {
    previous = version(git("show", hash + "^:./" + path));
    if (previous !== current) break;
  }
}
if (previous === current) throw new Error("直前の版を取得できません");
console.log(`v${previous} → v${current}`);
if (current !== previous + 1) {
  console.error("版番号が連番ではありません");
  process.exitCode = 1;
}
