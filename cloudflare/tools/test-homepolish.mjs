// ホーム画面の洗練（2026-12-06 本人承認プレビュー）の回帰テスト。
// 1. 中身が無い時の「いつものバス停」は説明1行に畳む（長い説明に戻さない）
// 2. 「現在地から すぐ来るバス」は他のボタンと同じピル型（金の下線つき
//    文字リンクに戻さない）
// 3. 「時間を指定する」は①の枠（.route-group）の中にあり、区切り線で
//    分けられていない（PR #328 の形を保つ）
// 4. カードの余白（section の padding）と見出しの大きさ（h2）は
//    全セクションで1つの値に統一されている
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const home = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");

// --- 1. いつものバス停：空の時の説明は1行 ---
assert.ok(home.includes("バス停を開くと、よく使うバス停がここに出ます。"),
  "空の時の説明が1行版になっていない");
assert.ok(!home.includes("よく使うバス停が自動でここに表示されます"),
  "通常モードに長い説明文が残っている");
assert.ok(!home.includes("バス停の画面で ☆ を押したバス停も、ここに出ます"),
  "通常モードに畳んだはずの説明の続きが残っている");

// --- 2. 現在地ボタンはピル型 ---
const geoRule = css.match(/#geo-button\s*\{[^}]*\}/)?.[0] ?? "";
assert.ok(geoRule.includes("width: 100%"), "#geo-button が幅いっぱいのピルになっていない");
assert.ok(geoRule.includes("padding: .75rem 1.1rem"), "#geo-button の余白がモックと揃っていない");
assert.ok(!geoRule.includes("background: none"), "#geo-button が文字リンク風（地なし）に戻っている");
assert.ok(!geoRule.includes("border: 0"), "#geo-button の枠が消えている");
assert.ok(!css.includes("#geo-button span"), "#geo-button の下線ルールが残っている");
assert.ok(html.includes('id="geo-button"'), "#geo-button が index.html にない");

// --- 3. 時間指定は①の枠の中で、区切り線なし ---
const groupAt = html.indexOf('class="route-group"');
const timeAt = html.indexOf('class="route-time"');
const groupEndAt = html.indexOf('id="place-status"');
assert.ok(groupAt >= 0 && timeAt > groupAt && timeAt < groupEndAt,
  "時間指定が①の枠（.route-group）の中に入っていない");
const routeTimeRule = css.match(/\.route-time\s*\{[^}]*\}/)?.[0] ?? "";
assert.ok(routeTimeRule !== "" && !routeTimeRule.includes("border-top"),
  ".route-time に区切り線（border-top）が戻っている");

// --- 4. 余白と見出しの統一 ---
assert.ok(css.includes("section, aside { background: var(--surface); border-radius: 1rem; margin-bottom: 1rem; padding: 1rem; }"),
  "カードの余白（section の padding: 1rem）が統一ルールから外れている");
assert.ok(css.includes("h2 { font-size: 1.55rem; }"),
  "見出しの大きさ（h2: 1.55rem）が明示されていない");

console.log("test-homepolish: ok");
