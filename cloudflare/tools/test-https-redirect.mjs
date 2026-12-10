import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../src/worker.js";

const config = await readFile(new URL("../wrangler.toml", import.meta.url), "utf8");
assert.match(config, /^\[assets\][^[]*^run_worker_first = true$/m,
  "静的ファイルのリクエストも Worker で判定する");

const assets = {
  fetch(request) {
    return new Response(request.url);
  },
};
const env = { ASSETS: assets };

for (const path of ["/", "/sw.js?rev=281", "/api/weather?place=%E7%86%8A%E6%9C%AC&x=1&x=2"]) {
  const res = await worker.fetch(new Request(`http://norukuma.com${path}`), env);
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("Location"), `https://norukuma.com${path}`);
}

for (const url of [
  "https://norukuma.com/sw.js?rev=281",
  "http://kumamoto-bus.tajumaru.workers.dev/sw.js?rev=281",
]) {
  const res = await worker.fetch(new Request(url), env);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), url);
}

const api = await worker.fetch(new Request("https://norukuma.com/api/push/key"), env);
assert.equal(api.status, 200);
assert.deepEqual(await api.json(), { enabled: false, publicKey: null });

console.log("test-https-redirect OK");
