// 後追い読み込みの開始遅らせ（scheduleRestLoad）をブラウザなしで検証する。
// 下限までは始めない／上限までには始める／アイドルが早くても下限は守る／
// 表示が移っていたら読み始めない／二重に始めない、を時計を偽装して確かめる。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
const html = pageHtml + "\n" + scriptParts.join("\n");
const source = html.slice(html.indexOf("const restLoadMinDelayMs"), html.indexOf("function loadFullTimetable()"));

// 配線：通常モードとかんたんモードの両方が予約経由で後追いを始める。
assert.equal((html.match(/scheduleRestLoad\(beginRest/g) ?? []).length, 2,
  "後追いの予約は通常・かんたんの両表示に入っている");

// 配線：バス停を開くと自動で「いつものバス停」に記録され、ホームの
// カードと RT のキー収集が全便分を即読みしていたのが裏読み込みの
// 本体だった。カードは先行分＋予約した後追いに、キー収集は先行分
// だけに切り替わっていることを確かめる。
const homeJs = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
for (const fname of ["appendStopCard", "appendLineCard"]) {
  const part = homeJs.slice(homeJs.indexOf(`function ${fname}`), homeJs.indexOf("\nfunction ", homeJs.indexOf(`function ${fname}`) + 10));
  const pendingLine = part.split("\n").find(l => l.includes("const pending"));
  assert.ok(pendingLine?.includes("ensureStopDeparturesFirst("), `${fname} は先行分で描く`);
  const stripped = part.replace(/ensureStopDeparturesFirst\(/g, "");
  assert.ok(stripped.indexOf("ensureStopDepartures(") > stripped.indexOf("scheduleRestLoad("),
    `${fname} の全便分は予約した後追いの中だけにある`);
}
const realtimeJs = await readFile(new URL("../public/js/realtime.js", import.meta.url), "utf8");
const collectPart = realtimeJs.slice(realtimeJs.indexOf("const collect"), realtimeJs.indexOf("if (!selection"));
assert.ok(collectPart.includes("ensureStopDeparturesFirst("), "キー収集は先行分だけを見る");
assert.ok(!collectPart.replace(/ensureStopDeparturesFirst\(/g, "").includes("ensureStopDepartures("),
  "キー収集は全便分を即読みしない");

function makeHarness(withIdle) {
  let now = 0;
  const timers = [];
  const fakeSetTimeout = (fn, ms) => { timers.push({ fn, due: now + ms }); return timers.length; };
  const window = {};
  let idleCallback = null;
  if (withIdle) window.requestIdleCallback = (fn) => { idleCallback = fn; return 1; };
  const { scheduleRestLoad } = new Function("window", "setTimeout", "Date",
    `${source}\nreturn { scheduleRestLoad };`)(window, fakeSetTimeout, { now: () => now });
  const advance = (ms) => {
    now += ms;
    for (;;) {
      const due = timers.filter(t => t.due <= now).sort((a, b) => a.due - b.due);
      if (!due.length) break;
      for (const t of due) { timers.splice(timers.indexOf(t), 1); t.fn(); }
    }
  };
  return {
    scheduleRestLoad, advance,
    fireIdle() { idleCallback?.(); },
  };
}

// 1. アイドルAPIなし：下限（2.5秒）でも上限（4秒）でもない間は始めず、上限で始める。
{
  const h = makeHarness(false);
  let ran = 0;
  h.scheduleRestLoad(() => { ran++; }, () => true);
  h.advance(2499);
  assert.equal(ran, 0, "下限までは始めない");
  h.advance(1500); // 3.999秒
  assert.equal(ran, 0, "上限までは（アイドルなしでは）始めない");
  h.advance(1); // 4秒
  assert.equal(ran, 1, "上限で始める");
}

// 2. アイドルが早く来ても下限までは待つ。
{
  const h = makeHarness(true);
  let ran = 0;
  h.scheduleRestLoad(() => { ran++; }, () => true);
  h.advance(500);
  h.fireIdle();
  assert.equal(ran, 0, "アイドルが早くても下限までは始めない");
  h.advance(2000); // 2.5秒
  assert.equal(ran, 1, "下限を過ぎたらアイドル側の予約で始める");
}

// 3. アイドルと上限タイマーの両方が来ても二重に始めない。
{
  const h = makeHarness(true);
  let ran = 0;
  h.scheduleRestLoad(() => { ran++; }, () => true);
  h.advance(3000);
  h.fireIdle();
  assert.equal(ran, 1, "下限後のアイドルで始める");
  h.advance(10000);
  assert.equal(ran, 1, "二重に始めない");
}

// 4. 開始時点で表示が移っていたら読み始めない。
{
  const h = makeHarness(false);
  let ran = 0;
  h.scheduleRestLoad(() => { ran++; }, () => false);
  h.advance(10000);
  assert.equal(ran, 0, "別のバス停に移っていたら後追いはしない");
}

console.log("test-restdefer: OK（下限・上限・アイドル・鮮度・一回だけ）");
