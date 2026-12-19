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
const committed = version(git("show", "HEAD:./" + path));
function lastVersionChange() {
  // 通常のコミットや同じ版のマージを飛ばす。
  const history = git("log", "--first-parent", "-G", "^const APP_VERSION =", "--format=%H", "--", path);
  for (const hash of history.trim().split("\n").filter(Boolean)) {
    const previous = version(git("show", hash + "^:./" + path));
    if (previous !== committed) return { hash, previous };
  }
  throw new Error("直前の版を取得できません");
}

const change = committed === current ? lastVersionChange() : null;
const previous = change ? change.previous : committed;
console.log(`v${previous} → v${current}`);
if (current !== previous + 1) {
  console.error("版番号が連番ではありません");
  process.exitCode = 1;
}

// 画面の変更は版上げを判断する材料に限り、連番の判定には使わない。
try {
  // 版番号自体が未コミットの場合も、最後に記録された版上げから比べる。
  const screenBase = (change || lastVersionChange()).hash;
  const screens = ["public/js/", "public/style.css", "public/index.html", "public/sw.js"];
  const changed = git("diff", "--relative", "--name-only", "--no-renames", "-z", screenBase, "--", ...screens);
  const added = git("ls-files", "--others", "--exclude-standard", "-z", "--", ...screens);
  const files = (changed + added).split("\0").filter(file => file && !/\.(json|csv|geojson)$/i.test(file));
  if (files.length) {
    console.log("版上げ以降に変更された画面ファイル");
    for (const file of files.sort()) console.log("  " + file);
  } else {
    console.log("版上げ以降、画面の変更はありません");
  }
} catch (error) {
  console.warn("画面の変更を確認できませんでした", error.message);
}
