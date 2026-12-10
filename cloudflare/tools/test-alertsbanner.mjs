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
const element = tag => makeNode(tag);
const renderAlertsBanner = new Function(
  "element", "selection", "data",
  `${relFn}\n${bannerSrc}\nreturn renderAlertsBanner;`,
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

// 同見出しでも、本文が別なら開閉状態は独立して復元する。
const sameHeader = [
  { header: "運休", description: "A線は運休" },
  { header: "運休", description: "B線は運休" },
];
renderAlertsBanner(banner, sameHeader);
banner.children[1].open = true;
renderAlertsBanner(banner, [sameHeader[1], sameHeader[0]]);
assert.equal(banner.children[1].open, false, "閉じていた別本文の項目は閉じたまま");
assert.equal(banner.children[2].open, true, "並び順が変わっても同じ本文の項目だけ開く");

console.log("test-alertsbanner: ok");
