// cloudflare で node tools/release-bump.mjs <新版番号>
import { readFileSync, writeFileSync } from "node:fs";

const [next] = process.argv.slice(2);
if (process.argv.length !== 3 || !/^[1-9]\d*$/.test(next) || !Number.isSafeInteger(Number(next))) {
  throw new Error("使い方: node tools/release-bump.mjs <正の整数>");
}

const targets = [
  ["public/sw.js", /^(const CACHE_NAME = "busdoko-v)(\d+)";/gm],
  ["public/js/core.js", /^(const APP_VERSION = )(\d+);/gm],
  ["public/index.html", /^(<meta name="busdoko-app-version" content=")(\d+)">/gm],
  ["tools/test-sw.mjs", /^(const expectedCache = "busdoko-v)(\d+)";/gm],
];

// 全ファイルの位置と現行値を確定してから書き込む。
const changes = targets.map(([path, pattern]) => {
  const url = new URL("../" + path, import.meta.url);
  const source = readFileSync(url, "utf8");
  const matches = [...source.matchAll(pattern)];
  if (matches.length !== 1) throw new Error(path + " の版番号を一意に特定できません");
  const [match] = matches;
  const start = match.index + match[1].length;
  const current = match[2];
  return { path, url, current, output: source.slice(0, start) + next + source.slice(start + current.length) };
});
const current = changes[0].current;
if (changes.some(change => change.current !== current)) {
  throw new Error("4点の版番号が一致しません: " + changes.map(c => c.path + "=" + c.current).join(", "));
}
if (Number(next) < Number(current)) throw new Error("現行版より小さい番号です");
for (const change of changes) {
  if (current !== next) writeFileSync(change.url, change.output);
  console.log(`${change.path}: ${current} → ${next}`);
}
