import { lookup } from "./bus-lookup.mjs";

const text = description => ({ type: "string", minLength: 1, maxLength: 100, description });
const stop = text("乗車地（同名の各のりばを含む）");
const destination = text("降車地");
const days = ["平日", "土曜", "日祝"];
function tool(name, title, description, properties, required, constraints = {}) {
  return {
    name, title, description,
    inputSchema: { type: "object", properties, required, ...constraints, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: { securitySchemes: [{ type: "noauth" }] },
  };
}

const tools = [
  tool("search_stops", "バス停を探す", "バス停名・読みの部分一致候補、施設の最寄りバス停を検索。正式名なら他ツールを直接利用。同名施設よりバス停優先。複数候補は利用者に確認。続きは同じqueryと前回のoffset。",
    { query: text("バス停名の一部・読み・ID、施設の正式名・施設ID（poi:〜）"),
      offset: { type: "integer", minimum: 0, maximum: 100000, description: "続きの開始位置" } }, ["query"]),
  tool("next_buses", "次のバスを調べる", "今からの発車見込みと遅れ。バス停の名前だけで行き先の指定は不要。「○○から次のバスはいつ？」には行き先を聞き返さず呼び出して。destination指定時は直通のみ。行き方・系統はdirect_routes。遅れ不明は定刻と断定しない。",
    { stop, destination }, ["stop"]),
  tool("timetable", "時刻表を見る", "曜日別時刻表。date優先で当該営業日のみ。dayのみなら日本時間の今日から21日後まで両端含む指定区分を統合。時間帯はhour（既定は現在の時台）±1時間。時刻指定にはhour必須。続きは同条件で前回の応答に書かれた hour と offset をそのまま使用。offset を飛ばさない。",
    { stop, date: { type: "string", pattern: "^[0-9]{8}$", maxLength: 8,
        description: "営業日YYYYMMDD（今日・明日は日本時間で変換）" },
      day: { type: "string", enum: days, description: "日祝は日曜・祝日。祝日優先" }, hour: { type: "integer", minimum: 0, maximum: 29, description: "発車時台（24〜29は翌日0〜5時台）" },
      offset: { type: "integer", minimum: 0, maximum: 100000, description: "続きの開始位置" } }, ["stop"],
    { anyOf: [{ required: ["day"] }, { required: ["date"] }] }),
  tool("direct_routes", "行き方を調べる", "バス停からバス停・施設への直通便の時刻・系統。運行情報があれば発車見込み・遅れ、運賃は確定時のみ。行き先なしはnext_buses。乗り換えは扱いません。",
    { stop, destination }, ["stop", "destination"]),
];

function valid({ properties, required, anyOf }, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return false;
  if (anyOf && !anyOf.some(option => option.required.every(key => Object.hasOwn(args, key)))) return false;
  return required.every(key => Object.hasOwn(args, key)) && Object.entries(args).every(([key, value]) => {
    if (!Object.hasOwn(properties, key)) return false;
    const rule = properties[key];
    if (rule.enum) return rule.enum.includes(value);
    if (rule.type === "integer") return Number.isInteger(value) && value >= rule.minimum && value <= rule.maximum;
    return typeof value === "string" && value.trim().length > 0 && value.length <= rule.maxLength &&
      (!rule.pattern || new RegExp(rule.pattern).test(value));
  });
}

const maxBodyBytes = 64 * 1024;
const maxIdLength = 256;
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const hasText = value => typeof value === "string" && value.trim().length > 0;

// 長さの申告がない場合や実際より小さい場合も、上限を超えた時点で止める。
async function readBody(request) {
  if (Number(request.headers.get("Content-Length")) > maxBodyBytes) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return body + decoder.decode();
      bytes += value.byteLength;
      if (bytes > maxBodyBytes) {
        reader.cancel().catch(() => {});
        return null;
      }
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

const versions = ["2025-11-25", "2025-06-18", "2025-03-26"];
export async function handleMcp(request, env) {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin && origin !== "https://chatgpt.com") {
    return new Response(null, { status: 403 });
  }
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const version = request.headers.get("MCP-Protocol-Version");
  if (version && !versions.includes(version)) return new Response(null, { status: 400 });
  const headers = { "Cache-Control": "no-store" };
  let id = null;
  const reply = fields => Response.json({ jsonrpc: "2.0", id, ...fields }, { headers });
  const error = (code, message) => reply({ error: { code, message } });
  let body;
  try {
    body = await readBody(request);
  } catch {
    return error(-32603, "Internal error");
  }
  if (body === null) return new Response(null, { status: 413, headers });
  let rpc;
  try {
    rpc = JSON.parse(body);
  } catch {
    return error(-32700, "Parse error");
  }
  if (rpc?.jsonrpc !== "2.0" || typeof rpc.method !== "string") return error(-32600, "Invalid request");
  if (rpc.id === undefined) return new Response(null, { status: 202 });
  if (typeof rpc.id === "string" ? rpc.id.length > maxIdLength : !Number.isInteger(rpc.id)) return error(-32600, "Invalid id");
  id = rpc.id;
  const params = rpc.params;
  if (params !== undefined && !isObject(params)) return error(-32602, "Invalid params");
  switch (rpc.method) {
    case "initialize":
      if (!hasText(params?.protocolVersion) || !isObject(params.capabilities) ||
          !isObject(params.clientInfo) || !hasText(params.clientInfo.name) || !hasText(params.clientInfo.version)) {
        return error(-32602, "Invalid initialize params");
      }
      return reply({ result: {
        protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
        capabilities: { tools: {} },
        serverInfo: { name: "kumamoto-busdoko", title: "くまもとバスどこ？", version: "1.0.0" },
        instructions: "熊本市とその周辺のバス専用。市電はツールを使わずバスのみ対象と伝え、同名バス停で代用しない。熊本以外のバス・停留所はツールで探したりウェブの情報で回答したりせず「対象は熊本のバスだけです」と回答。熊本のバスはウェブ検索より先にこのサーバーのツールで調べ、回答に情報の時点（日本時間）を添える。stop・destinationはバス停の正式名・ID、施設名・施設ID（poi:〜）。候補・解決済みIDはstructuredContentのstops・placesに表示順。選択時は名前に代えIDを使い、内部IDは表示しない。結果に運賃が含まれる場合は、金額も回答に含める。",
      } });
    case "ping": return reply({ result: {} });
    case "tools/list": return reply({ result: { tools } });
    case "tools/call": {
      const selected = tools.find(item => item.name === params?.name);
      if (!selected) return error(-32602, "ツール名を tools/list で確認してください。");
      if (!valid(selected.inputSchema, params.arguments)) {
        return error(-32602, "入力内容を確認してください。必須項目は " + selected.inputSchema.required.join("、") +
          " です。" + (selected.name === "timetable" ? "day（平日・土曜・日祝）または date（YYYYMMDD）を指定してください。hour は0〜29の整数です。" : "") +
          "指定できる項目と形式は tools/list で確認できます。");
      }
      const now = Math.floor(Date.now() / 1000);
      const stamp = new Date((now + 32400) * 1000).toISOString().slice(0, 19).replace("T", " ");
      const answer = (outcome, isError = false) => reply({ result: {
        content: [{ type: "text", text: stamp + "（日本時間）時点\n" + outcome.text }],
        ...(outcome.structured ? { structuredContent: outcome.structured } : {}),
        isError,
      } });
      try {
        return answer(await lookup(env, request.url, selected.name, params.arguments, now));
      } catch {
        return answer({ text: "時刻表データを取得できません。時間をおいて再度お試しください。" }, true);
      }
    }
    default: return error(-32601, "Method not found");
  }
}
