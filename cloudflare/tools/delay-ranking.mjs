// 遅れがちな便ランキングの集計。
// 本番サーバーが便ごとに蓄積している遅れ傾向（RtStore の trends /
// trendProgress）を、本番 /api/rt の ?trips= バッチ照会で全便分集め、
// 時刻表データ（public/data.json / public/trip-map.json）でラベル付け
// して Markdown にする。bus-delay-ranking ワークフローが週1回実行し、
// 結果は cloudflare/analysis/delay-ranking.md への更新 PR になる。
// ローカル実行も同じ: node tools/delay-ranking.mjs [出力先]
import { readFile, writeFile, mkdir } from "node:fs/promises";

const BASE_URL = process.env.BUSDOKO_BASE_URL ?? "https://kumamoto-bus.tajumaru.workers.dev";
const BATCH_SIZE = 300; // /api/rt の ?trips= は1回300件まで（Worker 側の上限）
const CONCURRENCY = 3;
const TOP_N = 30; // ランキングに載せる件数

const AGENCY_NAMES = {
  dentetsu: "熊本電鉄バス",
  kumabus: "熊本バス",
  sankobus: "産交バス",
  toshibus: "熊本都市バス",
};
// 先行調査（2026-12-04）の並びに合わせ、事業者は slug の辞書順で出す。
const AGENCY_ORDER = ["dentetsu", "kumabus", "sankobus", "toshibus"];

const publicDir = new URL("../public/", import.meta.url);
const outPath = process.argv[2] ?? new URL("../analysis/delay-ranking.md", import.meta.url);

function jstToday() {
  const jst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  return { y: jst.getUTCFullYear(), m: jst.getUTCMonth() + 1, d: jst.getUTCDate() };
}

function formatMinutes(min) {
  const hh = Math.floor(min / 60);
  const mm = String(min % 60).padStart(2, "0");
  if (hh >= 24) return `翌日 ${String(hh - 24).padStart(2, "0")}:${mm}`;
  return `${String(hh).padStart(2, "0")}:${mm}`;
}

async function fetchBatch(ids) {
  const url = `${BASE_URL}/api/rt?trips=${ids.map(encodeURIComponent).join(",")}`;
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`/api/rt の照会に失敗しました: ${lastError?.message ?? lastError}`);
}

