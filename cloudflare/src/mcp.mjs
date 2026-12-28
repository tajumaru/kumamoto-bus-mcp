import { lookup } from "./bus-lookup.mjs";

const text = description => ({ type: "string", minLength: 1, maxLength: 100, description });
const stop = text("乗車地（同名の各のりばを含む）");
const destination = text("降車地");
const days = ["平日", "土曜", "日祝"];
const hideIds = "回答では内部IDを利用者に表示しないでください。";
function tool(name, title, description, properties, required, constraints = {}) {
  return {
    name, title, description: description + hideIds,
    inputSchema: { type: "object", properties, required, ...constraints, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: { securitySchemes: [{ type: "noauth" }] },
  };
}

const tools = [
  tool("search_stops", "バス停を探す", "バス停名や読みの一部からバス停の候補を探す時、施設の最寄りのバス停を調べる時に使います。正式名が分かればnext_buses・timetable・direct_routesを直接使えます。続きは同じqueryと前回示されたoffsetで検索してください。同名のバス停と施設があればバス停を優先し、候補が複数あれば利用者に確認して、選んだIDを名前の代わりに指定してください。候補のIDは応答のstructuredContent（stops・places）に表示順で含まれます。",
    { query: text("バス停名の一部・読み・ID、施設の正式名・施設ID（poi:〜）"),
      offset: { type: "integer", minimum: 0, maximum: 100000, description: "同じ検索の続きの開始位置" } }, ["query"]),
  tool("next_buses", "次のバスを調べる", "熊本で今から乗れるバスの発車見込みと遅れを調べる時に使います。バス停の名前だけで利用でき、行き先の指定は不要です。「○○から次のバスはいつ？」と聞かれたら、行き先を聞き返さずにこのツールを呼び出してください。行き先があればdestinationに降車地を指定し、直通便のみを調べます。行き方や系統の質問にはdirect_routesを使います。遅れ不明の場合は定刻と断定しないでください。",
    { stop, destination }, ["stop"]),
  tool("timetable", "時刻表を見る", "熊本のバス停の曜日別時刻表や指定時間帯の便を見る時に使います。day または date を指定してください。date があれば day より優先してその営業日だけを返します。date を省略すると日本時間の今日から21日後まで（両端を含む）の指定区分の便をまとめます。hour の指定時はその前後1時間、省略時は今の時間帯の前後1時間だけを返します。特定の時刻を挙げられたら hour を指定してください。「続き」と言われたら、検索条件を変えずに前回の応答に書かれた hour と offset をそのまま使い、自分で offset を飛ばさないでください。",
    { stop, date: { type: "string", pattern: "^[0-9]{8}$", maxLength: 8,
        description: "営業日（YYYYMMDD）。今日・明日は日本時間のYYYYMMDDに変換してから指定してください。" },
      day: { type: "string", enum: days, description: "平日・土曜・日祝（日曜と祝日）のいずれか。祝日は曜日より優先" }, hour: { type: "integer", minimum: 0, maximum: 29, description: "発車時台（営業日基準の0〜29。24〜29は翌日0〜5時台）" },
      offset: { type: "integer", minimum: 0, maximum: 100000, description: "続きの開始位置" } }, ["stop"],
    { anyOf: [{ required: ["day"] }, { required: ["date"] }] }),
  tool("direct_routes", "行き方を調べる", "バス停からバス停・施設までの行き方を聞かれたら、直通便の時刻と系統を案内します。運行情報があれば発車見込みと遅れも返します。金額が確定できる区間では運賃も表示します。行き先が未指定ならnext_busesを使います。乗り換えは扱いません。",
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
        instructions: "熊本市とその周辺のバス専用です。市電の質問にはツールを使わず、バスのみが対象と伝えてください（電停と同名のバス停で代用しない）。熊本以外の地域のバス停やバスについて聞かれたら、ツールで探したりウェブの情報で回答したりせず、「対象は熊本のバスだけです」と答えてください。熊本のバスはウェブ検索より先にこのサーバーのツールで調べ、回答に情報の時点（日本時間）を添えてください。stop・destinationにはバス停の正式名・ID、施設名・施設ID（poi:〜）を指定してください。候補や解決したバス停・施設のIDは応答のstructuredContentで返します。同名の候補から選ぶ時はstructuredContentのIDを使ってください。" + hideIds,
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
