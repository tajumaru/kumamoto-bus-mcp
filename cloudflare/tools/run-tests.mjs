import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const batchRunner = fileURLToPath(new URL("./run-test-batch.mjs", import.meta.url));
const files = [];
const jobs = [];
let batch;

// グローバル状態を変更しないテストだけ package.json で明示的にまとめる。
// 追加時は既定で従来どおりファイルごとにプロセスを分ける。
for (const arg of process.argv.slice(2)) {
  if (arg === "--batch" || arg === "--isolated") {
    batch = arg === "--batch" ? [] : undefined;
    continue;
  }
  if (files.includes(arg)) throw new Error(`テストの重複: ${arg}`);
  files.push(arg);
  if (!batch) {
    jobs.push([arg]);
    continue;
  }
  if (batch.length === 8) batch = [];
  if (!batch.length) jobs.push(batch);
  batch.push(arg);
}
if (!files.length) throw new Error("テストファイルを指定してください");

const queue = jobs.values();
const failures = [];

async function worker() {
  for (const group of queue) {
    const shared = group.length > 1;
    const args = shared ? [batchRunner, ...group] : group;
    const stdio = ["ignore", "pipe", "pipe"];
    if (shared) stdio.push("ipc");
    const child = spawn(process.execPath, args, { stdio });
    const results = new Map();
    child.on("message", ({ file, error }) => results.set(file, error));
    let tail = "";
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8").on("data", chunk => {
        tail = (tail + chunk).slice(-8192);
      });
    }
    try {
      const [code, signal] = await once(child, "close");
      if (code !== 0) throw new Error(signal ?? "exit " + code);
      for (const file of group) {
        if (shared && !results.has(file)) failures.push(`FAIL ${file} (結果なし)\n${tail}`);
        else if (results.get(file) !== undefined) failures.push(`FAIL ${file}\n${results.get(file)}`);
        else console.log(`PASS ${file}`);
      }
    } catch (error) {
      for (const file of group) failures.push(`FAIL ${file} (${error.message})\n${tail}`);
    }
  }
}

await Promise.all(Array.from({ length: 4 }, worker));
for (const failure of failures) console.error(failure);
console.log(`${files.length} 本中 ${failures.length} 本失敗`);
if (failures.length) process.exitCode = 1;
