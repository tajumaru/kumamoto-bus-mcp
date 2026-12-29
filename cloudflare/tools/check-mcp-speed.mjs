// ChatGPTプラグイン「くまもとバスどこ？」の道具4つの応答時間を、
// 本番（https://norukuma.com/mcp）に対して定期的に測る点検。
//
// プラグインは「さっと答えが返る」ことが前提で、遅くなった時に
// 誰も気づけない状態が一番危ない。2026-12-29 の実測では、ふだんは
// 全道具1秒前後（時刻表・バス停探し約0.2秒、次のバス0.4〜1.0秒、
// 行き方0.3〜1.1秒）で、初回の跳ね（最大3.8秒）は PR #888 で
// 解消した。この点検は、その状態が保たれているかを GitHub 側だけで
// 6時間ごとに見張る（bus-mcp-speed-watch ワークフロー）。
//
// 測り方：
//   1. 開始後に60秒あけてから最初の1巡を測る（初回相当）。
//      静かな時間帯（JST 4:41 の回など）では本当の初回に近くなる。
//   2. 続けて2巡測る（通常時）。
//   道具ごとに3つの実測が集まる。
// 知らせる線引き（緩め）：
//   1つの道具で「3秒以上」が3回中2回以上あった時だけ「遅い」と
//   判定し、Issue 本文を書き出す。1回だけの跳ねや、通信の揺れでは
//   騒がない。タイムアウト（20秒）も「3秒以上」として数える。
// 正常時は無言（bus-cancellation-watch と同じ流儀）。
//
// 使い方：
//   node tools/check-mcp-speed.mjs
// 環境変数：
//   GITHUB_OUTPUT      … slow=true/false を追記する（Actions 用）
//   MCP_SPEED_BODY     … 遅い時に Issue 本文を書き出す先
//                          （既定 mcp-speed-body.md）
//   MCP_URL            … 測定先（既定 https://norukuma.com/mcp）
//   MCP_SPEED_GAP_MS   … 最初の1巡の前にあける間隔（既定 60000）
//   MCP_SPEED_SLOW_MS  … 「遅い」とみなす1回の時間（既定 3000）
import { writeFileSync, appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const MCP_URL = process.env.MCP_URL ?? "https://norukuma.com/mcp";
const GAP_MS = Number(process.env.MCP_SPEED_GAP_MS ?? 60000);
const SLOW_MS = Number(process.env.MCP_SPEED_SLOW_MS ?? 3000);
const TIMEOUT_MS = 20000;
const ROUNDS = 3; // 1巡目＝初回相当、2・3巡目＝通常時

// 本番の代表的な問い合わせ（measure-mcp-size.mjs と同じ顔ぶれ）。
// 時刻表は日付の指定が必須なので、今日（JST）の日付を入れる。
const todayJst = () => {
  const d = new Date(Date.now() + 9 * 3600000);
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}`;
};
const TOOLS = [
  { name: "search_stops", label: "バス停を探す", args: { query: "桜町" } },
  { name: "next_buses", label: "次のバス", args: { stop: "通町筋" } },
  { name: "timetable", label: "時刻表", args: { stop: "熊本駅前", date: todayJst() } },
  { name: "direct_routes", label: "行き方", args: { stop: "通町筋", destination: "桜町バスターミナル" } },
];

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// 最小の MCP（JSON-RPC）クライアント。セッションIDが返れば引き継ぐ。
function createClient() {
  let sessionId = null;
  let nextId = 1;
  async function post(body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const started = performance.now();
    try {
      const response = await fetch(MCP_URL, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "User-Agent": "BusDoko/1.0 (+https://norukuma.com)",
          ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
        },
        body: JSON.stringify(body),
      });
      const ms = performance.now() - started;
      sessionId = response.headers.get("mcp-session-id") ?? sessionId;
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      // 素の JSON と SSE（data: 行）の両方を受け付ける。
      const dataLine = text.split("\n").find(line => line.startsWith("data:"));
      const json = JSON.parse(dataLine ? dataLine.slice(5) : text);
      return { json, ms };
    } catch (error) {
      const ms = performance.now() - started;
      if (error.name === "AbortError") return { timeout: true, ms };
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    async initialize() {
      const { json } = await post({
        jsonrpc: "2.0", id: nextId++,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "mcp-speed-watch", version: "1" },
        },
      });
      if (json.error) throw new Error(`initialize: ${json.error.message ?? "エラー"}`);
      await post({ jsonrpc: "2.0", method: "notifications/initialized" }).catch(() => {});
    },
    // 1回の道具呼び出しにかかったミリ秒を返す。タイムアウトは TIMEOUT_MS。
    // 応答がエラーの場合は例外（速さではなく正しさの問題なので切り分ける）。
    async callTool(name, args) {
      const { json, ms, timeout } = await post({
        jsonrpc: "2.0", id: nextId++,
        method: "tools/call",
        params: { name, arguments: args },
      });
      if (timeout) return TIMEOUT_MS;
      if (json.error) throw new Error(`${name}: ${json.error.message ?? "エラー"}`);
      if (json.result?.isError) {
        throw new Error(`${name}: ${json.result.content?.[0]?.text ?? "道具がエラーを返しました"}`);
      }
      return ms;
    },
  };
}

// 道具ごとの実測（ミリ秒の配列）から「遅い」道具を判定する。
// 線引き：SLOW_MS 以上が ROUNDS 回中2回以上。
export function judgeSlow(samplesByTool, slowMs = SLOW_MS) {
  const slow = [];
  for (const [name, samples] of Object.entries(samplesByTool)) {
    const slowCount = samples.filter(ms => ms >= slowMs).length;
    if (slowCount >= 2) slow.push({ name, samples, slowCount });
  }
  return slow;
}

function nowJst() {
  const d = new Date(Date.now() + 9 * 3600000);
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ` +
    `${p(d.getUTCHours())}:${p(d.getUTCMinutes())} JST`;
}