async function main() {
  const data = JSON.parse(await readFile(new URL("data.json", publicDir), "utf8"));
  const tripMap = JSON.parse(await readFile(new URL("trip-map.json", publicDir), "utf8"));

  // 便 index → 路線・行き先（times の [発車分, routeIdx, headIdx, tripIdx] から1回走査）
  const tripRouteHead = new Map();
  for (const byGroup of Object.values(data.times)) {
    for (const entries of Object.values(byGroup)) {
      for (const [, routeIdx, headIdx, tripIdx] of entries) {
        if (!tripRouteHead.has(tripIdx)) tripRouteHead.set(tripIdx, { routeIdx, headIdx });
      }
    }
  }

  // 便のラベル。材料が欠ける場合は分かる範囲だけを出す（壊れた文字列は出さない）。
  function label(tripIdx) {
    const calls = data.trips[tripIdx];
    if (!calls?.length) return null;
    const [depStopIdx, depMin] = calls[0];
    const depStop = data.stops[depStopIdx];
    if (!depStop) return null;
    const rh = tripRouteHead.get(tripIdx);
    let route = "―";
    let head = "";
    if (rh) {
      const raw = String(data.routes[rh.routeIdx] ?? "");
      const short = raw.split("：")[0];
      if (short && short.length <= 16) route = short;
      const headName = data.heads[rh.headIdx];
      if (headName) head = `${headName}行き`;
    }
    return {
      agency: depStop.agency ?? "",
      depStopName: depStop.name,
      depMin,
      depTime: formatMinutes(depMin),
      route,
      head,
    };
  }

  // 全便の rtId を集めて ?trips= で照会する
  const rtIds = [];
  const tripIdxByRtId = new Map();
  tripMap.entries.forEach((pairs, tripIdx) => {
    for (const [rtId] of pairs ?? []) {
      if (!tripIdxByRtId.has(rtId)) {
        tripIdxByRtId.set(rtId, tripIdx);
        rtIds.push(rtId);
      }
    }
  });

  const trends = {}; // rtId -> {days, avg}
  const progress = {}; // rtId -> {days}
  const batches = [];
  for (let i = 0; i < rtIds.length; i += BATCH_SIZE) batches.push(rtIds.slice(i, i + BATCH_SIZE));
  let cursor = 0;
  async function worker() {
    while (cursor < batches.length) {
      const batch = batches[cursor++];
      const body = await fetchBatch(batch);
      Object.assign(trends, body.trends ?? {});
      Object.assign(progress, body.trendProgress ?? {});
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  const toRow = ([rtId, value]) => {
    const tripIdx = tripIdxByRtId.get(rtId);
    const lab = tripIdx != null ? label(tripIdx) : null;
    return { rtId, ...value, lab };
  };
  const ranked = Object.entries(trends).map(toRow)
    .sort((a, b) => b.avg - a.avg || b.days - a.days || (a.lab?.depMin ?? 0) - (b.lab?.depMin ?? 0));
  const accumulating = Object.entries(progress).map(toRow)
    .sort((a, b) => b.days - a.days || (a.lab?.depMin ?? 0) - (b.lab?.depMin ?? 0));

  const { y, m, d } = jstToday();
  const lines = [];
  lines.push("# 遅れがちな便ランキング");
  lines.push("");
  lines.push(`生成日: ${y}年${m}月${d}日（bus-delay-ranking ワークフローの自動集計）`);
  lines.push("");
  lines.push("## ランキング（観測5日以上・平均遅れ3分以上の便、平均遅れの大きい順）");
  lines.push("");
  if (ranked.length === 0) {
    lines.push("表示条件（観測5日以上・平均遅れ3分以上）を満たした便は、まだ **0件** です。");
    lines.push("遅れの記録は 2026年12月3日に始まったばかりで、条件の「観測5日」にはまだ届きません。");
  } else {
    lines.push(`対象は ${ranked.length} 件です。`);
    lines.push("");
    lines.push("| 順位 | 平均遅れ | 路線 | 発車 | 発車バス停 | 行き先 | 事業者 | 観測日数 |");
    lines.push("|---:|---:|---|---|---|---|---|---:|");
    ranked.slice(0, TOP_N).forEach((row, i) => {
      const avgMin = (row.avg / 60).toFixed(1);
      lines.push(`| ${i + 1} | ${avgMin}分 | ${row.lab?.route ?? "―"} | ${row.lab?.depTime ?? "―"} | ${row.lab?.depStopName ?? "（不明）"} | ${row.lab?.head ?? "―"} | ${AGENCY_NAMES[row.lab?.agency] ?? row.lab?.agency ?? "―"} | ${row.days}日 |`);
    });
    if (ranked.length > TOP_N) lines.push("", `（上位${TOP_N}件のみ掲載。全${ranked.length}件が対象）`);
  }
  lines.push("");
  lines.push("## 蓄積中の便（観測日数の多い順）");
  lines.push("");
  if (accumulating.length === 0) {
    lines.push("蓄積中の便はありません。");
  } else {
    lines.push(`全 ${accumulating.length} 便が記録を蓄積中です。観測5日に届いた便から、平均遅れ3分以上のものがランキングに移ります。`);
    for (const slug of AGENCY_ORDER) {
      const rows = accumulating.filter(row => row.lab?.agency === slug);
      if (!rows.length) continue;
      lines.push("");
      lines.push(`### ${AGENCY_NAMES[slug]}`);
      lines.push("");
      lines.push("| 発車 | 発車バス停 | 行き先 | 路線 | 観測日数 |");
      lines.push("|---|---|---|---|---:|");
      for (const row of rows) {
        lines.push(`| ${row.lab?.depTime ?? "―"} | ${row.lab?.depStopName ?? "（不明）"} | ${row.lab?.head ?? "―"} | ${row.lab?.route ?? "―"} | ${row.days}日 |`);
      }
    }
    const unknown = accumulating.filter(row => !AGENCY_ORDER.includes(row.lab?.agency ?? ""));
    if (unknown.length) {
      lines.push("");
      lines.push(`（事業者を特定できなかった便: ${unknown.length}件）`);
    }
  }
  lines.push("");
  lines.push("## 集計方法");
  lines.push("");
  lines.push(`- 本番 /api/rt に時刻表の全${rtIds.length.toLocaleString("ja-JP")}便を ?trips= で照会し、trends（表示条件を満たした便）と trendProgress（蓄積中の便）を集計した。`);
  lines.push("- 平均遅れは trends の avg（秒）を分に換算したもの。蓄積中の便は平均遅れが返らないため、日数だけで並べている。");
  lines.push("- 便のラベル（路線・行き先・発車時刻）は時刻表データ（data.json / trip-map.json）から付けた。");
  lines.push("");

  await mkdir(new URL(".", outPath), { recursive: true });
  await writeFile(outPath, lines.join("\n"), "utf8");
  console.log(`対象 ${ranked.length} 件 / 蓄積中 ${accumulating.length} 件を ${outPath.pathname ?? outPath} に書きました`);
}

await main();
