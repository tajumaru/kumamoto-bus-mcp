// 直通検索の表示上限（8件）で隠れる便も含め、候補を選ぶ判定を全区間で試す。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL("../public/" + path, import.meta.url), "utf8");
const data = JSON.parse(await read("data.json"));
const tripMap = JSON.parse(await read("trip-map.json"));
assert.equal(tripMap.version, data.version, "便対応表の版が違います");

const source = await read("js/departures.js");
const start = source.indexOf("function directAlightPosition(");
const end = source.indexOf("\n}\n", start);
assert.ok(start >= 0 && end > start, "直通検索の判定が見つかりません");
const directAlightPosition = new Function("data", "return " + source.slice(start, end + 2))(data);

const ids = new Map();
for (const { name, id } of data.stops) {
  if (!ids.has(name)) ids.set(name, new Set());
  ids.get(name).add(id);
}
const names = data.stops.map(stop => stop.name);
const loops = new Set();
data.trips.forEach((calls, index) => {
  if (new Set(calls.map(([stop]) => names[stop])).size < calls.length) loops.add(index);
});

function clock(minutes) {
  return Math.floor(minutes / 60) + ":" + String(minutes % 60).padStart(2, "0");
}

let checked = 0;
let errors = 0;
for (const [origin, platforms] of ids) {
  const originIds = [...platforms];
  for (const group of new Set(originIds.flatMap(id => Object.keys(data.times[id] || {})))) {
    // 逆回りや、同じ便で長さの違う周回を比較しないようにする。
    const sections = new Map();
    for (const id of originIds) {
      for (const [dep, route, , index] of data.times[id]?.[group] || []) {
        const calls = data.trips[index];
        const pos = calls.findIndex(([stop, time]) => data.stops[stop].id === id && time === dep);
        assert.ok(pos >= 0, `便 ${index} の発車位置が不明です`);
        let visit = 1;
        for (let i = 0; i < pos; i++) {
          if (names[calls[i][0]] === origin) visit++;
        }
        const key = `${route}/${visit}`;
        if (!sections.has(key)) sections.set(key, []);
        sections.get(key).push({ calls, pos, dep, index });
      }
    }
    for (const rows of sections.values()) {
      if (!rows.some(row => loops.has(row.index))) continue;
      const fastest = new Map();
      const candidates = [];
      for (const { calls, pos, dep, index } of rows) {
        const seen = new Set([origin]);
        let later;
        for (let i = pos + 1; i < calls.length; i++) {
          const [stop, time, noDrop] = calls[i];
          const dest = names[stop];
          // 降車専用の再訪は除外。目的地へ先に着く場合も再訪扱いしない。
          if (dest === origin && time > dep &&
              data.times[data.stops[stop].id]?.[group]?.some(row => row[3] === index && row[0] === time)) {
            later = time;
          }
          if (noDrop === 1 || seen.has(dest)) continue;
          seen.add(dest);
          let arr = time;
          if (loops.has(index)) {
            checked++;
            const alight = directAlightPosition(calls, pos, ids.get(dest), originIds, group, index);
            if (alight < 0) continue;
            arr = calls[alight][1];
            candidates.push({ index, dep, dest, duration: arr - dep, later });
          }
          if (arr >= dep && (!fastest.has(dest) || arr - dep < fastest.get(dest))) {
            fastest.set(dest, arr - dep);
          }
        }
      }
      for (const { index, dep, dest, duration, later } of candidates) {
        const best = fastest.get(dest);
        // 乗換検索の待ち時間上限（60分）以上余計にかかり、かつ最短の3倍以上。
        const reasons = [];
        if (later != null) reasons.push(`同じ便に${clock(later)}にも乗れます`);
        if (duration >= best + 60 && duration >= best * 3) reasons.push(`所要${duration}分、最短${best}分`);
        if (!reasons.length) continue;
        const trips = tripMap.entries[index]?.map(([id]) => id).join(", ") || "#" + index;
        console.error(`${trips} ${origin}（${clock(dep)}発）→${dest}: ${reasons.join("、")}`);
        errors++;
      }
    }
  }
}
console.log(`全${data.trips.length}便、再訪${loops.size}便、${checked}区間を点検。異常${errors ? errors + "件" : "なし"}`);
if (errors) process.exitCode = 1;
