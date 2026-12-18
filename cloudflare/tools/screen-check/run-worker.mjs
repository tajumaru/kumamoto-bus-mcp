// ローカル Worker の起動役（Node 直実行版）。
// もとは ~/workspace/tools/app-capture/harness/run-worker.mjs として作られた
// ものを、画面テスト一式と一緒にこのリポジトリへ移したもの。相対パスは
// このファイルの置き場所（cloudflare/tools/screen-check/）基準で、
// アプリ本体は同じリポジトリの cloudflare/src と cloudflare/public を使う。
//
// なぜ wrangler dev / workerd でないか（2026-12-17 に切り分けた結果）:
//   1. アプリ本体 worker.js はテスト用に多数の名前付き export を持っていて、
//      今の workerd は起動時に "Incorrect type for map entry" で弾く。
//      （export を絞った包み紙エントリで回避はできたが、次の問題が残った）
//   2. このマシンは外向き通信がプロキシ必須で、workerd の fetch はプロキシを
//      使えない。GTFS-RT フィード（km.bus-vision.jp）への接続が TLS
//      ハンドシェイクで失敗する（/api/diag の lastError で確認）。
//      wrangler の「We'll use your proxy」警告は wrangler 自身の通信専用で、
//      workerd の subrequest には効かない。Miniflare の outboundService で
//      Node の fetch に差し替える手も、入っている Miniflare 5 では API が
//      変わっていて使えなかった。
// そこで、Worker のコードを Node でそのまま動かす。fetch は Node の
// プロキシ経由になるので、/api/rt のオンデマンド取り込みが実フィードで
// 動く。Durable Objects は、アプリが使う範囲の storage API
// （get/put/delete/list/alarm と sql）を小さな受け皿で再現する。
// アプリ本体のファイルは一切変えない。
//
// 使い方: node run-worker.mjs   （http://127.0.0.1:8787 で待ち受け、Ctrl+C で終了）
// ポートは CAPTURE_WORKER_PORT で変えられます。

import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { join, extname, normalize } from "node:path";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { setGlobalDispatcher, EnvHttpProxyAgent } from "undici";
import handler, {
  RtStore,
  PushStore,
  HandoffStore,
  PredcheckStore,
  DelayRecordStore,
} from "../../src/worker.js";

// Node の fetch を環境のプロキシ経由にする（GTFS-RT・当番医などの取得用）
setGlobalDispatcher(new EnvHttpProxyAgent());

const PORT = Number(process.env.CAPTURE_WORKER_PORT ?? 8787);
const PUBLIC_DIR = new URL("../../public", import.meta.url).pathname;

// ---------- Durable Objects の storage 受け皿 ----------
class StorageShim {
  constructor() {
    this.map = new Map();
    this.alarm = null;
    this.db = new DatabaseSync(":memory:");
  }
  get sql() {
    const db = this.db;
    return {
      // DO の sql.exec(sql, ...params) はカーソルを返す。SELECT は行の
      // 配列として反復でき、toArray() でも取れる形に寄せる。
      exec(sql, ...params) {
        const stmt = db.prepare(sql);
        const isSelect = /^\s*(select|with)/i.test(sql);
        const rows = isSelect ? stmt.all(...params) : (stmt.run(...params), []);
        return Object.assign(rows, { toArray: () => rows });
      },
    };
  }
  async get(key) {
    if (Array.isArray(key)) {
      const out = new Map();
      for (const k of key) if (this.map.has(k)) out.set(k, structuredClone(this.map.get(k)));
      return out;
    }
    return this.map.has(key) ? structuredClone(this.map.get(key)) : undefined;
  }
  async put(key, value) {
    if (key !== null && typeof key === "object") {
      for (const [k, v] of Object.entries(key)) this.map.set(k, structuredClone(v));
      return;
    }
    this.map.set(key, structuredClone(value));
  }
  async delete(key) {
    if (Array.isArray(key)) {
      let n = 0;
      for (const k of key) if (this.map.delete(k)) n++;
      return n;
    }
    return this.map.delete(key);
  }
  async list(options = {}) {
    const { prefix = "", start, end, limit, reverse } = options;
    let keys = [...this.map.keys()].filter((k) => k.startsWith(prefix)).sort();
    if (start !== undefined) keys = keys.filter((k) => k >= start);
    if (end !== undefined) keys = keys.filter((k) => k < end);
    if (reverse) keys.reverse();
    if (limit !== undefined) keys = keys.slice(0, limit);
    return new Map(keys.map((k) => [k, structuredClone(this.map.get(k))]));
  }
  async getAlarm() { return this.alarm; }
  async setAlarm(time) { this.alarm = time instanceof Date ? time.getTime() : time; }
  async deleteAlarm() { this.alarm = null; }
}

function makeState() {
  return { storage: new StorageShim(), id: { toString: () => "local" } };
}

function makeNamespace(createInstance) {
  const instances = new Map();
  return {
    idFromName: (name) => String(name),
    get(id) {
      const key = String(id);
      if (!instances.has(key)) instances.set(key, createInstance());
      const instance = instances.get(key);
      return { fetch: (request) => instance.fetch(request) };
    },
  };
}

// ---------- 静的ファイル（ASSETS バインディングの受け皿） ----------
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".png": "image/png",
  ".webp": "image/webp", ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json", ".txt": "text/plain; charset=utf-8",
  ".ico": "image/x-icon",
};
async function assetsFetch(request) {
  const url = new URL(request.url);
  let file = normalize(join(PUBLIC_DIR, decodeURIComponent(url.pathname)));
  if (!file.startsWith(PUBLIC_DIR)) return new Response("forbidden", { status: 403 });
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  if (!existsSync(file)) return new Response("not found", { status: 404 });
  const stream = Readable.toWeb(createReadStream(file));
  return new Response(stream, {
    headers: {
      "Content-Type": MIME[extname(file)] ?? "application/octet-stream",
      "Cache-Control": "no-store",
    },
  });
}

// ---------- env（バインディング） ----------
const env = {
  ASSETS: { fetch: assetsFetch },
  OPENAI_APPS_CHALLENGE: "placeholder-openai-apps-challenge",
};
env.RT_STORE = makeNamespace(() => new RtStore(makeState(), env));
env.PUSH_STORE = makeNamespace(() => new PushStore(makeState(), env));
env.HANDOFF_STORE = makeNamespace(() => new HandoffStore(makeState(), env));
env.PREDCHECK_STORE = makeNamespace(() => new PredcheckStore(makeState(), env));
env.DELAY_RECORD_STORE = makeNamespace(() => new DelayRecordStore(makeState(), env));

// ---------- HTTP サーバ ----------
const server = createServer(async (req, res) => {
  try {
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const request = new Request(`http://127.0.0.1:${PORT}${req.url}`, {
      method: req.method,
      headers: req.headers,
      body: hasBody ? Readable.toWeb(req) : undefined,
      duplex: hasBody ? "half" : undefined,
    });
    const response = await handler.fetch(request, env);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) Readable.fromWeb(response.body).pipe(res);
    else res.end();
  } catch (error) {
    console.error(error);
    if (!res.headersSent) res.writeHead(500);
    res.end("local worker error");
  }
});
server.listen(PORT, "127.0.0.1", () => {
  console.log(`worker ready: http://127.0.0.1:${PORT}/`);
});
