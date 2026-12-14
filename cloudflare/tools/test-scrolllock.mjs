// モーダル表示中の背景スクロール固定（lockBodyScroll / unlockBodyScroll）
// の固定テスト（本人の実機指摘 2026-12-08「これが出てるあいだ、後ろが
// スクロールできる」）。iOS Safari でも効くよう、開いた位置で body を
// position:fixed にして固定し、閉じる時に元のスクロール位置へ戻す。
// 地図だけを固定し、番号入力ではスクロールできることも確認する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const coreJs = await readFile(new URL("../public/js/core.js", import.meta.url), "utf8");
const simpleJs = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
const placesJs = await readFile(new URL("../public/js/places.js", import.meta.url), "utf8");

// --- 配線の固定（文字列） ---
{
  const open = simpleJs.slice(simpleJs.indexOf("function openFamilyModal"));
  assert.ok(open.slice(0, open.indexOf("\n}\n")).includes('openBottomView("create-view"'),
    "行き先を作る画面がページ切り替えになっていない");
  assert.ok(!open.slice(0, open.indexOf("\n}\n")).includes("lockBodyScroll();"),
    "行き先を作る画面（ページ）で背景を固定している");
  const panel = simpleJs.slice(simpleJs.indexOf("function openSimpleCodePanel"), simpleJs.indexOf("async function submitSimpleCode"));
  assert.doesNotMatch(panel, /lockBodyScroll\(/, "画面内の番号入力では背景を固定しない");
  const openMap = placesJs.slice(placesJs.indexOf("function openPlaceMapModal"));
  assert.ok(openMap.slice(0, openMap.indexOf("\n}\n")).includes("lockBodyScroll();"),
    "地図モーダルを開く時に背景を固定していない");
  const closeMap = placesJs.slice(placesJs.indexOf("function closePlaceMap"));
  assert.ok(closeMap.slice(0, closeMap.indexOf("\n}\n")).includes("unlockBodyScroll();"),
    "地図モーダルを閉じる時に背景の固定を解いていない");
  assert.ok(!placesJs.includes("document.body.style.overflow"),
    "地図モーダルに旧来の overflow 直書きが残っている");
}

// --- 実挙動の固定（core.js から切り出してスタブ DOM で回す） ---
function makeHarness(scrollY) {
  const style = {};
  const scrolled = [];
  const window = {
    scrollY,
    scrollTo(x, y) { scrolled.push([x, y]); },
  };
  const document = {
    body: { style },
    documentElement: { scrollTop: 0 },
  };
  const start = coreJs.indexOf("let bodyScrollLockCount");
  const endMarker = "\n}\n";
  const end = coreJs.indexOf(endMarker, coreJs.indexOf("function unlockBodyScroll")) + endMarker.length;
  assert.ok(start >= 0 && end > start, "スクロール固定の部品が core.js に無い");
  const factory = new Function("window", "document",
    coreJs.slice(start, end) + "\nreturn { lockBodyScroll, unlockBodyScroll };");
  return { ...factory(window, document), style, scrolled, window };
}

{
  const { lockBodyScroll, unlockBodyScroll, style, scrolled, window } = makeHarness(123);
  lockBodyScroll();
  assert.equal(style.position, "fixed", "開いた時に body を固定していない");
  assert.equal(style.top, "-123px", "開いた位置で固定していない");
  assert.equal(style.left, "0");
  assert.equal(style.right, "0");
  assert.equal(style.overflow, "hidden");

  // モーダルが重なっても、固定位置は最初のまま。1回解いただけでは戻らない。
  window.scrollY = 456;
  lockBodyScroll();
  assert.equal(style.top, "-123px", "重なった時に固定位置がずれている");
  unlockBodyScroll();
  assert.equal(style.position, "fixed", "まだ開いているモーダルがあるのに固定を解いている");
  assert.deepEqual(scrolled, [], "まだ開いているモーダルがあるのにスクロールを戻している");

  // 全部閉じたら固定を解き、元の位置へ戻る。
  unlockBodyScroll();
  assert.equal(style.position, "", "閉じた時に固定を解いていない");
  assert.equal(style.top, "");
  assert.equal(style.overflow, "");
  assert.deepEqual(scrolled, [[0, 123]], "閉じる時に元のスクロール位置へ戻っていない");

  // 余分に解いても何も起きない。
  unlockBodyScroll();
  assert.deepEqual(scrolled, [[0, 123]], "固定していないのにスクロールを戻している");
}

console.log("test-scrolllock: OK（背景の固定・元の位置への復帰・重なったモーダル）");
