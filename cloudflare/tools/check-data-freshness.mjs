// 本番の時刻表データ（stops-lite.json）の鮮度と健全性を点検する。
//
// 2026-12-08 の障害：産交バスの旧フィード由来の本番データで、火・水・
// 木の運行が 613 バス停ぶん抜けていた。週次の再生成（bus-data-refresh）
// は新しいデータを作れていたのに、別のテストが落ちて PR が作られず、
// 本番データが古いまま誰も気づかなかった（本人が実機で発見）。
// リポジトリ側の回帰テスト（test-weekday-service）は「マージされる
// データ」を守るが、「本番に出ているデータ」と「再生成の流れ」自体は
// 誰も見ていなかった。その穴を塞ぐのがこの点検で、bus-data-watch
// ワークフローから毎日実行される。異常があれば Issue が立ち、正常に
// 戻れば自動で閉じる（bus-health と同じ流儀）。
//
// 点検は3層：
//  1. main の時刻表：平日の運行抜けが3回以上連続するバス停が
//     無いか（test-weekday-service と同じ判定）。
//     古いフィードでも、悪い再生成がマージされても、利用者に届く
//     形の異常として検知できる。
//  2. 鮮度：main の data.json が12日以上変わっていない／本番と main
//     のデータ版（version）が食い違う。
//  3. 再生成の流れ：bus-data-refresh の最新ランが失敗している／
//     9日以上ランが無い／再生成 PR が7日以上放置されている。
//
// 使い方：
//   node tools/check-data-freshness.mjs
// 環境変数：
//   GITHUB_OUTPUT  … ok=true/false を追記する（Actions 用）
//   GH_TOKEN       … ある場合だけ第3層（gh コマンド）まで点検する
//   FRESHNESS_BODY … 異常時に Issue 本文を書き出す先（既定 freshness-body.md）
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";

const PROD_URLS = [
  "https://norukuma.com/stops-lite.json",
  "https://kumamoto-bus.tajumaru.workers.dev/stops-lite.json",
];
const STALE_DAYS = 12;       // main の data.json がこの日数変わらなければ異常
const REFRESH_RUN_GAP_DAYS = 9; // 再生成ランがこの日数無ければ異常
const REFRESH_PR_DAYS = 7;   // 再生成 PR がこの日数放置されたら異常
const DAY_MS = 86400000;
const WEEKDAY_JA = ["月", "火", "水", "木", "金", "土", "日"];

