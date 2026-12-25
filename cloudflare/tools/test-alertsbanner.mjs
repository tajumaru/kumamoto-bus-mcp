// 運行情報バナーのちらつき対策のテスト（2026-12-10 本人報告）。
// 同じ内容では作り直さないこと、内容が変わった時は開いていた項目が
// 開いたまま差し替わることを固定する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const src = await readFile(new URL("../public/js/realtime.js", import.meta.url), "utf8");
const relStart = src.indexOf("function relatedAlerts");
assert.ok(relStart >= 0, "relatedAlerts が無い");
const relFn = src.slice(relStart, src.indexOf("\n}\n", relStart) + 3);
const bStart = src.indexOf("let alertsBannerSignature");
assert.ok(bStart >= 0, "alertsBannerSignature が無い");
const bEnd = src.indexOf("\n}\n", src.indexOf("function renderAlertsBanner")) + 3;
const bannerSrc = src.slice(bStart, bEnd);

function makeNode(tag) {
  return {
    tag, children: [], dataset: {}, open: false, hidden: false, rebuilds: 0,
    append(...kids) { this.children.push(...kids); },
    replaceChildren(...kids) { this.children = kids; this.rebuilds += 1; },
    querySelectorAll() { return this.children.filter(c => c.tag === "details"); },
  };
}
const element = (tag, text) => ({ ...makeNode(tag), text });
const renderAlertsBanner = new Function(
  "element", "selection", "data",
  `function updateNoticeShelf() {}\n${relFn}\n${bannerSrc}\nreturn renderAlertsBanner;`,
)(element, null, null);

const banner = makeNode("aside");
banner.hidden = true;
const alertsA = () => [
  { header: "運休のお知らせ", description: "一部運休しています" },
  { header: "タッチ決済がご利用いただけます", description: "クレジットカード等" },
];

// 初回は作る。
renderAlertsBanner(banner, alertsA());
assert.equal(banner.hidden, false);
assert.equal(banner.children.length, 3, "見出し＋2件になっていない");
assert.equal(banner.rebuilds, 1);

// 同じ内容（別オブジェクト）では作り直さない。
const before = banner.children;
renderAlertsBanner(banner, alertsA());
assert.equal(banner.rebuilds, 1, "同じ内容で作り直している");
assert.equal(banner.children, before, "同じ内容で中身が差し替わっている");

// 開いていた項目は、内容が変わっても開いたまま差し替わる。
banner.children[1].open = true;
const changed = alertsA();
changed[1] = { header: "タッチ決済がご利用いただけます", description: "内容が更新された" };
renderAlertsBanner(banner, changed);
assert.equal(banner.rebuilds, 2, "内容が変わったのに作り直していない");
const reopened = banner.children[1];
assert.equal(reopened.open, true, "開いていた項目が閉じてしまった");

// 空になったら隠す。空のままでは作り直さない。
renderAlertsBanner(banner, []);
assert.equal(banner.hidden, true);
assert.equal(banner.rebuilds, 3);
renderAlertsBanner(banner, []);
assert.equal(banner.rebuilds, 3, "空のままで作り直している");

// 同見出しは本文が別でも1つにまとまる（2026-12-16 本人指示で変更）。
const sameHeader = [
  { header: "運休", description: "A線は運休" },
  { header: "運休", description: "B線は運休" },
];
renderAlertsBanner(banner, sameHeader);
assert.equal(banner.children.length, 2, "同見出しが1つにまとまっていない");
banner.children[1].open = true;
renderAlertsBanner(banner, [sameHeader[1], sameHeader[0]]);
assert.equal(banner.children.length, 2, "並び順が変わっても同見出しは1つのまま");
assert.equal(banner.children[1].open, true, "開いていたまとまりが閉じてしまった");

console.log("test-alertsbanner: ok");

// 2026-12-25 本人指示：遅れだけの案内は除き、迂回を含む同じ見出しは引き続きまとめる。
{
  const b2 = makeNode("aside");
  renderAlertsBanner(b2, [
    { header: "バスの遅れにつきまして", description: "A社は迂回" },
    { header: "運休のお知らせ", description: "一部運休しています" },
    { header: "バスの遅れにつきまして", description: "B社は迂回" },
  ]);
  const boxes = b2.children.filter(c => c.tag === "details");
  assert.equal(boxes.length, 2, "同じ見出しが1つにまとまっていない");
  const merged = boxes[0];
  const bodies = merged.children.filter(c => c.tag === "p");
  assert.equal(bodies.length, 2, "まとめた項目に本文が2つ入っていない");
}

