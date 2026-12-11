import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { checkRoasso } from "./roasso-check.mjs";

const raw = await readFile(new URL("../public/events.json", import.meta.url), "utf8");
const production = JSON.parse(raw);
const newline = raw.endsWith("\n") ? "\n" : "";
assert.equal(JSON.stringify(production) + newline, raw);

// Freeze the production facts for the original Kanazawa notice so a later
// correction to that match can still pass this regression test.
const original = {
  id: "roasso-kanazawa-20261213",
  from: "2026-12-10",
  to: "2026-12-13",
  expiresOn: "2026-12-13",
  kickoffAt: "2026-12-13T13:00:00+09:00",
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
  notes: [
    "パーク＆バスライド・熊本県庁シャトルは無料・事前予約制（12月11日17:00まで）",
    "当日は周辺が渋滞します。11:00〜14:00は通行禁止区間あり",
  ],
  officialUrl: "https://roasso-k.com/news/9192",
};
const definitions = {
  ...production,
  events: [...production.events.filter(event => event.id !== original.id), original],
};
const now = "2026-12-10T00:00:00+09:00";

const link = (id, label, date = "2026.12.08") =>
  `<a href="/news/${id}"><span>${date}</span><span>試合情報</span><br>${label}</a>`;
const title = "【12/13（日）ホームゲーム・ツエーゲン金沢戦】";
const matchLink = link(9192, title + "試合情報②");
const parkLink = link(9184, title + "「パーク＆バスライド」および「熊本県庁シャトルバス運行」実施のお知らせ");
const matchHtml = `<h1>${title}試合情報②</h1>
<p>【日時】12月13日（日）13時キックオフ<br>【会場】えがお健康スタジアム</p>
<p>【通行禁止時間】 12月13日（日）11:00～14:00</p>
<h2>JR光の森駅発シャトルバスの運行について</h2>
<p>JR光の森駅（北口）発着シャトルバスを事前予約なしで無料運行いたします。<br>
往路、復路ともに約10分間隔での運行を予定しております。</p>
<a href="https://roasso-k.com/news/9180">こちら</a>`;
const shuttleHtml = `<h1>${title}JR光の森駅発着シャトルバス無料運行実施のお知らせ</h1>
<p>【往路】8:30から13:00まで約10分間隔で運行いたします。<br>
【復路】15:00から約10分間隔で運行いたします。</p>`;
const pages = {
  "/news": matchLink + link(9191, title + "試合情報①"),
  "/news?category_id=1": matchLink + parkLink,
  "/news/9192": matchHtml,
  "/news/9180": shuttleHtml,
  "/news/9184": "<p>事前予約受付期間：2026年12月4日（金）17:30～12月11日（金）17:00まで</p>",
};
function run(fixture, date = now, openBranch, input = definitions) {
  let requests = 0;
  return checkRoasso(input, {
    now: date,
    readOpenBranch: async match => openBranch?.[match],
    getHtml: async url => {
      assert.equal(new URL(url).origin, "https://roasso-k.com");
      assert.ok(++requests <= 8);
      const path = url.slice("https://roasso-k.com".length);
      if (!(path in fixture)) throw new Error(`offline: ${path}`);
      return fixture[path];
    },
  });
}

{
  const checked = await run(pages);
  assert.deepEqual(checked.result, { outcome: "nochange" });
  assert.equal(checked.definitions, definitions);
}
for (const [field, value] of Object.entries({
  entryLabel: "変更前の入口ラベル",
  accent: "#000000",
  style: undefined,
  destination: { ...original.destination, lat: 32 },
})) {
  const input = { ...definitions, events: [...definitions.events.slice(0, -1), { ...original, [field]: value }] };
  const checked = await run(pages, now, undefined, input);
  assert.equal(checked.result.outcome, "update", field);
  assert.deepEqual(checked.definitions.events.at(-1)[field], original[field]);
}

const workflow = await readFile(new URL("../../.github/workflows/bus-roasso-check.yml", import.meta.url), "utf8");
const issueStep = workflow.split(/^      - name: /m).find(step => step.includes("gh api --paginate") &&
  step.includes("gh issue comment"));
assert.match(issueStep ?? "", /^        shell: bash$/m, "Issue の検索は pipefail が有効な bash で実行する");

