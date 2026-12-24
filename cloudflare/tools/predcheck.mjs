// node cloudflare/tools/predcheck.mjs sample|report
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { jstDate, midnight, rejudgeArchive, reportForDate, sample } from "../src/predcheck.mjs";
export { report, sample } from "../src/predcheck.mjs";

function readRecords(path) {
  try {
    return readFileSync(path, "utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

async function fetchJson(path, timeoutMs, withStale = false) {
  const response = await fetch(`https://norukuma.com${path}`, {
    redirect: "error", signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`${path} が HTTP ${response.status}`);
  const body = await response.json();
  return withStale ? { ...body, stale: response.headers.has("X-RT-Stale") } : body;
}

async function main(mode, date) {
  const path = process.env.BUSDOKO_PREDCHECK_PATH ??
    join(dirname(fileURLToPath(import.meta.url)), "data", "predcheck.jsonl");
  if (mode === "report" || mode === "nightly") {
    date ||= jstDate(Math.floor(Date.now() / 1000) - 23 * 3600 - 50 * 60);
    if (!/^\d{8}$/.test(date) || jstDate(midnight(date)) !== date) {
      throw new Error("集計日は YYYYMMDD で指定してください");
    }
    if (mode === "report") {
      const records = readRecords(path);
      process.stdout.write(reportForDate(rejudgeArchive(records), date));
      const coverage = records.filter(row => row.kind === "coverage");
      for (const { sampledAt, coveredFrom } of coverage) {
        console.error(new Date(sampledAt * 1000).toISOString(),
          coveredFrom == null ? "stale" : new Date(coveredFrom * 1000).toISOString());
      }
    } else {
      const response = await fetch(`https://norukuma.com/api/predcheck?date=${date}`, {
        redirect: "error", signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) throw new Error(`採取履歴の取得に失敗しました（HTTP ${response.status}）`);
      process.stdout.write(await response.text());
    }
    return;
  }
  if (mode !== "sample") throw new Error("使い方: node cloudflare/tools/predcheck.mjs sample|report|nightly [YYYYMMDD]");

  const data = JSON.parse(readFileSync(new URL("../public/data.json", import.meta.url), "utf8"));
  const tripMap = await fetchJson("/trip-map.json", 60_000);
  if (!tripMap.version || data.version !== tripMap.version) {
    throw new Error("data.json と trip-map.json の版が一致しません");
  }
  const snapshot = await fetchJson("/api/rt", 60_000, true);
  if (!snapshot.trips || typeof snapshot.trips !== "object" || Array.isArray(snapshot.trips)) {
    throw new Error("/api/rt に便の一覧がありません");
  }
  const records = sample(readRecords(path), data, tripMap, snapshot, Math.floor(Date.now() / 1000));
  mkdirSync(dirname(path), { recursive: true });
  const tempPath = `${path}.${process.pid}.tmp`;
  writeFileSync(tempPath, records.map((row) => JSON.stringify(row) + "\n").join(""));
  renameSync(tempPath, path);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv[2], process.argv[3]);
}
