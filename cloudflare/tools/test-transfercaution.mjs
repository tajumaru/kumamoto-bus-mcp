// 乗り換え注意（実質の余裕が小さい乗り換えの警告表示）の単体テスト。
// 実質の余裕 ＝ 待ち時間 − のりば間の徒歩時間で、線引きは余裕3分以下。
// 余裕の計算そのものと、案内手順への載り方、画面への配線を検証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 検査対象は index.html と、<script src> の読み込み順に連結した JS 全文
// （他のスイートと同じ形）。
const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

function sliceConst(name) {
  const start = html.indexOf(`const ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf(";", start) + 1);
}

const factory = new Function(
  "data",
  `${sliceConst("TRANSFER_CAUTION_MARGIN_MINUTES")}\n` +
  `${sliceFunction("transferTimeText")}\n${sliceFunction("transferMarginMinutes")}\n${sliceFunction("transferCautionText")}\n` +
  `${sliceFunction("routeLineLabel")}\n${sliceFunction("itineraryGuideSteps")}\n` +
  "return { transferMarginMinutes, transferCautionText, itineraryGuideSteps };",
);

const data = {
  routes: ["H1-1：九品寺・水前寺", "G1-4：県庁・水道町"],
  heads: ["桜町バスターミナル", "小峯営業所"],
};
const { transferMarginMinutes, transferCautionText, itineraryGuideSteps } = factory(data);
const now = 1767225600; // 2026-01-01 09:00 JST 相当のダミー

// --- 余裕の計算：待ち時間から徒歩を引く ---
assert.equal(transferMarginMinutes(600, 8), 2, "待ち10分 − 徒歩8分 ＝ 余裕2分");
assert.equal(transferMarginMinutes(180, 0), 3);
assert.equal(transferMarginMinutes(300, 5), 0, "徒歩が待ちを食い切ると余裕0");
assert.equal(transferMarginMinutes(120, undefined), 2, "徒歩が無い扱い（undefined）でも計算できる");
assert.equal(transferMarginMinutes(120, null), 2);

// --- 注意文：余裕3分以下だけに出る ---
// 徒歩を引いた実質の余裕で判定する（待ちが長くても徒歩が食えば注意）。
assert.equal(transferCautionText(600, 8), "乗り換え注意（余裕 約2分）");
assert.equal(transferCautionText(120, 0), "乗り換え注意（余裕 約2分）", "徒歩なしでも短い待ちは注意");
// 端数は切り捨て（余裕を多めに言わない）。
assert.equal(transferCautionText(150, 0), "乗り換え注意（余裕 約2分）", "2分30秒は約2分");
// 3分ちょうどは注意に含める。
assert.equal(transferCautionText(180, 0), "乗り換え注意（余裕 約3分）", "余裕3分ちょうどは注意");
assert.equal(transferCautionText(420, 4), "乗り換え注意（余裕 約3分）", "待ち7分 − 徒歩4分 ＝ 3分ちょうど");
// 3分を超えたら出さない。
assert.equal(transferCautionText(181, 0), null, "余裕3分超（3分1秒）は注意なし");
assert.equal(transferCautionText(240, 0), null, "余裕4分は注意なし");
assert.equal(transferCautionText(600, 5), null, "待ち10分 − 徒歩5分 ＝ 余裕5分は注意なし");
// 通常のゆったりした接続では出ない。
assert.equal(transferCautionText(1800, 3), null, "待ち30分は注意なし");
assert.equal(transferCautionText(3600, 0), null, "待ち60分は注意なし");
// 余裕ゼロは「余裕なし」と強く言う。
assert.equal(transferCautionText(300, 5), "乗り換え注意（余裕なし）");
// マイナス（計算上間に合わない）はさらに強く伝える。検索側
// （secondLeg）で除外されるため通常は現れないが、表示側の物差しと
// して固定しておく。
assert.match(transferCautionText(120, 5), /乗り換え注意（余裕なし・間に合わないおそれがあります）/);

// --- 案内手順：乗り換えの段に注意が載る ---
function transferItem(wait, transferWalkMinutes) {
  return {
    originName: "上保田窪", dep1: 1000, route1: 0, head1: 1, index1: 7,
    transferName: "日赤病院前", transferIds: ["x"], arrTransfer: 1500,
    transferPfFrom: "", transferPfTo: "2",
    dep2: 1500 + wait, route2: 1, head2: 0, index2: 9, wait,
    destArrival: 2100, arrStopName: "鶴田病院・鶴翔苑",
    transferWalkMinutes,
  };
}
{
  // 待ち10分・徒歩8分 → 実質2分。乗り換えの段（steps[2]）に注意が付く。
  const steps = itineraryGuideSteps("transfer", transferItem(600, 8), null, now);
  const change = steps.find(step => step.divider === "break");
  assert.equal(change.sub, "乗換10分（徒歩8分、余裕2分）");
  assert.equal(change.caution, "乗り換え注意");
}
{
  // ゆったりした接続では注意は付かない（null）。
  const steps = itineraryGuideSteps("transfer", transferItem(1800, 3), null, now);
  const change = steps.find(step => step.divider === "break");
  assert.equal(change.caution, null);
}
{
  // 直通には乗り換えの段自体が無く、注意も混ざらない。
  const steps = itineraryGuideSteps("direct", {
    originName: "上保田窪", dep: 1000, arr: 1900, route: 0, head: 0, index: 5,
    arrStopName: "水道町",
  }, null, now);
  assert.ok(steps.every(step => !step.caution), "直通の手順に注意は付かない");
}

// --- 配線：候補カード・案内・全体の時刻表・かんたんモード ---
assert.match(html, /transferCautionText\(t\.wait, t\.transferWalkMinutes, true\)/,
  "候補カードが実質の余裕で注意を判定する");
assert.match(html, /transferCautionText\(item\.wait, item\.transferWalkMinutes, true\)/,
  "案内手順が実質の余裕で注意を判定する");
assert.match(html, /element\("p", caution, "itin-caution"\)/, "候補カードに注意の段落が出る");
assert.match(html, /element\("span", step\.caution, "guide-caution"\)/, "案内に注意が出る");
assert.match(html, /element\("span", row\.caution, "guide-caution"\)/, "全体の時刻表にも注意が出る");
assert.match(html, /element\("span", caution, "simple-bus-caution"\)/, "かんたんモードに大きな注意が出る");
assert.match(css, /\.itin-caution \{[^}]*var\(--alert\)/, "候補カードの注意は警告色");
assert.match(css, /\.guide-caution \{[^}]*var\(--alert\)/, "案内の注意は警告色");
assert.match(css, /\.simple-bus-caution \{[^}]*var\(--alert\)/, "かんたんモードの注意は警告色");

console.log("test-transfercaution: ok");
