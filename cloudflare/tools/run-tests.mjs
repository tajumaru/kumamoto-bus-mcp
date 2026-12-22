import { spawn } from "node:child_process";
import { once } from "node:events";

const files = process.argv.slice(2);
if (!files.length) throw new Error("テストファイルを指定してください");

const queue = files.values();
const failures = [];

async function worker() {
  for (const file of queue) {
    const child = spawn(process.execPath, [file], { stdio: ["ignore", "pipe", "pipe"] });
    let tail = "";
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8").on("data", chunk => {
        tail = (tail + chunk).slice(-8192);
      });
    }
    try {
      const [code, signal] = await once(child, "close");
      if (code === 0) {
        console.log(`PASS ${file}`);
        continue;
      }
      failures.push(`FAIL ${file} (${signal ?? "exit " + code})\n${tail}`);
    } catch (error) {
      failures.push(`FAIL ${file}\n${error.message}\n${tail}`);
    }
  }
}

await Promise.all(Array.from({ length: 4 }, worker));
for (const failure of failures) console.error(failure);
console.log(`${files.length} 本中 ${failures.length} 本失敗`);
if (failures.length) process.exitCode = 1;
