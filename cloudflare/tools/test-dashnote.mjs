// 「歩くと間に合わないかも」のダッシュアニメーション（2026-12-08
// 本人指示）の固定テスト。文言そのものは変えず、そばに走る人の
// ピクトグラム＋CSSアニメーションが付くこと、その出現が現在地付近
// の一覧の「間に合わない」判定の時だけであること、動きを減らす
// 設定（prefers-reduced-motion）で止まることを固定する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 検査対象は index.html と、<script src> の読み込み順に連結した JS
// 全文（他のスイートと同じ形）と、style.css。
const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

// --- 配線：間に合わない便のカードにだけ、アイコン付きで出る ---
assert.ok(html.includes("!nearbyCatchable(bus, selection.distances, now)"),
  "添え書きの判定が selection.distances 前提になっていない");
assert.ok(html.includes('"muted dash-note"'),
  "添え書きの要素に dash-note クラスが付いていない");
assert.ok(html.includes('DASH_ICON_SVG + "<span>歩くと間に合わないかも</span>"'),
  "走る人アイコンと文言が一緒に出ていない");
assert.ok(html.includes('class="dash-runner"') && html.includes('class="dash-line"'),
  "走る人のピクトグラム（人＋ダッシュ線）が無い");
assert.ok(!html.includes('element("small", "歩くと間に合わないかも", "muted")'),
  "アイコン無しの旧い出し方が残っている");

// --- 見た目：人は上下動、線は後方へ流れる。reduced-motion で停止 ---
assert.match(css, /\.dash-note \{[^}]*display: inline-flex;/,
  ".dash-note がアイコンと文言を横並びにしていない");
assert.match(css, /\.dash-runner \{ animation: dash-bob /,
  "走る人の上下動アニメーションが無い");
assert.match(css, /@keyframes dash-bob /,
  "dash-bob のキーフレームが無い");
assert.match(css, /\.dash-line \{ animation: dash-flow /,
  "ダッシュ線の流れるアニメーションが無い");
assert.match(css, /@keyframes dash-flow /,
  "dash-flow のキーフレームが無い");
assert.match(css,
  /@media \(prefers-reduced-motion: reduce\) \{ \.dash-runner, \.dash-line \{ animation: none; \} \}/,
  "prefers-reduced-motion でアニメーションが止まらない");

console.log("test-dashnote: ok");