const fmt = ms => `${(ms / 1000).toFixed(2)}秒`;

async function main() {
  if (GAP_MS > 0) {
    console.log(`初回相当を測るため ${Math.round(GAP_MS / 1000)} 秒あけます。`);
    await sleep(GAP_MS);
  }
  const client = createClient();
  await client.initialize();

  const samplesByTool = Object.fromEntries(TOOLS.map(tool => [tool.name, []]));
  for (let round = 0; round < ROUNDS; round++) {
    for (const tool of TOOLS) {
      const ms = await client.callTool(tool.name, tool.args);
      samplesByTool[tool.name].push(ms);
      console.log(`${tool.label}（${tool.name}）${round === 0 ? "・初回相当" : ""}: ${fmt(ms)}`);
    }
  }

  const slow = judgeSlow(samplesByTool);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `slow=${slow.length > 0}\n`);
  }

  if (slow.length > 0) {
    const labelOf = name => TOOLS.find(tool => tool.name === name)?.label ?? name;
    const lines = [
      "## プラグインの応答が続けて遅くなっています",
      "",
      `点検時刻: ${nowJst()}`,
      "",
      `道具ごとに${ROUNDS}回測り、${fmt(SLOW_MS)}以上が2回以上あった道具がありました。`,
      "ふだんは全道具1秒前後（2026-12-29 実測）が目安です。1回だけの跳ねでは知らせない線引きにしています。",
      "",
      "| 道具 | 実測（1巡目＝初回相当） |",
      "| --- | --- |",
    ];
    for (const tool of TOOLS) {
      lines.push(`| ${labelOf(tool.name)}（${tool.name}） | ${samplesByTool[tool.name].map(fmt).join(" / ")} |`);
    }
    lines.push(
      "",
      "考えられる当たり所：運行情報の取り込み待ちの再発（PR #888 で解消した分）、",
      "Cloudflare 側の負荷、データ量の増加。まず本番でもう一度手で測って確かめてください。",
    );
    writeFileSync(process.env.MCP_SPEED_BODY ?? "mcp-speed-body.md", lines.join("\n") + "\n");
    console.log(`遅い道具を ${slow.length} 件検知しました。Issue 本文を書き出しました。`);
  } else {
    console.log("全道具、線引きの範囲内でした（知らせは出しません）。");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
