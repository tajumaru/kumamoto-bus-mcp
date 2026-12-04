// 都市版アプリの生成スクリプト（Node.js 標準ライブラリのみ）。
//
// 使い方:
//   node kit/generate.mjs kit/cities/<city>.json <dataDir> <outDir>
//
// - kit/template/ を outDir へコピーし、テキストファイル内の
//   __トークン__ を設定ファイル（<city>.json）の値で置換する。
// - <dataDir> にある data.json / trip-map.json（必須）と
//   route-map.json（あれば）を outDir/public/ へ配置する。
// - outDir が既に存在して空でない場合は安全のため停止する。
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [configPath, dataDir, outDir] = process.argv.slice(2);
if (!configPath || !dataDir || !outDir) {
  console.error("使い方: node kit/generate.mjs kit/cities/<city>.json <dataDir> <outDir>");
  process.exit(1);
}

const kitDir = path.dirname(fileURLToPath(import.meta.url));
const templateDir = path.join(kitDir, "template");

const config = JSON.parse(await readFile(configPath, "utf8"));
const values = Object.entries(config).filter(([key]) => !key.startsWith("_"));
if (!values.length) {
  console.error(`設定ファイルに値がありません: ${configPath}`);
  process.exit(1);
}

if (existsSync(outDir) && (await readdir(outDir)).length) {
  console.error(`出力先が空ではありません（上書きしません）: ${outDir}`);
  process.exit(1);
}

await cp(templateDir, outDir, { recursive: true });

// テキストとして扱う拡張子。これ以外（画像など）はそのままコピーされる。
const TEXT_EXT = new Set([".html", ".css", ".js", ".mjs", ".json", ".toml", ".webmanifest", ".py", ".md", ".txt"]);
const TOKEN_PATTERN = /__[A-Z][A-Z0-9_]*__/g;

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else files.push(full);
  }
  return files;
}

let replaced = 0;
const leftovers = [];
for (const file of await walk(outDir)) {
  if (!TEXT_EXT.has(path.extname(file)) && path.basename(file) !== "_headers") continue;
  let text = await readFile(file, "utf8");
  for (const [key, value] of values) {
    const token = `__${key}__`;
    const count = text.split(token).length - 1;
    if (count) {
      text = text.split(token).join(String(value));
      replaced += count;
    }
  }
  await writeFile(file, text);
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    leftovers.push(`${path.relative(outDir, file)}: ${match[0]}`);
  }
}
if (leftovers.length) {
  console.error("未置換のトークンが残っています（設定ファイルに値がありません）:");
  for (const line of leftovers) console.error(`  ${line}`);
  process.exit(1);
}

// 都市データの配置
const publicDir = path.join(outDir, "public");
await mkdir(publicDir, { recursive: true });
for (const name of ["data.json", "trip-map.json"]) {
  const from = path.join(dataDir, name);
  if (!existsSync(from)) {
    console.error(`必須データがありません: ${from}`);
    process.exit(1);
  }
  await cp(from, path.join(publicDir, name));
}
const routeMap = path.join(dataDir, "route-map.json");
if (existsSync(routeMap)) {
  await cp(routeMap, path.join(publicDir, "route-map.json"));
} else {
  console.warn("注意: route-map.json が無いため、運行情報の「このバス停に関係」表示は無効になります。");
}

console.log(`生成しました: ${outDir}（トークン置換 ${replaced} か所）`);