// タッチ決済の定型文だけを除き、表示内容が同じなら作り直さない。
const touch = {
  header: "タッチ決済がご利用いただけます",
  description: "【タッチ決済対応】熊本のバスでは、クレジットカード等のタッチ決済で運賃がお支払いいただけます。小銭不要でスムーズに移動が可能です。ぜひご利用ください。",
};
// 2026-12-25 本人指示：遅れだけなら枠ごと隠し、運休が届いたら運休だけを表示する。
const delay = {
  header: "渋滞による遅れ",
  description: "多くの便が、渋滞の影響で遅れて運行しております。また、始発地時点で大きく遅れて出発する便もございます。お急ぎのところ申し訳ございません。",
};
renderAlertsBanner(banner, [delay]);
assert.equal(banner.hidden, true);
assert.deepEqual(banner.children.map(node => node.tag), ["h2"]);

renderAlertsBanner(banner, [delay, alertsA()[0]]);
assert.equal(banner.hidden, false);
assert.equal(banner.children.length, 2);
assert.deepEqual(banner.children[1].children.map(node => node.text), ["運休のお知らせ", "一部運休しています"]);

// 他の情報を含む遅延と遅れは最初に出た位置にまとめ、運休は別に表示する。
const mixed = { header: "工事による遅れ", description: "10分遅れています。" };
renderAlertsBanner(banner, [
  { header: "遅延のご案内", description: "A社は迂回" },
  { header: "運休のお知らせ", description: "一部運休しています" },
  { header: "バスの遅れにつきまして", description: "B社は迂回" },
  delay,
  { header: "遅延", description: "10分遅れています。" },
  mixed,
]);
const boxes = banner.querySelectorAll("details.alert");
assert.equal(boxes.length, 2);
assert.deepEqual(boxes[0].children.map(node => [node.tag, node.text]), [
  ["summary", "遅れのご案内"],
  ["p", "A社は迂回"],
  ["p", "B社は迂回"],
  ["p", mixed.description],
]);
assert.deepEqual(boxes[1].children.map(node => node.text), ["運休のお知らせ", "一部運休しています"]);

renderAlertsBanner(banner, [touch]);
assert.equal(banner.hidden, true);
assert.equal(banner.querySelectorAll().length, 0);

renderAlertsBanner(banner, [touch, mixed]);
assert.equal(banner.hidden, false);
assert.equal(banner.querySelectorAll().length, 1);
assert.deepEqual(banner.children[1].children.map(node => node.text), ["遅れのご案内", mixed.description]);
const rebuilds = banner.rebuilds;
renderAlertsBanner(banner, [mixed]);
assert.equal(banner.hidden, false);
assert.equal(banner.rebuilds, rebuilds);
assert.equal(banner.children[1].children[0].text, "遅れのご案内");

renderAlertsBanner(banner, [{ ...touch, description: touch.description.slice(0, -1) }]);
assert.equal(banner.hidden, true);
renderAlertsBanner(banner, [{ ...touch, description: touch.description + "一部の路線は対象外です。" }]);
assert.equal(banner.hidden, false);

// 本文の空白は表示時だけ整え、配信された文言は残す。
function renderedBody(description) {
  const alert = { header: "運行のお知らせ", description };
  renderAlertsBanner(banner, [alert]);
  assert.equal(alert.description, description);
  return banner.children[1].children.find(node => node.tag === "p").text;
}

const live = "桜町バスターミナル　15時55分発　城西校北行きは、車両手配の為約、約30分程の遅れが発生します。"
  + "　".repeat(17) + "お忙しい中大変ご迷惑をお掛け致します。" + "　".repeat(4);
const displayed = renderedBody(live);
assert.doesNotMatch(displayed, /^\s|\s{2,}|\s$/);
assert.equal(displayed.replace(/\s/g, ""), live.replace(/\s/g, ""));
assert.ok(displayed.includes("します。 お忙しい"));

for (const separator of ["\n", "\r", "\r\n", "\u2028", "\u2029", "　\t\u00a0"]) {
  const raw = "一部運休です。" + separator + "再開は未定です。";
  const body = renderedBody(raw);
  assert.equal(body, "一部運休です。 再開は未定です。");
  assert.equal(body.replace(/\s/g, ""), raw.replace(/\s/g, ""));
}
const plain = "桜町　15時55分発 A線は通常運行です。";
assert.equal(renderedBody(plain), plain);
console.log("test-alertsbanner OK");
