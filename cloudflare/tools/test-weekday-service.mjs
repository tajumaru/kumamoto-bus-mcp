// public/data.json の「平日の運行が丸ごと抜ける日が続いていないか」の
// 回帰テスト。
//
// 2026-12-08 の実機報告：保田窪一丁目が朝8:29に「本日の残りの便は
// ありません。翌日の便も時刻表にありません。」と表示した。原因は
// コードではなく時刻表データ側で、産交バスの旧フィード（12月1日版）
// では月〜木グループの除外日が火・水・木の全部に付いており、その
// グループしか持たない 613 バス停で火・水・木の運行が消えていた
// （1月には 900 バス停に拡大）。12月4日版フィードで再生成すると
// 解消するが、定期再生成（bus-data-refresh）が別のテストの失敗で
// 止まると再発しうるため、データ自体の性質としてここで固定する。
//
// 判定：バス停ごとに、平日（月〜金）について「その曜日のビットを
// 持つグループの期間内にある日」を並べ、運行するグループが1つも
// 無い日が3回以上連続したら失敗とする。年末年始や祝日の運休は
// 同じ曜日が連続して抜ける形にはならない（実測：現行データでは
// 最大でも1回）ため、この条件では引っかからない。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const data = JSON.parse(await readFile(new URL("../public/data.json", import.meta.url), "utf8"));
const { groups, times } = data;

const DAY_MS = 86400000;
function parseKey(key) {
  return Date.UTC(Number(key.slice(0, 4)), Number(key.slice(4, 6)) - 1, Number(key.slice(6, 8)));
}
function keyOf(ms) {
  const d = new Date(ms);
  const p = (n, w) => String(n).padStart(w, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1, 2)}${p(d.getUTCDate(), 2)}`;
}
// 画面側（departures.js の serviceDay / runsOn）と同じ曜日番号（月=0）。
function weekdayOf(ms) {
  return (new Date(ms).getUTCDay() + 6) % 7;
}

const startMs = Math.min(...groups.map(g => parseKey(g.start)));
const endMs = Math.max(...groups.map(g => parseKey(g.end)));

// グループごとに「運行する日」の集合を先に作る（判定は画面側と同一）。
const runningDates = groups.map(group => {
  const set = new Set();
  for (let ms = startMs; ms <= endMs; ms += DAY_MS) {
    const key = keyOf(ms);
    if (group.rem.includes(key)) continue;
    if (group.add.includes(key) ||
      (key >= group.start && key <= group.end && group.mask[weekdayOf(ms)] === "1")) {
      set.add(key);
    }
  }
  return set;
});

// 曜日ごとの日付一覧（期間内の全日）。
const datesByWeekday = [[], [], [], [], [], [], []];
for (let ms = startMs; ms <= endMs; ms += DAY_MS) {
  datesByWeekday[weekdayOf(ms)].push(keyOf(ms));
}

const violations = [];
for (const [stopId, byGroup] of Object.entries(times)) {
  const groupIdx = Object.keys(byGroup).map(Number);
  if (groupIdx.length === 0) continue;
  for (let weekday = 0; weekday < 5; weekday++) {
    // その曜日のビットを持ち、その日が期間内にあるグループがある日だけが対象。
    const targets = datesByWeekday[weekday].filter(key =>
      groupIdx.some(gi => {
        const g = groups[gi];
        return g.mask[weekday] === "1" && key >= g.start && key <= g.end;
      }));
    let gap = 0;
    let worst = 0;
    for (const key of targets) {
      if (groupIdx.some(gi => runningDates[gi].has(key))) gap = 0;
      else worst = Math.max(worst, ++gap);
    }
    if (worst >= 3) violations.push(`${stopId} 曜日${weekday} 連続${worst}回`);
  }
}
assert.equal(violations.length, 0,
  `平日の運行が3回以上連続で抜けているバス停がある: ${violations.slice(0, 5).join(" / ")}`);

// --- 実データ：保田窪一丁目（報告のあったバス停） ---
// 期間内の火曜日すべてで、朝8:30以降の発車が両方向ともにある。
{
  assert.ok(datesByWeekday[1].length > 0, "期間内に火曜日がある");
  for (const stopId of ["sankobus:104119_1", "sankobus:104119_2"]) {
    // 対象は、そのバス停のグループの期間内にある火曜日だけ（事業者
    // ごとにフィードの期間が違い、期間外は便が無くて当然）。
    const own = Object.keys(times[stopId] ?? {}).map(Number);
    const tuesdays = datesByWeekday[1].filter(key =>
      own.some(gi => key >= groups[gi].start && key <= groups[gi].end));
    assert.ok(tuesdays.length > 0, `${stopId} の期間内に火曜日がある`);
    for (const key of tuesdays) {
      const deps = [];
      for (const [gi, rows] of Object.entries(times[stopId] ?? {})) {
        if (!runningDates[Number(gi)].has(key)) continue;
        for (const [minutes] of rows) if (minutes >= 510) deps.push(minutes);
      }
      assert.ok(deps.length > 0, `${stopId} は ${key}（火曜）の8:30以降の便がある`);
    }
  }
}

console.log("test-weekday-service OK（平日の運行抜けの連続チェックと保田窪一丁目の火曜朝の便を確認）");
