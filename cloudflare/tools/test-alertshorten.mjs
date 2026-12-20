import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const src = await readFile(new URL("../public/js/realtime.js", import.meta.url), "utf8");
const start = src.indexOf("function isTouchPaymentNotice");
assert.ok(start >= 0);
const shorten = new Function(src.slice(start, src.indexOf("function renderAlertsBanner", start)) + "\nreturn shortenAlertDescription;")();

assert.equal(shorten("小山団地 20:39発 五丁行きは前運行市内交通渋滞による遅延のため始発より約20分遅れて運行いたします。お急ぎのところ申し訳ございませんが何卒よろしくお願い申し上げます。"),
  "小山団地 20:39発の五丁行きは、約20分遅れます。");
assert.equal(shorten("[M4-1]甲佐12：10発 田迎経由 桜町BT行きは車両トラブルの為、15分程遅れて出発致します。お急ぎのところ申し訳ございません。"),
  "[M4-1]甲佐12：10発の田迎経由 桜町BT行きは、約15分遅れます。");

const touch = "【タッチ決済対応】熊本のバスでは、クレジットカード等のタッチ決済で運賃がお支払いいただけます。小銭不要でスムーズに移動が可能です。ぜひご利用ください。";
assert.equal(shorten(touch), "クレジットカードをタッチするだけで運賃が払えます。小銭はいりません。");
assert.equal(shorten(touch.slice(0, -1)), "クレジットカードをタッチするだけで運賃が払えます。小銭はいりません。");

const head = "甲佐　9:05発 桜町BT行きは";
const plain = head + "10分遅れます。";
assert.equal(shorten(plain), "甲佐　9:05発の桜町BT行きは、10分遅れます。");

for (const text of [
  "【タッチ決済対応】タッチ決済の利用履歴をご確認ください。",
  "【タッチ決済対応】乗り場を変更します。",
  "【タッチ決済対応】クレジットカード等のタッチ決済で運賃をお支払いいただけません。",
  touch + "一部の路線は対象外です。",
  "熊本のバスでは、クレジットカード等のタッチ決済で運賃がお支払いいただけます。小銭不要でスムーズに移動が可能です。ぜひご利用ください。",
  "[産交バス]地震の影響により運休していた三角産交～松橋駅は８月12日（水）より運行を再開致します。ブルーライン（定期観光）は8月8日（土）より運行再開いたします。",
  "天草エアライン計画運休のため、シャトルバスが運休になります　★12/13・14・15・16・17　本渡バスセンター発6：55・17：05　天草空港発　9：50・20：00　　ご了承ください",
  head + "渋滞で遅れます。",
  plain + "甲佐10:05発も遅れます。",
  plain + "折り返しは約5分遅れます。",
  plain + "\nご注意ください。",
  plain + "次便は運休です。",
  plain + "運行再開のお知らせ",
  plain + "迂回します。",
  head + "1時間10分遅れます。",
  head + "10～15分遅れます。",
  "桜町BT行きは10分遅れます。",
]) {
  assert.equal(shorten(text), text);
}
console.log("運行情報の本文の整形 OK");
