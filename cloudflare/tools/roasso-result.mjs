import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { fetchHtml, htmlText } from "./roasso-check.mjs";

const gamesUrl = "https://roasso-k.com/games";
const dateKey = date => date.toISOString().slice(0, 10);

export function parseRoassoResult(html, today) {
  html = html.replace(/<!--[\s\S]*?-->/g, "");
  const season = htmlText(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? "")
    .match(/^(\d{4})(?:\/(\d{4}))?\s*シーズン$/);
  if (!season || (season[2] && Number(season[2]) !== Number(season[1]) + 1)) {
    throw new Error("公式サイトのシーズンを確認できません");
  }

  const results = [];
  for (const [table] of html.matchAll(/<table\b[^>]*>[\s\S]*?<\/table>/gi)) {
    // The mobile tables have a different header and duplicate these fixtures.
    const header = htmlText(table.match(/<thead\b[^>]*>([\s\S]*?)<\/thead>/i)?.[1] ?? "")
      .replace(/\s+/g, "");
    if (header !== "日程結果対戦相手試合会場") continue;

    for (const [row] of table.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)) {
      const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)];
      if (!cells.length) continue;
      if (cells.length !== 4) throw new Error("公式サイトの試合欄を確認できません");
      const [schedule, scoreCell, opponent, venue] = cells.map(([, cell]) => htmlText(cell).replace(/\s+/g, " "));
      if (!schedule.includes("HOMEGAME")) {
        if (venue === "えがお健康スタジアム") throw new Error("ホーム開催の表示を確認できません");
        continue;
      }
      const match = schedule.match(/^(\d{1,2})月(\d{1,2})日\([^)]*\)(?: \d{1,2}:\d{2})? HOMEGAME$/);
      if (!match) throw new Error("ホームゲームの日程を確認できません");

      // The split-year schedule starts in August and ends the following spring.
      const [, month, day] = match.map(Number);
      const year = Number(season[2] && month < 8 ? season[2] : season[1]);
      const calendarDate = new Date(Date.UTC(year, month - 1, day));
      if (calendarDate.getUTCMonth() + 1 !== month || calendarDate.getUTCDate() !== day) {
        throw new Error("ホームゲームの日付が不正です");
      }
      const date = dateKey(calendarDate);
      const score = scoreCell.match(/^(\d{1,2})-(\d{1,2})$/);
      if (!scoreCell && !/<a\b/i.test(row) && / \d{1,2}:\d{2} HOMEGAME$/.test(schedule)) continue;
      const fixtureId = row.match(/<th\b[^>]*>[\s\S]*?<a href="https:\/\/roasso-k\.com\/games\/(\d+)"/i)?.[1];
      const scoreLink = cells[1][1].match(/<a href="https:\/\/roasso-k\.com\/games\/(\d+)"/i)?.[1];
      if (!score || !opponent || !fixtureId || scoreLink !== fixtureId || date > today) {
        throw new Error(`${date} のホームゲームの結果を確認できません`);
      }
      const [, scoreFor, scoreAgainst] = score.map(Number);
      const result = scoreFor > scoreAgainst ? "win" : scoreFor < scoreAgainst ? "loss" : "draw";
      const fixture = htmlText(row.match(/<th\b[^>]*>([\s\S]*?)<\/th>/i)?.[1] ?? "");
      const drawUnconfirmed = result === "draw" && !/^第\d+節$/.test(fixture);
      results.push({ match: { date, opponent, scoreFor, scoreAgainst, result }, drawUnconfirmed });
    }
  }

  results.sort((a, b) => b.match.date.localeCompare(a.match.date));
  const [latest, previous] = results;
  if (!latest || latest.match.date === previous?.match.date) {
    throw new Error("最新のホームゲーム結果を特定できません");
  }
  if (latest.drawUnconfirmed) throw new Error(`${latest.match.date} の同点試合はPK戦の有無を確認できません`);
  return latest.match;
}

export async function updateRoassoResult(path, { getHtml = fetchHtml, now = Date.now() } = {}) {
  const previous = JSON.parse(await readFile(path, "utf8"));
  if (typeof previous?.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(previous.date)) {
    throw new Error("保存済みの試合日を確認できません");
  }
  const today = dateKey(new Date(new Date(now).getTime() + 9 * 3_600_000));
  const latest = parseRoassoResult(await getHtml(gamesUrl), today);
  if (latest.date <= previous.date) return false;
  await writeFile(path, JSON.stringify(latest) + "\n");
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const updated = await updateRoassoResult(new URL("../public/roasso-result.json", import.meta.url));
  console.log(updated ? "ホームゲームの結果を更新しました" : "保存済みの結果を維持しました");
}
