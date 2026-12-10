// 運行情報なし便の「バッジ表示」のテスト（2026-12-10 本人指示）。
// 長い説明文でなく、カウントダウンの位置に小さなバッジ
// 「運行情報なし」を置き、補足は1行だけにする形を固定する。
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
  departures.includes('pending ? "運行情報なし" : countdownText(bus.predicted, now)'),
  "バッジの中身が「運行情報なし」になっていない",
);

// 長い説明文は廃止し、補足は1行だけ。
assert.ok(
  !departures.includes("定刻を過ぎていますが、運行情報がまだ届いていません"),
  "長い説明文が残っている",
);
assert.ok(
  departures.includes('if (pending) card.append(element("small", "遅れている可能性があります。", "muted"));'),
  "1行の補足が無い",
);

// バッジの見た目（ピル型）が style.css にある。
assert.match(
  css,
  /\.bus \.row \.cd\.nolive-badge \{[^}]*border-radius: 999px;/,
  "バッジのピル型スタイルが無い",
);

console.log("test-nolivebadge: ok");
