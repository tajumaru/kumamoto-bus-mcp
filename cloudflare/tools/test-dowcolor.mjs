// ヘッダーの曜日色分け（土=青、日・祝=赤）のテスト。曜日文字の色と
// 帯（.led）自体の背景色の両方を見る。対象は
// public/js/departures.js の jpHolidays / dowColorClass /
// paintServiceType と public/style.css の .dow-* / .led.dow-* ルール。
// 祝日表は 2025〜2028年分（振替休日・国民の休日を含む）で、
// 2028年の春分・秋分は推算。色の優先順位（祝日＞土曜）を守る。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const departures = await readFile(new URL("../public/js/departures.js", import.meta.url), "utf8");
const style = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

function sliceBetween(source, startMark, endMark) {
  const start = source.indexOf(startMark);
  assert.ok(start >= 0, `${startMark} が無い`);
  const end = source.indexOf(endMark, start);
  assert.ok(end >= 0, `${endMark} が無い`);
  return source.slice(start, end + endMark.length);
}

const factory = new Function(
  `${sliceBetween(departures, "const jpHolidays", "]);")}\n` +
  `${sliceBetween(departures, "function dowColorClass", "\n}\n")}\n` +
  `${sliceBetween(departures, "function bandTypeLabel", "\n}\n")}\n` +
  "return { jpHolidays, dowColorClass, bandTypeLabel };",
);
const { jpHolidays, dowColorClass, bandTypeLabel } = factory();

// --- 祝日表の収録範囲と件数 ---
{
  const y2025 = [...jpHolidays].filter(key => key.startsWith("2025"));
  const y2026 = [...jpHolidays].filter(key => key.startsWith("2026"));
  const y2027 = [...jpHolidays].filter(key => key.startsWith("2027"));
  assert.equal(y2025.length, 19, `2025年の祝日は19日: ${y2025.length}`);
  assert.equal(y2026.length, 18, `2026年の祝日は18日: ${y2026.length}`);
  assert.equal(y2027.length, 17, `2027年の祝日は17日: ${y2027.length}`);
  const y2028 = [...jpHolidays].filter(key => key.startsWith("2028"));
  assert.equal(y2028.length, 16, "2028年は振替休日・国民の休日なし");
  assert.deepEqual(y2028.filter(key => key.startsWith("202809")), ["20280918", "20280922"]);
  assert.equal(jpHolidays.size, 70, "収録は2025〜2028年分だけ");
  for (const key of jpHolidays) assert.match(key, /^202[5-8]\d{4}$/, `日付キーの形: ${key}`);
}

// --- 振替休日・国民の休日が入っている ---
for (const key of [
  "20250224", // 天皇誕生日（日曜）の振替
  "20250506", // みどりの日（日曜）の振替（5/5も祝日のため6日）
  "20251124", // 勤労感謝の日（日曜）の振替
  "20260506", // 憲法記念日（日曜）の振替
  "20260922", // 国民の休日（敬老の日と秋分の日の間）
  "20260320", // 春分の日
  "20260923", // 秋分の日
  "20260101", // 元日
]) {
  assert.ok(jpHolidays.has(key), `${key} が祝日表に無い`);
}

// --- 祝日でない日は入っていない ---
for (const key of ["20261205", "20260924", "20251225", "20260102"]) {
  assert.ok(!jpHolidays.has(key), `${key} は祝日ではない`);
}

// --- 色の判定（weekday は月=0〜日=6） ---
assert.equal(dowColorClass({ key: "20261205", weekday: 5 }), "dow-sat", "土曜は青");
assert.equal(dowColorClass({ key: "20261206", weekday: 6 }), "dow-sun", "日曜は赤");
assert.equal(dowColorClass({ key: "20260922", weekday: 2 }), "dow-holiday", "祝日（火曜）は赤");
assert.equal(dowColorClass({ key: "20270101", weekday: 4 }), "dow-holiday", "2027年の元日は赤");
assert.equal(bandTypeLabel({ key: "20270101", weekday: 4 }, "日曜・祝日ダイヤ"), "祝日ダイヤ", "2027年の元日は祝日ダイヤ");
assert.equal(dowColorClass({ key: "20250503", weekday: 5 }), "dow-holiday", "土曜の祝日は赤が優先");
assert.equal(dowColorClass({ key: "20261207", weekday: 0 }), "", "平日は色なし");