// ---- 日付ユーティリティ（test-weekday-service と同じ流儀） ----
function parseKey(key) {
  return Date.UTC(Number(key.slice(0, 4)), Number(key.slice(4, 6)) - 1, Number(key.slice(6, 8)));
}
function keyOf(ms) {
  const d = new Date(ms);
  const p = (n, w) => String(n).padStart(w, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1, 2)}${p(d.getUTCDate(), 2)}`;
}
function weekdayOf(ms) {
  return (new Date(ms).getUTCDay() + 6) % 7;
}
function todayKeyJst() {
  return keyOf(Date.now() + 9 * 3600000);
}

// ---- 第1層：平日の運行抜けの連続（test-weekday-service と同じ判定） ----
// 戻り値：違反の要約 [{stopId, weekday, count}]（バス停×曜日ごと）。
export function analyzeWeekdayGaps(data) {
  const { groups, times } = data;
  const startMs = Math.min(...groups.map(g => parseKey(g.start)));
  const endMs = Math.max(...groups.map(g => parseKey(g.end)));

  const runningDates = groups.map(group => {
    const set = new Set();
    for (let ms = startMs; ms <= endMs; ms += DAY_MS) {
      const key = keyOf(ms);
      if (group.rem.includes(key)) continue;
      if (group.add.includes(key) ||
        (key >= group.start && key <= group.end && group.mask[weekdayOf(ms)] === "1")) {
        set.add(key);
      }
    }
    return set;
  });

  const datesByWeekday = [[], [], [], [], [], [], []];
  for (let ms = startMs; ms <= endMs; ms += DAY_MS) {
    datesByWeekday[weekdayOf(ms)].push(keyOf(ms));
  }

  const violations = [];
  for (const [stopId, byGroup] of Object.entries(times)) {
    const groupIdx = Object.keys(byGroup).map(Number);
    if (groupIdx.length === 0) continue;
    for (let weekday = 0; weekday < 5; weekday++) {
      const targets = datesByWeekday[weekday].filter(key =>
        groupIdx.some(gi => {
          const g = groups[gi];
          return g.mask[weekday] === "1" && key >= g.start && key <= g.end;
        }));
      let gap = 0;
      let worst = 0;
      for (const key of targets) {
        if (groupIdx.some(gi => runningDates[gi].has(key))) gap = 0;
        else worst = Math.max(worst, ++gap);
      }
      if (worst >= 3) violations.push({ stopId, weekday, count: worst });
    }
  }
  return violations;
}

// ---- CLI 本体 ----
async function fetchProdData() {
  let lastError;
  for (const url of PROD_URLS) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { data: await res.json(), url };
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError ?? new Error("本番データを取得できない");
}

function gitDataChangedAt(repoRoot) {
  const out = execFileSync("git",
    ["-C", repoRoot, "log", "-1", "--format=%cI", "--", "cloudflare/public/data.json"],
    { encoding: "utf8" }).trim();
  return out ? new Date(out) : null;
}

function ghJson(args) {
  const out = execFileSync("gh", args, { encoding: "utf8", timeout: 60000 });
  return JSON.parse(out);
}

function checkRefreshPipeline(problems, notes) {
  let runs;
  try {
    runs = ghJson(["run", "list", "--workflow", "bus-data-refresh.yml",
      "--limit", "5", "--json", "conclusion,status,createdAt,event"]);
  } catch {
    try {
      runs = ghJson(["run", "list", "--workflow", "bus-data-refresh.yml",
        "--limit", "5", "--json", "conclusion,status,createdAt,event"]);
    } catch (e) {
      problems.push("bus-data-refresh の実行状態を gh で確認できませんでした（監視の盲点になるため知らせます）。");
      return;
    }
  }
  if (!Array.isArray(runs) || runs.length === 0) {
    problems.push("bus-data-refresh の実行記録が見つかりません。");
    return;
  }
  const latest = runs[0];
  const ageDays = (Date.now() - new Date(latest.createdAt).getTime()) / DAY_MS;
  notes.push(`再生成の最終ラン: ${latest.createdAt}（${latest.status}/${latest.conclusion ?? "-"}）`);
  if (ageDays > REFRESH_RUN_GAP_DAYS) {
    problems.push(`bus-data-refresh が ${Math.floor(ageDays)} 日間実行されていません（週次のはずが止まっている可能性）。`);
  }
  const latestDone = runs.find(r => r.status === "completed");
  if (latestDone && latestDone.conclusion !== "success") {
    problems.push(`bus-data-refresh の最新ランが ${latestDone.conclusion} で終わっています（${latestDone.createdAt}）。新しい時刻表が本番に届いていない可能性があります。`);
  }
  let prs;
  try {
    prs = ghJson(["pr", "list", "--limit", "30", "--json", "number,createdAt,headRefName,title"]);
  } catch {
    return; // PR 一覧が取れないこと自体は異常として扱わない（ラン確認で足りる）
  }
  for (const pr of prs ?? []) {
    if (!String(pr.headRefName).startsWith("data-refresh/")) continue;
    const prAge = (Date.now() - new Date(pr.createdAt).getTime()) / DAY_MS;
    notes.push(`再生成PR #${pr.number}: ${pr.createdAt} 作成`);
    if (prAge > REFRESH_PR_DAYS) {
      problems.push(`時刻表の再生成 PR #${pr.number} が ${Math.floor(prAge)} 日間マージされずに残っています。本番データが古くなります。`);
    }
  }
}

