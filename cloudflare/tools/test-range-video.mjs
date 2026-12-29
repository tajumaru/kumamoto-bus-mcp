import assert from "node:assert/strict";
import worker from "../src/worker.js";

// 動画の静的配信が Range（途中からの部分取得）に対応することの確認。
// env.ASSETS.fetch は Range を解釈しない前提で、Worker 側の切り出しを見る。
const SIZE = 1000;
const full = new Uint8Array(SIZE);
for (let i = 0; i < SIZE; i++) full[i] = i % 256;

const assets = {
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/demo-review-en.mp4") {
      return new Response(full.slice(), {
        status: 200,
        headers: { "Content-Type": "video/mp4", "Content-Length": String(SIZE) },
      });
    }
    if (url.pathname.endsWith(".mp4")) return new Response(null, { status: 404 });
    return new Response(request.url);
  },
};
const env = { ASSETS: assets };
const get = (headers = {}, method = "GET") =>
  worker.fetch(new Request("https://norukuma.com/demo-review-en.mp4", { method, headers }), env);

// Range なし: 全量 200 + Accept-Ranges
{
  const res = await get();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Accept-Ranges"), "bytes");
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), full);
}

// 範囲指定: 206 で該当部分だけ
{
  const res = await get({ Range: "bytes=100-199" });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("Content-Range"), `bytes 100-199/${SIZE}`);
  assert.equal(res.headers.get("Content-Length"), "100");
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), full.slice(100, 200));
}

// 終端なし: bytes=900- は末尾まで
{
  const res = await get({ Range: "bytes=900-" });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("Content-Range"), `bytes 900-999/${SIZE}`);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), full.slice(900));
}

// 末尾指定: bytes=-100 は最後の100バイト
{
  const res = await get({ Range: "bytes=-100" });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("Content-Range"), `bytes 900-999/${SIZE}`);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), full.slice(900));
}

// 終端がファイルサイズを超えたら末尾に丸める
{
  const res = await get({ Range: "bytes=990-9999" });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("Content-Range"), `bytes 990-999/${SIZE}`);
  assert.equal((await res.arrayBuffer()).byteLength, 10);
}

// 範囲外・逆転は 416
for (const range of ["bytes=1000-", "bytes=200-100", "bytes=-0"]) {
  const res = await get({ Range: range });
  assert.equal(res.status, 416, range);
  assert.equal(res.headers.get("Content-Range"), `bytes */${SIZE}`);
}

// 解釈できない Range は無視して全量 200
{
  const res = await get({ Range: "bytes=0-99,200-299" });
  assert.equal(res.status, 200);
  assert.equal((await res.arrayBuffer()).byteLength, SIZE);
}

// 本番で求められる形: bytes=1000000-1000999 相当（開始・終了とも指定）
{
  const res = await get({ Range: "bytes=500-1499" });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("Content-Range"), `bytes 500-999/${SIZE}`);
  assert.equal((await res.arrayBuffer()).byteLength, 500);
}

// HEAD: 本体なしで長さと Accept-Ranges が返る
{
  const res = await get({}, "HEAD");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Accept-Ranges"), "bytes");
  assert.equal(res.headers.get("Content-Length"), String(SIZE));
  assert.equal((await res.arrayBuffer()).byteLength, 0);
}

// 存在しない動画はアセットの 404 をそのまま返す
{
  const res = await worker.fetch(new Request("https://norukuma.com/missing.mp4"), env);
  assert.equal(res.status, 404);
}

// 動画以外の静的ファイルは従来どおり ASSETS へ素通し（Range は付けない）
{
  const res = await worker.fetch(
    new Request("https://norukuma.com/og.png", { headers: { Range: "bytes=0-99" } }), env);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "https://norukuma.com/og.png");
}

console.log("test-range-video OK");