// --- 帯の文言の出し分け（1行に収めるための短縮） ---
assert.equal(bandTypeLabel({ key: "20261206", weekday: 6 }, "日曜・祝日ダイヤ"), "日曜ダイヤ", "日曜は「日曜ダイヤ」");
assert.equal(bandTypeLabel({ key: "20260922", weekday: 2 }, "日曜・祝日ダイヤ"), "祝日ダイヤ", "祝日は「祝日ダイヤ」");
assert.equal(bandTypeLabel({ key: "20261230", weekday: 2 }, "日曜・祝日ダイヤ"), "日曜・祝日ダイヤ", "年末などの特別な運行日は従来のまま");
assert.equal(bandTypeLabel({ key: "20261208", weekday: 1 }, "平日ダイヤ"), "平日ダイヤ", "平日はそのまま");
assert.equal(bandTypeLabel({ key: "20261205", weekday: 5 }, "土曜ダイヤ"), "土曜ダイヤ", "土曜はそのまま");

// --- paintServiceType が日付＋色付き曜日＋ダイヤ種別を組み立てる ---
{
  const paint = sliceBetween(departures, "function paintServiceType", "\n}\n");
  assert.ok(paint.includes("dowColorClass(day)"), "曜日の色クラスを使っている");
  assert.ok(paint.includes("dowChars[day.weekday]"), "曜日文字を出している");
  assert.ok(paint.includes("serviceTypeLabel(day)"), "ダイヤ種別は既存判定と一致させる");
  assert.ok(paint.includes("${bandTypeLabel(day, typeLabel)}です。"), "ダイヤ種別の文言は短い形（「本日は」無し）");
  assert.ok(!paint.includes("本日は"), "帯の文言に「本日は」は付けない（1行に収める）");
  // 帯（.led）にも同じ色クラスを付け外しする（帯自体の色変え）
  assert.ok(paint.includes('querySelector(".led")'), "帯の要素を取っている");
  assert.ok(paint.includes('classList.remove("dow-sat", "dow-sun", "dow-holiday")'), "帯の色クラスを付け替える前に外す");
  assert.ok(paint.includes("classList.add(colorClass)"), "帯に色クラスを付ける");
}

// --- CSS に色ルールがある ---
assert.match(style, /\.dow-sat\s*\{\s*color:\s*#[0-9a-f]{6};/i, "土曜の青ルールがある");
assert.match(style, /\.dow-sun, \.dow-holiday\s*\{\s*color:\s*#[0-9a-f]{6};/i, "日曜・祝日の赤ルールがある");

// --- CSS に帯自体の背景ルールがある（平日は従来の黒グラデーション） ---
assert.match(style, /\.led\s*\{[^}]*background:\s*linear-gradient\(180deg, #171713, #0b0b0d\)/, "平日の帯は従来の黒");
assert.match(style, /\.led\.dow-sat\s*\{\s*background:\s*linear-gradient\(180deg, #[0-9a-f]{6}, #[0-9a-f]{6}\);/i, "土曜の帯は青い背景");
assert.match(style, /\.led\.dow-sun, \.led\.dow-holiday\s*\{\s*background:\s*linear-gradient\(180deg, #[0-9a-f]{6}, #[0-9a-f]{6}\);/i, "日曜・祝日の帯は赤い背景");

console.log(`test-dowcolor: OK（祝日表${jpHolidays.size}日・色判定・帯の背景・CSS）`);
