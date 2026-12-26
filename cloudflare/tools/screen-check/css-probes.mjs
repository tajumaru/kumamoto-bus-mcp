#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { openSync, closeSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { pathToFileURL, fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

// playwright-core はこの環境のものを使う前提（README の「前提」参照）。
// ~/workspace/tools/n8n/node_modules/playwright-core を優先し、無ければ
// 通常のモジュール解決（node_modules）に任せる。
async function loadChromium() {
  const pinned = join(homedir(), "workspace/tools/n8n/node_modules/playwright-core/index.mjs");
  if (existsSync(pinned)) {
    return (await import(pathToFileURL(pinned).href)).chromium;
  }
  return (await import("playwright-core")).chromium;
}
const chromium = await loadChromium();

function findChromium() {
  const pinned = join(homedir(), ".cache/ms-playwright/chromium-1248/chrome-linux64/chrome");
  if (existsSync(pinned)) return pinned;
  const base = join(homedir(), ".cache/ms-playwright");
  if (existsSync(base)) {
    const dirs = readdirSync(base).filter((d) => d.startsWith("chromium-")).sort().reverse();
    for (const d of dirs) {
      const p = join(base, d, "chrome-linux64/chrome");
      if (existsSync(p)) return p;
    }
  }
  return undefined; // playwright の既定解決に任せる
}

const port = process.env.CAPTURE_WORKER_PORT ?? "8787";
const origin = `http://127.0.0.1:${port}`;
const snapshot = new URL("css-probes.snapshot.json", import.meta.url);

async function ready() {
  try {
    const response = await fetch(origin + "/api/diag", { signal: AbortSignal.timeout(8000) });
    const diag = await response.json();
    return response.ok && diag.trips > 0 && diag.lastError === null;
  } catch {
    return false;
  }
}

const padding = "padding-top padding-right padding-bottom padding-left";
const panel = padding + " margin-bottom background-color border-radius";
const button = "min-height padding-top padding-left border-radius background-color color font-size font-weight";
const heading = "font-size font-weight color margin-bottom";
const row = "display gap";
const bar = padding + " background-color border-top-width border-top-color border-radius";

async function openHome(page) {
  await page.addInitScript(() => localStorage.setItem("kumamoto-bus-ads-off", "1"));
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#stop-query:enabled", { timeout: 45000 });
  for (const id of ["#data-update-close", "#guide-close", "#install-guide-close"]) {
    if (await page.isVisible(id)) await page.click(id);
  }
}

