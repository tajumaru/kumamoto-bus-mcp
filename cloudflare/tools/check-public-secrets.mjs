// 公開物を拡張子によらず調べる。検出した値はログに書かない。
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../public/", import.meta.url));
const patterns = [
  ["秘密鍵", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/g],
  ["APIキー・トークン", /\b(?:AKIA[A-Z0-9]{16}|AIza[\w-]{35}|gh[pousr]_[a-zA-Z0-9]{36,}|github_pat_\w{40,}|sk-(?:live-|proj-)?[\w-]{24,}|sk_live_\w{20,}|xox[baprs]-[\w-]{20,})/g],
  ["鍵やトークンの設定", /(?:private[_-]?key|api[_-]?key|client[_-]?secret|access[_-]?key|token|secret)["']?\s*[:=]\s*["'`]?([a-z0-9+_.\/-]{24,})/gi],
  ["署名付きトークン", /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{20,}/g],
  ["認証情報", /\bBearer\s+[a-zA-Z0-9_.\/-]{24,}/gi],
];

let checked = 0;
let found = 0;
async function scan(dir) {
  for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      await scan(path);
      continue;
    }
    // 画像などに埋め込まれた ASCII も読み落とさない。
    const text = await readFile(join(root, path), "latin1");
    checked++;
    for (const [label, pattern] of patterns) {
      for (const match of text.matchAll(pattern)) {
        const line = text.slice(0, match.index).split("\n").length;
        console.error(`public/${path}:${line} ${label}`);
        found++;
      }
    }
  }
}

await scan("");
console.log(`公開ファイル ${checked} 件を点検。秘密鍵などの候補 ${found} 件`);
if (found) process.exitCode = 1;
