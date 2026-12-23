// 遅れ記録を日別CSVに保存する。終了日を含む。省略時は1日分。
// node tools/delay-archive.mjs 20261222 --out archive
// node tools/delay-archive.mjs 20261216 20261222 --saved names.txt --list
// --saved は保存済みファイル名を1行に1件。--list を外すと欠落日だけ取得する。
// 出力先の既存CSVも保存済みとする。再取得には空の出力先を指定する。
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { USUAL_BANDS } from "../src/delay-map.mjs";

const bands = Object.entries(USUAL_BANDS);
const readme = `# バスどこ遅れ記録

delay-YYYYMMDD.csv は1日分の停留所・時間帯別集計です（UTF-8、LF）。
遅れが60秒以上の便だけが対象です。sum_max_delay_sec の合計を n の合計で割ると、
対象便だけの平均最大遅れ（秒）が求まります。全便の平均は求められません。
観測が途切れた日も観測できた分を収録します。

- date は記録日（日本時間、YYYYMMDD）
- weekday は曜日（0＝日曜、1＝月曜、…、6＝土曜）
- stop_id は停留所ID
- band は定刻の時間帯（日本時間）。2026-12-22から記録し、それ以前は空欄です。
  ${bands.map(([name, [start, end]]) => `${name} は${start}時以上${end}時未満`).join("、")}。その他・不明は other です。
- n は観測件数（便と停留所の組ごとに1件）
- sum_max_delay_sec は各便のその停留所での最大遅れの合計（秒）
- max_delay_sec はそのうち最大の遅れ（秒）
`;

function parseDate(date) {
  const day = new Date(date.replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3T00:00:00Z"));
  if (!/^\d{8}$/.test(date) || isNaN(day) || formatDate(day) !== date) {
    throw new Error(`日付が不正です: ${date}`);
  }
  return day;
}

function formatDate(day) {
  return day.toISOString().slice(0, 10).replaceAll("-", "");
}

export function missingDates(start, end = start, saved = []) {
  const day = parseDate(start);
  const last = parseDate(end);
  if (day > last) throw new Error("終了日が開始日より前です");
  const names = new Set(saved);
  const dates = [];
  for (; day <= last; day.setUTCDate(day.getUTCDate() + 1)) {
    const date = formatDate(day);
    if (!names.has(`delay-${date}.csv`)) dates.push(date);
  }
  return dates;
}

function csvField(value) {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function archiveBand(date, band) {
  if (date < "20261222") return "";
  // daily は区分名を返す。元の定刻（時）でも同じ境界を使う。
  if (typeof band === "number") {
    return bands.find(([, [start, end]]) => start <= band && band < end)?.[0] ?? "other";
  }
  return band ?? "other";
}

export function dailyCsv({ date, delayedRows }) {
  const weekday = parseDate(date).getUTCDay();
  const lines = ["date,weekday,stop_id,band,n,sum_max_delay_sec,max_delay_sec"];
  for (const { stopId, band, n, sumMaxDelaySec, maxDelaySec } of delayedRows) {
    if (typeof stopId !== "string" || ![n, sumMaxDelaySec, maxDelaySec].every(Number.isFinite)) {
      throw new Error("遅れ集計の行が不正です");
    }
    lines.push([date, weekday, stopId, archiveBand(date, band), n, sumMaxDelaySec, maxDelaySec].map(csvField).join(","));
  }
  return lines.join("\n") + "\n";
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    out: { type: "string", default: "delay-archive" },
    saved: { type: "string" },
    list: { type: "boolean" },
  } });
  if (!positionals.length || positionals.length > 2) {
    throw new Error("使い方: node tools/delay-archive.mjs YYYYMMDD [YYYYMMDD] [--out DIR] [--saved FILE] [--list]");
  }
  const { out, saved, list } = values;
  const names = existsSync(out) ? readdirSync(out) : [];
  if (saved) names.push(...readFileSync(saved, "utf8").split(/\r?\n/));
  const dates = missingDates(positionals[0], positionals[1], names);
  if (list) {
    for (const date of dates) console.log(date);
    return;
  }
  mkdirSync(out, { recursive: true });
  const guide = join(out, "README.md");
  if (!existsSync(guide)) writeFileSync(guide, readme);
  for (const date of dates) {
    try {
      const response = await fetch(`https://norukuma.com/api/delay-record/daily?date=${date}`,
        { signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const daily = await response.json();
      if (daily.date !== date || !Array.isArray(daily.delayedRows)) throw new Error("日別集計の応答が不正です");
      const file = join(out, `delay-${date}.csv`);
      writeFileSync(file + ".tmp", dailyCsv(daily));
      renameSync(file + ".tmp", file);
      console.log(file);
    } catch (error) {
      console.error(`${date}: ${error.message}`);
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
