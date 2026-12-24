// public/data.json から起動時・遅延読み込み用の分割ファイルを生成する。
//
// data.json（約19MB）には、バス停索引（stops）・路線名（routes）・
// 行き先（heads）・運行日グループ（groups）と、便（trips）・発車索引
// （times）が同居している。起動時に全部読み終えるまで検索すら
// 使えなかったため、検索に必要な分だけを抜き出した軽量版
// （stops-lite.json）を別ファイルにし、画面は lite を先に読んで
// 検索を有効化し、残りは必要な分だけ読み込む。
//
// 速度改善4で lite をさらに3ファイルに分けた:
// - stops-lite.json: 検索用コア（バス停の id・名前・読み・事業者・
//   のりば番号だけ）。起動時に先読みするのはこれだけ。
// - stops-routes.json: 路線情報（stopRoutes・routes・heads・groups）。
//   発車表示に必要で、起動直後に裏で読み、発車表示側でも待つ。
// - stops-geo.json: バス停の緯度経度（stops と同じ並びの [lat, lon]）。
//   近くのバス停と地図で使い、起動直後に裏で読む。
// 3ファイルとも版番号は data.json と同じものを使う（画面側で照合）。
//
// 使い方: node tools/build-lite.mjs
// data.json を差し替えたら（ダイヤ改正時など）必ず再実行すること。
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const source = new URL("../public/data.json", import.meta.url);
const target = new URL("../public/stops-lite.json", import.meta.url);
const routesTarget = new URL("../public/stops-routes.json", import.meta.url);
const geoTarget = new URL("../public/stops-geo.json", import.meta.url);

const sourceText = await readFile(source, "utf8");
// 版を付け直すときも、本体が同じなら同じハッシュになる。
const content = sourceText.replace(/^\{"version":"[a-f0-9]{64}",/, "{");
const data = JSON.parse(content);
const version = createHash("sha256").update(content).digest("hex");
const versioned = `{"version":"${version}",${content.slice(1)}`;
if (sourceText !== versioned) await writeFile(source, versioned);
// pf（のりば番号）は大半のバス停で空なので、空の時はキーごと省く
// （画面側は stop.pf の有無と空を同じ扱いにしている）。
// 緯度経度は stops-geo.json 側へ分けるので lite には入れない。
const slimStop = stop => {
  const { lat, lon, pf, ...rest } = stop;
  return stop.pf ? { ...rest, pf } : rest;
};
// 降車専用の停留所も含め、運行情報の対象路線を照合できるようにする。
const tripRoutes = [];
const pickupMeta = [];
for (const byGroup of Object.values(data.times)) {
  for (const [group, rows] of Object.entries(byGroup)) {
    for (const [, route, head, trip] of rows) {
      tripRoutes[trip] = route;
      // pickupCalls と同じく、最初の路線・行き先と全運行グループを採用する。
      const meta = pickupMeta[trip] ??= { route, head, groups: new Set() };
      meta.groups.add(Number(group));
    }
  }
}
const stopRoutes = data.stops.map(() => new Set());
data.trips.forEach((calls, trip) => {
  const route = tripRoutes[trip];
  if (route === undefined) return;
  for (const [stop] of calls) stopRoutes[stop].add(route);
});
const lite = {
  version,
  tripCount: data.trips.length,
  // 分割ファイルの数。times は chunkCount、trips は tripChunkCount
  // （export-data.py の write_chunks と必ず揃える）。
  chunkCount: 32,
  tripChunkCount: 256,
  stops: data.stops.map(slimStop),
};
// 市電乗換用。熊本の緯度で半径350mを含む矩形を使い、正確な距離判定は
// tramTransferLinks に任せる。同名の停留所は距離にかかわらず含める。
const tram = JSON.parse(await readFile(new URL("../public/tram.json", import.meta.url), "utf8"));
const times = {};
for (const stop of data.stops) {
  if (tram.stops.some(t => t.name === stop.name ||
      (Math.abs(t.lat - stop.lat) <= 0.0032 && Math.abs(t.lon - stop.lon) <= 0.0038))) {
    times[stop.id] = data.times[stop.id] ?? {};
  }
}
await writeFile(new URL("../public/tram-times.json", import.meta.url), JSON.stringify({ version, times }));

// 発車のない終点・降車専用区間も含め、times と同じ停留所範囲で分割する。
const arrivals = data.stops.map(() => []);
data.trips.forEach((calls, trip) => {
  const meta = pickupMeta[trip];
  if (!meta) return;
  const groups = [...meta.groups];
  calls.forEach(([stop, minutes, noDrop], position) => {
    arrivals[stop].push([trip, position, minutes, meta.route, meta.head, groups, noDrop ?? 0]);
  });
});
const arrivalsDir = new URL("../public/arrivals-chunks/", import.meta.url);
await mkdir(arrivalsDir, { recursive: true });
const buckets = Array.from({ length: lite.chunkCount }, () => ({}));
data.stops.forEach(({ id }, index) => {
  buckets[Math.floor(index * lite.chunkCount / data.stops.length)][id] = arrivals[index];
});
for (const [bucket, entries] of buckets.entries()) {
  await writeFile(new URL(`arrivals-${bucket}.json`, arrivalsDir), JSON.stringify({ version, arrivals: entries }));
}

const liteText = JSON.stringify(lite);
await writeFile(target, liteText);
console.log(`stops-lite.json を生成しました（${Buffer.byteLength(liteText)} バイト、バス停 ${lite.stops.length} 件）`);

const routesData = {
  version,
  stopRoutes: stopRoutes.map(routes => [...routes].sort((a, b) => a - b)),
  routes: data.routes,
  heads: data.heads,
  groups: data.groups,
};
const routesText = JSON.stringify(routesData);
await writeFile(routesTarget, routesText);
console.log(`stops-routes.json を生成しました（${Buffer.byteLength(routesText)} バイト）`);

const geoData = {
  version,
  geo: data.stops.map(stop => [stop.lat, stop.lon]),
};
const geoText = JSON.stringify(geoData);
await writeFile(geoTarget, geoText);
console.log(`stops-geo.json を生成しました（${Buffer.byteLength(geoText)} バイト）`);

execFileSync("python3", [
  fileURLToPath(new URL("./export-data.py", import.meta.url)),
  "--chunks-only",
  fileURLToPath(source),
], { stdio: "inherit" });
