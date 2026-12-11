import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("roasso-card.py", import.meta.url));
const fixture = {
  id: "roasso-kanazawa-20261213",
  from: "2026-12-10",
  to: "2026-12-13",
  expiresOn: "2026-12-13",
  heading: "ロアッソ熊本 vs ツエーゲン金沢",
  entryLabel: "ロアッソ熊本｜12月13日",
  accent: "#d6001c",
  style: "matchday",
  destination: { lat: 32.83685, lon: 130.80014, name: "えがお健康スタジアム" },
  title: "ロアッソ熊本 vs ツエーゲン金沢",
  lines: [
    { text: "2026年12月13日（日）13:00キックオフ｜えがお健康スタジアム" },
    { strong: true, text: "JR光の森駅 北口から無料シャトル（予約不要）" },
    { text: "往路 8:30〜13:00・約10分間隔、帰りは15:00から" },
  ],
  notes: ["パーク＆バスライド・熊本県庁シャトルは無料・事前予約制"],
  officialUrl: "https://roasso-k.com/news/9192",
};

const tmp = await mkdtemp(join(tmpdir(), "roasso-card-"));
const events = join(tmp, "events.json");

async function run(event, scenario) {
  const out = join(tmp, scenario);
  await writeFile(events, JSON.stringify({ events: [event] }));
  const result = spawnSync("python3", [script, "--events", events, "--out-dir", out], { encoding: "utf8" });
  if (result.error) throw result.error;
  return { out, ...result };
}

try {
  const withShuttle = await run(fixture, "with-shuttle");
  assert.equal(withShuttle.status, 0, withShuttle.stderr);
  const png = await readFile(join(withShuttle.out, "roasso-card-20261213.png"));
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(png.toString("ascii", 12, 16), "IHDR");
  assert.equal(png.readUInt32BE(16), 1080);
  assert.equal(png.readUInt32BE(20), 1350);
  assert.equal(await readFile(join(withShuttle.out, "roasso-post-20261213.txt"), "utf8"),
    "12月13日（日）はロアッソ熊本のホームゲーム！ツエーゲン金沢戦、13:00キックオフ。えがお健康スタジアムへはシャトルバスも出るよ。バスはバスどこで探してね。#熊本\n");

  const noShuttle = await run({ ...fixture, lines: fixture.lines.slice(0, 1), notes: [] }, "no-shuttle");
  assert.equal(noShuttle.status, 0, noShuttle.stderr);
  assert.equal(await readFile(join(noShuttle.out, "roasso-post-20261213.txt"), "utf8"),
    "12月13日（日）はロアッソ熊本のホームゲーム！ツエーゲン金沢戦、13:00キックオフ。バスはバスどこで探してね。#熊本\n");

  const structured = await run({
    ...fixture,
    kickoffAt: "2026-12-13T13:00:00+09:00",
    lines: fixture.lines.slice(1),
  }, "structured-kickoff");
  assert.equal(structured.status, 0, structured.stderr);
  assert.deepEqual(await readFile(join(structured.out, "roasso-card-20261213.png")), png);
  assert.equal(await readFile(join(structured.out, "roasso-post-20261213.txt"), "utf8"),
    await readFile(join(withShuttle.out, "roasso-post-20261213.txt"), "utf8"));

  const noKickoff = await run({ ...fixture, lines: fixture.lines.slice(1) }, "no-kickoff");
  assert.ok(noKickoff.status > 0, noKickoff.stderr);
  assert.match(noKickoff.stderr, /キックオフ/);
  assert.ok(!(await readdir(tmp)).includes("no-kickoff"));
} finally {
  await rm(tmp, { recursive: true, force: true });
}

console.log("roasso-card: 4 scenarios passed");
