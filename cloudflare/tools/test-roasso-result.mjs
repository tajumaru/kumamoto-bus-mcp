import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRoassoResult, updateRoassoResult } from "./roasso-result.mjs";

const today = "2027-03-08";
const fixture = (id, date, opponent, score, home = true) => {
  const link = text => `<a href="https://roasso-k.com/games/${id}">${text}</a>`;
  return `<tr><th scope="row">${score ? link("第1節") : "第1節"}</th>
    <td>${date}(日 )${score ? "" : " 13:00"}${home ? '<span class="badge badge-02"> HOMEGAME</span>' : ""}</td>
    <td>${score ? link(score) : ""}</td>
    <td><img src="/img/teams/1.png"> ${opponent}</td>
    <td>${home ? "えがお健康スタジアム" : "アウェイスタジアム"}</td></tr>`;
};
const schedule = (...fixtures) => `<h1>2026/2027 シーズン</h1>
  <table><thead><tr><th></th><th>日程</th><th>結果</th><th>対戦相手</th><th>試合会場</th></tr></thead>
  <tbody>${fixtures.join("")}</tbody></table>
  <table><thead><tr><th>結果</th><th>日程・対戦相手・試合会場</th></tr></thead>
  <tbody><tr><td>9-0</td><td>HOME</td></tr></tbody></table>`;
const home = fixture(1, "12月13日", "ツエーゲン金沢", "2-0");
const away = fixture(2, "03月07日", "AC長野パルセイロ", "4-0", false);
const upcoming = fixture(3, "03月27日", "奈良クラブ", "");
const win = { date: "2026-12-13", opponent: "ツエーゲン金沢", scoreFor: 2, scoreAgainst: 0, result: "win" };
const draw = { date: "2027-03-06", opponent: "FC大阪", scoreFor: 1, scoreAgainst: 1, result: "draw" };
const loss = { ...draw, scoreAgainst: 3, result: "loss" };
const drawnHome = fixture(4, "03月06日", draw.opponent, "1-1");
const malformed = fixture(4, "03月06日", draw.opponent, "結果不明");

assert.deepEqual(parseRoassoResult(schedule(home, away, upcoming), today), win);
assert.deepEqual(parseRoassoResult(schedule(drawnHome, away, home), today), draw);
assert.deepEqual(parseRoassoResult(schedule(home, fixture(4, "03月06日", loss.opponent, "1-3")), today), loss);
assert.throws(() => parseRoassoResult(schedule(home, malformed), today), /結果を確認できません/);
assert.throws(() => parseRoassoResult(schedule(home, home), today), /特定できません/);
assert.throws(() => parseRoassoResult(schedule(home, fixture(5, "02月30日", draw.opponent, "1-0")), today), /日付が不正/);
assert.throws(() => parseRoassoResult(schedule(home.replace("/games/1\">2-0", "/games/2\">2-0")), today), /結果を確認できません/);
assert.throws(() => parseRoassoResult(schedule(home).replace("2026/2027", "2026/2028"), today), /シーズン/);

assert.throws(() => parseRoassoResult(schedule(home, drawnHome.replace("第1節", "1回戦")), today), /PK戦/);

const dir = await mkdtemp(join(tmpdir(), "roasso-result-"));
try {
  const path = join(dir, "roasso-result.json");
  const original = JSON.stringify(win, null, 2) + "\n";
  await writeFile(path, original);
  const update = html => updateRoassoResult(path, {
    now: `${today}T06:00:00+09:00`,
    async getHtml(url) {
      assert.equal(url, "https://roasso-k.com/games");
      if (html instanceof Error) throw html;
      return html;
    },
  });
  assert.equal(await update(schedule(fixture(5, "11月29日", "FC大阪", "1-3"))), false);
  assert.equal(await update(schedule(home.replace("2-0", "3-0"))), false);
  await assert.rejects(update(schedule(home, malformed)), /結果を確認できません/);
  await assert.rejects(update(new Error("offline")), /offline/);
  assert.equal(await readFile(path, "utf8"), original);

  assert.equal(await update(schedule(home, drawnHome)), true);
  assert.equal(await readFile(path, "utf8"), JSON.stringify(draw) + "\n");
} finally {
  await rm(dir, { recursive: true, force: true });
}

console.log("test-roasso-result: ok");