async function checkBars(page) {
  const failures = [];
  for (const width of [375, 380, 381, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const bars = await page.evaluate(() => [
      ["#stop-form", "#stop-search-section"],
      ["#place-form", "section"],
    ].map(([selector, panel]) => {
      const form = document.querySelector(selector);
      const { left, right, width } = form.querySelector(".bar").getBoundingClientRect();
      const frame = form.closest(panel).getBoundingClientRect();
      return { selector, left, right, width, frameLeft: frame.left, frameRight: frame.right };
    }));
    const details = width + "px " + JSON.stringify(bars);
    for (const bar of bars) {
      if (!(bar.width > 0 && bar.left - bar.frameLeft > 1 && bar.frameRight - bar.right > 1)) {
        failures.push("検索バー左右の余白がありません: " + details);
      }
    }
    if (Math.abs(bars[0].width - bars[1].width) > 1) failures.push("検索バーの外幅が不一致: " + details);
  }
  if (failures.length) throw new Error(failures.join("\n"));
  console.log("Search bars OK (4 widths)");
}

async function checkNotice(page) {
  const stopName = "中島小学校入口（上益城）";
  const stopId = "kumabus:100054_9";
  const message = "運行情報：工事のため停車しません（9:00～17:00）";
  await page.fill("#stop-query", "中島小学校入口");
  await page.locator("#stop-results button").filter({ hasText: stopName }).first().click();
  await page.waitForSelector("#departures");
  await page.waitForFunction(() => typeof updateStopNotices === "function" && stopRoutes?.length && routeMap?.length);
  async function check(label, selected, visible) {
    // 実際の運行情報の更新が割り込まないよう、投入から描画結果の取得まで同期実行する。
    const actual = await page.evaluate(value => {
      updateStopNotices([{
        description: "令和8年12月21日9：00～17：00。中島小学校入口バス停のみ、工事期間中停車いたしません。",
        routes: ["kumabus:1_1313_2", "kumabus:1_1314_1", "kumabus:1_1515_2", "kumabus:1_1516_1"],
      }]);
      selection = value;
      renderDepartures();
      const notice = document.querySelector("#stop-notice");
      return {
        hidden: notice.hidden,
        visible: notice.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
          notice.offsetWidth > 0 && notice.offsetHeight > 0,
        text: notice.innerText,
      };
    }, selected);
    assert.deepEqual(actual, { hidden: !visible, visible, text: visible ? message : "" }, label);
  }
  await check("名前", { stopName }, true);
  await check("同名の対象外", { stopName: "中島小学校入口（熊本）" }, false);
  await check("ID", { stopId }, true);
  const platforms = { ids: ["sankobus:104789_1", stopId] };
  await check("複数乗場", platforms, true);
  await page.clock.setFixedTime(new Date("2026-12-21T17:00:00+09:00"));
  await check("終了直後", platforms, false);
  console.log("Stop notice OK (5 cases)");
}

async function collect(page) {
  const actual = {};
  async function probe(screen, selectors) {
    const values = await page.evaluate(({ screen, selectors }) => {
      const result = {};
      for (const [selector, properties] of Object.entries(selectors)) {
        const id = `${screen} / ${selector}`;
        const element = document.querySelector(selector);
        if (!element) throw new Error("要素が見つかりません: " + id);
        const style = getComputedStyle(element);
        result[id] = Object.fromEntries(properties.split(" ").map(p => [p, style.getPropertyValue(p)]));
      }
      return result;
    }, { screen, selectors });
    Object.assign(actual, values);
  }

  // 01・24 と同じ昼の時刻で、終バス後にも発車一覧から詳細を開けるようにする。
  await page.clock.install({ time: new Date("2027-03-31T12:00:00+09:00") });
  await openHome(page);
  await probe("Home", {
    "main > section#stop-search-section": panel,
    "#stop-search-section h2.search-heading": heading,
    "#stop-form .bar": bar,
    "#stop-query": "min-height font-size color",
    "#stop-form .bar-go": button,
    "button#geo-button": "min-height",
    ".route-group:has(#place-form)": padding + " border-top-width box-shadow",
    "#bottom-bar": bar + " display gap",
    "#bottom-home": button,
    "#bottom-favorites": "min-height color font-size",
  });

  await page.click("#time-day-tomorrow");
  await page.waitForSelector('#time-day-tomorrow[aria-pressed="true"]');
  await probe("Route", {
    ".route-head h2.search-heading": heading,
    ".route-group:has(#route-time)": "margin-bottom background-color border-radius",
    "#place-form .bar": bar,
    "#place-form .bar-go": button,
    "#place-map-pick": row + " min-height",
    "#route-time": padding + " background-color",
    "#route-time .seg": row + " background-color border-radius",
    '#route-time .seg button#time-day-tomorrow[aria-pressed="true"]': button,
    "#time-day-today": button,
    "#arrive-by-time": "min-height font-size border-radius",
  });

  await page.click("#bottom-favorites");
  await page.waitForSelector("#my-route-add");
  await probe("Favorites", {
    "#favorites-view": padding + " background-color",
    ".my-route-heading": row,
    "#favorites-title": heading,
    ".my-route-intro": "font-size color margin-bottom",
    "#my-route-add": button,
  });

  await page.click("#bottom-home");
  await page.fill("#stop-query", "水道町");
  await page.locator("#stop-results button").filter({ hasText: /^水道町$/ }).first().click();
  const card = page.locator("#buses article.bus.clickable:has(.go)").first();
  await card.waitFor();
  await probe("Detail", { "#buses article.bus.clickable .go": "color font-weight" });
  await card.click();
  // 現在地・乗降地点の色は便や時刻で変わるので通常の丸だけを見る。
  const dot = '#details .route-list li:not(.now,.boarding,.alight-target) .tl-dot';
  await page.waitForSelector(dot);
  await probe("Detail", {
    "#details": panel,
    "#details .stop-head": row,
    "#detail-title": heading,
    "#detail-icons": row,
    "#route-list": "padding-left margin-top",
    [dot]: "background-color border-top-width border-top-style border-top-color border-radius",
  });

  await page.click("#bottom-settings-button");
  await page.waitForSelector("#settings-simple");
  await probe("Settings", {
    "#settings-title": heading,
    "#settings-view section:has(#settings-display-title)": panel,
    "#settings-display-title": heading,
    "#settings-view .display-tiles": row,
    ".display-tiles button#settings-simple": button,
    "#settings-simple .display-state": "font-size color",
    "#settings-home-edit": button,
  });

  await page.click("#settings-simple");
  await page.waitForSelector("#simple-home");
  await probe("Simple", {
    "#simple-home": panel,
    "#simple-home .simple-card:has(#simple-form)": panel,
    "#simple-form": row,
    "#simple-query": "min-height font-size border-radius",
    "#simple-form .simple-search-btn": button,
  });
  return actual;
}

function compare(expected, actual) {
  let differences = 0;
  for (const id of Object.keys({ ...expected, ...actual })) {
    for (const property of Object.keys({ ...expected[id], ...actual[id] })) {
      const before = expected[id]?.[property];
      const after = actual[id]?.[property];
      if (before !== after) {
        console.error(`${id} / ${property}: ${before ?? "∅"} → ${after ?? "∅"}`);
        differences++;
      }
    }
  }
  if (differences) process.exitCode = 1;
  else console.log(`CSS probes OK (${Object.keys(actual).length})`);
}

let worker, browser;
try {
  if (!await ready()) {
    const out = new URL("busdoko/out/", import.meta.url);
    mkdirSync(out, { recursive: true });
    const log = openSync(new URL("css-worker.log", out), "w");
    try {
      const harness = fileURLToPath(new URL("run-worker.mjs", import.meta.url));
      worker = spawn(process.execPath, [harness], { stdio: ["ignore", log, log] });
    } finally {
      closeSync(log);
    }
    const deadline = Date.now() + 150000;
    while (!await ready()) {
      if (worker.exitCode !== null || worker.signalCode) throw new Error("Worker の起動に失敗しました（busdoko/out/css-worker.log 参照）");
      if (Date.now() >= deadline) throw new Error("Worker の準備が時間内に終わりませんでした");
      await sleep(1000);
    }
  }
  browser = await chromium.launch({ executablePath: findChromium(), args: ["--no-sandbox"] });
  const checks = [["--notice", checkNotice], ["--bars", checkBars]];
  const focused = checks.filter(([flag]) => process.argv.includes(flag));
  if (!focused.length) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const actual = await collect(page);
    if (process.argv.includes("--update")) {
      writeFileSync(snapshot, JSON.stringify(actual, null, 2) + "\n");
      console.log(`CSS probes updated (${Object.keys(actual).length})`);
    } else {
      compare(JSON.parse(readFileSync(snapshot, "utf8")), actual);
    }
  }
  for (const [, check] of focused.length ? focused : checks) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.clock.setFixedTime(new Date("2026-12-21T16:59:00+09:00"));
    await openHome(page);
    await check(page);
    await page.close();
  }
} finally {
  worker?.kill();
  await browser?.close();
}
