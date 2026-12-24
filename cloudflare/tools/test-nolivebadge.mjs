// 運行情報なし便の「バッジ表示」のテスト（2026-12-10 本人指示）。
// 長い説明文でなく、カウントダウンの位置に小さなバッジ
// 「定刻経過・現在位置不明」を置き、補足は1行だけにする形を固定する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const departures = await readFile(new URL("../public/js/departures.js", import.meta.url), "utf8");
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

// バッジの付け分け：運行情報なしの時だけ nolive-badge が付く。
assert.ok(
  departures.includes('pending ? "cd nolive-badge" : "cd"'),
  "運行情報なしの時だけバッジのクラスが付いていない",
);
assert.ok(
  departures.includes('pending ? "定刻経過・現在位置不明" : countdownText(bus.predicted, now)'),
  "バッジの中身が「定刻経過・現在位置不明」になっていない",
);

// 長い説明文は廃止し、補足は1行だけ。
assert.ok(
  !departures.includes("定刻を過ぎていますが、運行情報がまだ届いていません"),
  "長い説明文が残っている",
);
assert.match(departures, /if \(pending\) hasUnconfirmed = true;/);
assert.match(departures, /if \(hasUnconfirmed\) \{\s*list\.prepend\(element\("p", "定刻経過・現在位置不明の便は、遅れている可能性があります。", "muted"\)\);/);
assert.equal(departures.split("遅れている可能性があります。").length - 1, 1, "補足は一覧の上に一度だけ出す");

// バッジの見た目（ピル型）が style.css にある。
assert.match(
  css,
  /\.bus \.row \.cd\.nolive-badge \{[^}]*border-radius: 999px;/,
  "バッジのピル型スタイルが無い",
);

console.log("test-nolivebadge: ok");
