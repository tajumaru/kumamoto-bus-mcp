#!/usr/bin/env node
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
  await page.addInitScript(() => localStorage.setItem("kumamoto-bus-ads-off", "1"));
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#stop-query:enabled", { timeout: 45000 });
  for (const id of ["#data-update-close", "#guide-close", "#install-guide-close"]) {
    if (await page.isVisible(id)) await page.click(id);
  }
  await probe("Home", {
    "main > section#stop-search-section": panel,
    "#stop-search-section h2.search-heading": heading,
    "#stop-form .bar": bar,
    "#stop-query": "min-height font-size color",
    "#stop-form .bar-go": button,
    "button#geo-button": "min-height",
    ".route-group:has(#place-form)": padding,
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
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const actual = await collect(page);
  if (process.argv.includes("--update")) {
    writeFileSync(snapshot, JSON.stringify(actual, null, 2) + "\n");
    console.log(`CSS probes updated (${Object.keys(actual).length})`);
  } else {
    compare(JSON.parse(readFileSync(snapshot, "utf8")), actual);
  }
} finally {
  worker?.kill();
  await browser?.close();
}
