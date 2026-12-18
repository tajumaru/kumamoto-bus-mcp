import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const client = await readFile(new URL("../public/js/realtime.js", import.meta.url), "utf8");
const worker = await readFile(new URL("../src/worker.js", import.meta.url), "utf8");
const size = client.match(/const batchSize = (\d+);/)?.[1];
assert.ok(size, "画面側の分割件数が見つからない");
assert.match(client, /offset \+= batchSize/);
assert.match(client, /keys\.slice\(offset, offset \+ batchSize\)/);
const limits = [...worker.matchAll(/wanted\.split\(","\)\.filter\(Boolean\)\.slice\(0, (\d+)\)/g)];
assert.deepEqual(limits.map(match => match[1]), [size, size], "遅れ傾向と便の取得上限を画面側に合わせる");
console.log("test-rt-limit OK");
