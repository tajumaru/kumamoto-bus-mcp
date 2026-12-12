import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const load = path => readFile(new URL(`../public/${path}`, import.meta.url), "utf8");
const [home, core, departures] = await Promise.all([
  load("js/home.js"), load("js/core.js"), load("js/departures.js"),
]);

function snippet(source, marker, end) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, marker);
  const stop = source.indexOf(end, start);
  assert.ok(stop >= 0, marker);
  return source.slice(start, stop + end.length);
}

const select = new Function([
  snippet(core, "const jst", ";"),
  snippet(core, "const daySeconds", ";"),
  snippet(departures, "function serviceDay(", "\n}"),
  snippet(home, "function matchdayKickoff(", "\n}"),
  snippet(home, "const norukumaMorningLines", "\n}\n"),
  "return norukumaHitokoto;",
].join("\n"))();

const matchDay = "2026-12-13";
const match = {
  style: "matchday",
  from: "2026-12-10",
  to: matchDay,
  showFromMin: 180,
  kickoffAt: `${matchDay}T13:00:00+09:00`,
  lines: [{ text: "2026年12月13日（日）13:00キックオフ" }],
};
const events = [match];
const at = (local, definitions = []) => select(Date.parse(`${local}+09:00`), definitions);
const morningEven = { face: "round", line: "おはよう。今日も気をつけて行ってきなっせ" };
const morningOdd = { face: "round", line: "おはよう。バスはあったかよ" };
const matchLine = { face: "villain", line: "今日はロアッソの試合たい！勝つばい" };
const winter = { face: "dots", line: "寒かね。バスん中は暖かよ" };

// 試合の一言は告知の表示時間に関係なく、日本時間の試合当日に出す。
for (const time of ["00:00", "07:00", "23:59"]) {
  assert.deepEqual(at(`${matchDay}T${time}:00`, events), matchLine);
}
assert.deepEqual(at(`${matchDay}T07:00:00`, [{ ...match, kickoffAt: undefined }]), matchLine);
assert.deepEqual(at("2026-12-12T07:00:00", events), morningEven);
assert.deepEqual(at("2026-12-14T00:00:00", events), winter);
assert.deepEqual(at(`${matchDay}T07:00:00`, [{ ...match, style: "notice" }]), morningOdd);

assert.deepEqual(at("2026-12-12T04:59:59"), winter);
assert.deepEqual(at("2026-12-12T05:00:00"), morningEven);
assert.deepEqual(at("2026-12-12T09:59:59"), morningEven);
assert.deepEqual(at("2026-12-12T10:00:00"), winter);
assert.deepEqual(at("2026-12-13T05:00:00"), morningOdd);
assert.deepEqual(at("2026-12-12T08:00:00"), at("2026-12-12T06:00:00"));
assert.deepEqual(at("2026-12-13T00:00:00"), { face: "dots", line: "日曜たい。ゆっくりしなっせ" });
assert.deepEqual(at("2026-06-02T18:00:00"), { face: "dots", line: "暑かね。水分ば忘れんごと" });
assert.deepEqual(at("2026-06-03T18:00:00"), { face: "dots", line: "水曜たい。週の真ん中だけん" });
assert.deepEqual(at("2026-10-02T18:00:00"), { face: "dots", line: "金曜たい。あとひとがんばり" });
assert.deepEqual(at("2026-10-02T18:00:00"), at("2026-10-02T18:00:00"));

console.log("test-norukuma-hitokoto: ok");
