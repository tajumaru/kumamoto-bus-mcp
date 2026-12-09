import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./check-seasonal.mjs", import.meta.url));
const work = await mkdtemp(join(tmpdir(), "busdoko-seasonal-"));
try {
  const input = join(work, "data.json");
  const periods = join(work, "periods.json");
  const slug = "sankobus";
  await writeFile(periods, JSON.stringify({
    references: { [slug]: { 日曜: "20261227" } },
    days: {
      "20261230": { [slug]: { sameAs: "日曜" } },
      "20270101": { [slug]: { differentFrom: "日曜", label: "特別ダイヤ" } },
    },
    closures: [{ slug, routeContains: "城", from: "1230", to: "0102", checkYear: 2026 }],
  }));
  const group = { slug, start: "20261201", end: "20270131", mask: "0000000", add: [], rem: [] };
  const data = {
    routes: ["通常路線", "城めぐり"],
    groups: [
      { ...group, mask: "0000001", add: ["20261230"] },
      { ...group, add: ["20270101"] },
      { ...group, add: ["20261227", "20261229", "20261230", "20270103"], rem: ["20261230"] },
    ],
    times: { S1: { 0: [[480, 0, 0, 0]], 1: [[500, 0, 0, 1]], 2: [[480, 1, 0, 2]] } },
  };
  async function check(expectedStatus, pattern) {
    await writeFile(input, JSON.stringify(data));
    const run = spawnSync(process.execPath, [cli, input, periods], { encoding: "utf8" });
    assert.equal(run.status, expectedStatus, run.stderr || run.stdout);
    assert.match(run.stdout, pattern);
  }
  await check(0, /PASS 20270101 sankobus 期待=特別ダイヤ.*差分=2/);
  data.times.S1[1][0][0] = 480;
  await check(1, /FAIL 20270101 sankobus 期待=特別ダイヤ.*一致=日曜.*差分=0/);
  data.times.S1[1][0][0] = 500;
  data.groups[0].add = [];
  data.groups[1].add.push("20261230");
  await check(1, /FAIL 20261230 sankobus 期待=日曜.*差分=2/);
  data.groups[0].add = ["20261230"];
  data.groups[1].add.pop();
  data.groups[2].rem = [];
  await check(1, /FAIL 20261230 sankobus 城 期待=運休 発車=1/);
  console.log("test-seasonalcheck: OK");
} finally {
  await rm(work, { recursive: true, force: true });
}
