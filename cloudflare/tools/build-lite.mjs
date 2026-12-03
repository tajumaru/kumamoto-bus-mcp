// public/data.json から public/stops-lite.json を生成する。
//
// data.json（約19MB）には、バス停索引（stops）・路線名（routes）・
// 行き先（heads）・運行日グループ（groups）と、便（trips）・発車索引
// （times）が同居している。起動時に全部読み終えるまで検索すら
// 使えなかったため、検索とバス停表示に必要な分だけを抜き出した
// 軽量版（stops-lite.json）を別ファイルにし、画面は lite を先に
// 読んで検索を有効化、data.json は裏で読み込む。
//
// 使い方: node tools/build-lite.mjs
// data.json を差し替えたら（ダイヤ改正時など）必ず再実行すること。
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const source = new URL("../public/data.json", import.meta.url);
const target = new URL("../public/stops-lite.json", import.meta.url);

const sourceText = await readFile(source, "utf8");
// 版を付け直すときも、本体が同じなら同じハッシュになる。
const content = sourceText.replace(/^\{"version":"[a-f0-9]{64}",/, "{");
const data = JSON.parse(content);
const version = createHash("sha256").update(content).digest("hex");
const versioned = `{"version":"${version}",${content.slice(1)}`;
if (sourceText !== versioned) await writeFile(source, versioned);
// pf（のりば番号）は大半のバス停で空なので、空の時はキーごと省く
// （画面側は stop.pf の有無と空を同じ扱いにしている）。これ以外は
// data.json の部分集合そのまま。
const slimStop = stop => {
  if (stop.pf) return stop;
  const { pf, ...rest } = stop;
  return rest;
};
const lite = {
  version,
  stops: data.stops.map(slimStop),
  routes: data.routes,
  heads: data.heads,
  groups: data.groups,
};
const text = JSON.stringify(lite);
await writeFile(target, text);
console.log(`stops-lite.json を生成しました（${Buffer.byteLength(text)} バイト、バス停 ${lite.stops.length} 件）`);