async function main() {
  const problems = [];
  const notes = [];
  const repoRoot = new URL("../../", import.meta.url).pathname;

  // 第1層＋版の照合
  let prod = null;
  try {
    prod = await fetchProdData();
  } catch (e) {
    problems.push(`本番の時刻表データ（stops-lite.json）を取得できませんでした: ${e.message}`);
  }
  if (prod) {
    notes.push(`本番データの取得元: ${prod.url}`);
    notes.push(`本番データ版: ${String(prod.data.version).slice(0, 12)}`);
  }
  try {
    const local = JSON.parse(readFileSync(new URL("../public/data.json", import.meta.url), "utf8"));
    const violations = analyzeWeekdayGaps(local);
    if (violations.length > 0) {
      const stops = new Set(violations.map(v => v.stopId));
      const examples = violations.slice(0, 5)
        .map(v => `${v.stopId}（${WEEKDAY_JA[v.weekday]}曜が${v.count}回連続で無し）`).join("、");
      problems.push(
        `main のデータで、平日の運行が3回以上連続で抜けているバス停が ${stops.size} 件あります（例：${examples}）。` +
        "2026-12-08 の産交バス障害と同じ形です。");
    }
    if (prod) {
      notes.push(`main のデータ版: ${String(local.version).slice(0, 12)}`);
      if (local.version !== prod.data.version) {
        problems.push("本番の時刻表データが main と違う版です（デプロイ未反映か、本番だけ古い／新しい状態）。");
      }
    }
  } catch (error) {
    problems.push(`main の時刻表を検査できませんでした: ${error.message}`);
  }

  // 第2層：鮮度（main の data.json の最終変更）
  try {
    const changedAt = gitDataChangedAt(repoRoot);
    if (changedAt) {
      const ageDays = (Date.now() - changedAt.getTime()) / DAY_MS;
      notes.push(`main の時刻表データの最終変更: ${changedAt.toISOString()}（${ageDays.toFixed(1)} 日前）`);
      if (ageDays >= STALE_DAYS) {
        problems.push(`時刻表データ（main の data.json）が ${Math.floor(ageDays)} 日間更新されていません。週次の再生成が届いていない可能性があります。`);
      }
    }
  } catch {
    notes.push("git 履歴が無いため鮮度チェックは省略しました。");
  }

  // 第3層：再生成の流れ（GH_TOKEN がある時だけ）
  if (process.env.GH_TOKEN) {
    checkRefreshPipeline(problems, notes);
  } else {
    notes.push("GH_TOKEN が無いため再生成の流れの点検は省略しました。");
  }

  const ok = problems.length === 0;
  console.log(ok ? "時刻表データは正常です。" : "異常を検知しました:");
  for (const p of problems) console.log("- " + p);
  for (const n of notes) console.log("  " + n);

  if (!ok) {
    const body = [
      "本番の時刻表データの鮮度チェックで異常を検知しました。",
      "",
      ...problems.map(p => `- ${p}`),
      "",
      "## 点検メモ",
      "",
      ...notes.map(n => `- ${n}`),
      "",
      `点検日時: ${todayKeyJst()}（JST）／ 正常に戻れば、この Issue は自動で閉じます。`,
      "",
      "背景：2026-12-08、産交バスの旧フィード由来のデータで火・水・木の運行が抜けていたのに、再生成の失敗で誰も気づけなかった障害の再発防止です。",
    ].join("\n");
    writeFileSync(process.env.FRESHNESS_BODY ?? "freshness-body.md", body + "\n");
  }
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `ok=${ok}\n`);
  }
  return ok;
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  main().catch(e => {
    // 点検自体の失敗も「異常」として Issue に乗せる（無言で死なない）。
    console.error("点検が失敗しました:", e);
    try {
      writeFileSync(process.env.FRESHNESS_BODY ?? "freshness-body.md",
        `時刻表データの鮮度チェック自体が失敗しました: ${e.message}\n`);
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, "ok=false\n");
    } catch { /* 書き出しも失敗したらワークフローの失敗として残る */ }
  });
}