{
  const before = structuredClone(definitions);
  const checked = await run({ ...pages, "/news/9192": matchHtml.replace("13時", "14時15分") });
  assert.deepEqual(checked.result, { outcome: "update", match: "2026-12-13", opponent: "ツエーゲン金沢" });
  const previous = definitions.events.at(-1);
  const updated = checked.definitions.events.at(-1);
  assert.equal(updated.from, previous.from);
  assert.equal(updated.id, previous.id);
  assert.match(updated.lines[0].text, /14:15キックオフ/);
  assert.deepEqual(checked.definitions.events.slice(0, -1), definitions.events.slice(0, -1));
  assert.equal(checked.definitions.source, definitions.source);
  assert.equal(checked.definitions.checkedAt, definitions.checkedAt);
  assert.deepEqual(definitions, before);
}
{
  const name = "【2/20（土）FC琉球戦】";
  const list = link(1, name + "試合情報①", "2026.12.20") +
    link(2, name + "JR光の森駅発着シャトルバス無料運行実施のお知らせ", "2026.12.20");
  const checked = await run({
    "/news": list + matchLink,
    "/news?category_id=1": list,
    "/news/1": "<p>【日時】2月20日（土）14:05キックオフ<br>【会場】えがお健康スタジアム</p>",
    "/news/2": shuttleHtml.replaceAll("10分", "40分"),
  }, "2026-12-21T01:00:00+09:00");
  assert.deepEqual(checked.result, { outcome: "update", match: "2027-02-20", opponent: "FC琉球" });
  const added = checked.definitions.events.at(-1);
  assert.equal(added.style, "matchday");
  assert.equal(added.id, "roasso-ryukyu-20270220");
  assert.equal(added.from, "2027-02-15");
  assert.equal(added.expiresOn, "2027-02-20");
  assert.equal(added.kickoffAt, "2027-02-20T14:05:00+09:00");
  assert.match(added.lines[2].text, /約40分間隔/);
  assert.deepEqual(added.notes, []);
  assert.deepEqual(checked.definitions.events.slice(0, -1), definitions.events);
}
{
  const access = link(3, title + "アクセスについて");
  const checked = await run({ "/news": access, "/news?category_id=1": access });
  assert.deepEqual(checked.result, { outcome: "nochange" });
}
{
  for (const fixture of [{ ...pages, "/news/9180": "<p>詳細は後日発表</p>" }, {}]) {
    const checked = await run(fixture);
    assert.equal(checked.result.outcome, "unreadable");
    assert.match(checked.result.reason, /必要情報|offline|見出し/);
    assert.equal(checked.definitions, definitions);
  }
}
{
  const changedTitle = link(9192, title + "試合案内");
  const checked = await run({ "/news": changedTitle, "/news?category_id=1": changedTitle });
  assert.equal(checked.result.outcome, "unreadable");
  assert.match(checked.result.reason, /見出し/);
}
{
  const checked = await run({ ...pages, "/news/9184": "<p>事前予約受付期間：公式案内参照</p>" });
  assert.equal(checked.result.outcome, "unreadable");
  assert.match(checked.result.reason, /締切/);
  assert.equal(checked.definitions, definitions);
}
{
  const next = link(9199, "【12/19（土）ホームゲーム・FC琉球戦】試合情報②");
  const checked = await run({
    ...pages,
    "/news": pages["/news"] + next,
    "/news/9199": "<p>【日時】12月19日（土）14時キックオフ<br>【会場】えがお健康スタジアム</p>" + shuttleHtml,
  });
  assert.deepEqual(checked.result, { outcome: "update", match: "2026-12-19", opponent: "FC琉球" });
}

{
  const earlier = await run({ ...pages, "/news/9192": matchHtml.replace("13時", "14時") });
  const open = { "2026-12-13": earlier.definitions };
  const same = await run({ ...pages, "/news/9192": matchHtml.replace("13時", "14時") }, now, open);
  assert.equal(same.result.outcome, "nochange");
  const newer = await run({ ...pages, "/news/9192": matchHtml.replace("13時", "15時") }, now, open);
  assert.equal(newer.result.outcome, "update");
  assert.match(newer.definitions.events.at(-1).lines[0].text, /15:00キックオフ/);
  const reverted = await run(pages, now, open);
  assert.equal(reverted.result.outcome, "update");
  assert.deepEqual(reverted.definitions, definitions);
}

console.log("roasso-check: OK");
