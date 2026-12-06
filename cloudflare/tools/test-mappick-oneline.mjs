// 地図ピッカーの「最寄りのバス停」表示の回帰テスト。
// 2026-12-06：長いバス停名（例：琴平神社江原中学前（約207m））で表示が
// 2行に折り返すと、下のボタンが上下に動いて画面がチラついた（本人が特定）。
// 表示は常に1行分の高さに固定し、長い名前は1行で省略（…）表示にする。
// 省略されても全文を確認できるよう、全文を title にも入れる。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const places = await readFile(new URL("../public/js/places.js", import.meta.url), "utf8");

// --- #place-map-nearest は1行固定＋省略表示 ---
const nearestRule = [...css.matchAll(/#place-map-nearest\s*\{[^}]*\}/g)]
  .map(m => m[0]).find(rule => rule.includes("text-overflow")) ?? "";
assert.ok(nearestRule, "#place-map-nearest の省略表示ルールが見つからない");
assert.ok(nearestRule.includes("white-space: nowrap"), "#place-map-nearest が nowrap になっていない（2行折り返しの再発）");
assert.ok(nearestRule.includes("overflow: hidden"), "#place-map-nearest に overflow: hidden がない");
assert.ok(nearestRule.includes("text-overflow: ellipsis"), "#place-map-nearest に text-overflow: ellipsis がない");
assert.ok(/height:\s*1\.5em/.test(nearestRule), "#place-map-nearest の高さが1行分（1.5em）に固定されていない");
assert.ok(/line-height:\s*1\.5/.test(nearestRule), "#place-map-nearest の line-height が高さと揃っていない");

// --- 省略されても全文が title で読める ---
assert.ok(places.includes("nearestLabel.title = label"), "places.js が最寄り表示の全文を title に入れていない");

// --- places.js の構文が壊れていない ---
await run("node", ["--check", new URL("../public/js/places.js", import.meta.url).pathname]);

console.log("test-mappick-oneline: OK");
