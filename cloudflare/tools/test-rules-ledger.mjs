// 画面ごとの決まり台帳（docs/rules-ledger.md）の腐敗防止テスト。
// 台帳に書いたテスト名が実在することと、台帳の各行に裏付け
// （テスト名・自動点検なし・未確認・点検ワークフローのいずれか）が
// 必ず書いてあることを確かめる。決まりを変えたら台帳と裏付けを
// 同じ PR で直す、という保守の決まりを機械で支えるためのもの。
import assert from "node:assert/strict";
import { readFile, access } from "node:fs/promises";

const ledger = await readFile(new URL("../../docs/rules-ledger.md", import.meta.url), "utf8");

// 1. 台帳に出てくるテスト名は、すべて実在するファイルであること。
const names = new Set([...ledger.matchAll(/test-[a-z0-9-]+/g)].map(match => match[0]));
assert.ok(names.size > 0, "台帳にテスト名が1つも無い");
for (const name of names) {
  await access(new URL(`./${name}.mjs`, import.meta.url)).catch(() => {
    assert.fail(`台帳にある ${name} のテストファイルが無い`);
  });
}

// 2. 台帳の表の各行（見出し行と区切り行を除く）には、裏付けの欄が
//    あって、中身が空でないこと。
const rows = ledger.split("\n").filter(line => line.startsWith("|") && !/^\|[\s:-]+\|/.test(line)
  && !line.endsWith("| 裏付け |") && !line.endsWith("| 置き場所 |"));
assert.ok(rows.length > 0, "台帳に表の行が無い");
for (const row of rows) {
  const cells = row.split("|").slice(1, -1).map(cell => cell.trim());
  assert.ok(cells.length >= 2, `台帳の行の欄が足りない: ${row}`);
  const backing = cells[cells.length - 1];
  assert.ok(backing.length > 0, `台帳の行に裏付けが無い: ${row}`);
  assert.ok(
    /test-[a-z0-9-]+|自動点検なし|未確認|workflows\//.test(backing),
    `台帳の行の裏付けに、テスト名・自動点検なし・未確認・点検ワークフローのいずれも無い: ${row}`,
  );
}

console.log(`rules-ledger ok: ${names.size} tests referenced, ${rows.length} rows checked`);
