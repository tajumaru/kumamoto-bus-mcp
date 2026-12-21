#!/usr/bin/env node
// screen_check.mjs — 画面を開いて、操作と検証をまとめて実行する自動テスト道具。
//
// 使い方: node screen_check.mjs <設定JSON>
//   設定JSON: { "url": "...", "out_dir": "...", "viewport": {"width":480,"height":860},
//               "steps": [ ... ] }
//   ステップ:
//     {"action":"wait","ms":1000}
//     {"action":"click","selector":"..."}        （timeout ミリ秒を指定可）
//     {"action":"key","key":"Space"}
//     {"action":"shot","name":"start"}           out_dir/<name>.png に保存
//     {"action":"eval","js":"..."}               戻り値を記録するだけ
//     {"action":"assert_text","selector":"...","contains":"..."}
//     {"action":"assert_visible","selector":"..."}
//     {"action":"assert_eval","js":"...","expect":<値>}
//   検証が1つでも失敗したら終了コード 1。report.md の先頭に
//   「結果: 合格」または「結果: 不合格（失敗N件）」を出す。

import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";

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

function sameValue(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

const configPath = process.argv[2];
if (!configPath) {
  console.error("使い方: node screen_check.mjs <設定JSON>");
  process.exit(2);
}
const config = JSON.parse(readFileSync(configPath, "utf8"));
const url = config.url;
// out_dir は設定JSONのあるフォルダからの相対で解釈する（絶対パスならそのまま）
const outDir = resolve(dirname(resolve(configPath)), config.out_dir || "out");
const viewport = config.viewport || { width: 480, height: 860 };
const steps = config.steps || [];
mkdirSync(outDir, { recursive: true });

const results = [];
let failCount = 0;

function record(idx, step, ok, detail) {
  results.push({ idx, action: step.action, ok, detail: detail || "" });
  if (!ok) failCount += 1;
  console.log(`${ok ? "ok  " : "FAIL"} #${idx} ${step.action} ${detail || ""}`);
}

let browser;
try {
  browser = await chromium.launch({
    executablePath: config.executable_path || findChromium(),
    args: ["--no-sandbox"],
  });
  const page = await browser.newPage({ viewport });
  if (config.clock_start) await page.clock.install({ time: new Date(config.clock_start) });
  // 外部のPRが操作中に開かないよう、初回表示前にアプリの「広告を出さない」を選ぶ。
  if (config.disable_bus_ads) {
    await page.addInitScript(origin => {
      if (location.origin === origin && window === window.top) {
        localStorage.setItem("kumamoto-bus-ads-off", "1");
      }
    }, new URL(url).origin);
  }
  if (config.mock_speech_recognition) {
    // アプリが読み込み時に保持する音声認識を差し替える。
    await page.addInitScript(() => {
      class FakeSpeechRecognition extends EventTarget {
        start() {
          const transcript = window.mockTranscript;
          this.timer = setTimeout(() => {
            const result = new Event("result");
            result.results = [[{ transcript }]];
            this.dispatchEvent(result);
            this.dispatchEvent(new Event("end"));
          }, 0);
        }
        abort() { clearTimeout(this.timer); }
        stop() { this.abort(); }
      }
      window.SpeechRecognition = window.webkitSpeechRecognition = FakeSpeechRecognition;
    });
  }
  if (config.mock_duty) {
    await page.route("**/api/duty", route => route.fulfill({ json: config.mock_duty }));
  }
  if (config.mock_push_key) {
    // initPush は鍵を受け取った直後に一度だけ登録を調べる。
    // 即時応答で初回の Service Worker 登録を追い越さないようにする。
    await page.route("**/api/push/key", async route => {
      const registered = await page.waitForFunction(async () => !!(await navigator.serviceWorker.getRegistration()),
        null, { timeout: 15000 }).catch(() => null);
      if (!registered) return route.abort();
      await route.fulfill({ json: { enabled: true, publicKey: "screen-test-only" } });
    });
  }
  await page.goto(url, { waitUntil: "load", timeout: 30000 });

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const timeout = step.timeout || 5000;
    try {
      switch (step.action) {
        case "wait":
          await page.waitForTimeout(step.ms || 1000);
          record(i, step, true, `${step.ms || 1000}ms`);
          break;
        case "click":
          await page.click(step.selector, { timeout });
          record(i, step, true, step.selector);
          break;
        case "key":
          await page.keyboard.press(step.key);
          record(i, step, true, step.key);
          break;
        case "shot": {
          const name = step.name || `shot${i}`;
          const file = join(outDir, `${name}.png`);
          await page.screenshot({ path: file });
          record(i, step, true, `${name}.png`);
          break;
        }
        case "eval": {
          const v = await page.evaluate(step.js);
          record(i, step, true, `=> ${JSON.stringify(v)}`);
          break;
        }
        case "assert_text": {
          const loc = page.locator(step.selector).first();
          await loc.waitFor({ state: "attached", timeout });
          const text = (await loc.textContent()) || "";
          const ok = text.includes(step.contains);
          record(i, step, ok, ok
            ? `"${step.contains}" を含む`
            : `含まない: 実際のテキスト="${text.trim().slice(0, 80)}"`);
          break;
        }
        case "assert_visible": {
          const loc = page.locator(step.selector).first();
          await loc.waitFor({ state: "attached", timeout });
          const vis = await loc.isVisible();
          record(i, step, vis, vis ? step.selector : `見えていない: ${step.selector}`);
          break;
        }
        case "assert_eval": {
          const v = await page.evaluate(step.js);
          const ok = sameValue(v, step.expect);
          record(i, step, ok, ok
            ? `=> ${JSON.stringify(v)}`
            : `期待 ${JSON.stringify(step.expect)} 実際 ${JSON.stringify(v)}`);
          break;
        }
        default:
          record(i, step, false, `未知の action: ${step.action}`);
      }
    } catch (e) {
      record(i, step, false, String(e.message || e).split("\n")[0].slice(0, 200));
    }
  }
} catch (e) {
  failCount += 1;
  results.push({ idx: "-", action: "setup", ok: false, detail: String(e.message || e).slice(0, 200) });
  console.error("FAIL setup", e.message || e);
} finally {
  if (browser) await browser.close().catch(() => {});
}

const passed = failCount === 0;
const lines = [];
lines.push(passed ? "結果: 合格" : `結果: 不合格（失敗${failCount}件）`);
lines.push("");
lines.push(`- URL: ${url}`);
lines.push(`- 実行日時: ${new Date().toISOString()}`);
lines.push(`- ステップ数: ${steps.length}`);
lines.push("");
lines.push("## ステップ結果");
lines.push("");
for (const r of results) {
  lines.push(`- ${r.ok ? "✅" : "❌"} #${r.idx} ${r.action}${r.detail ? ` — ${r.detail}` : ""}`);
}
lines.push("");
lines.push("## スクリーンショット");
lines.push("");
for (const r of results) {
  if (r.action === "shot" && r.ok) lines.push(`- ${r.detail}`);
}
writeFileSync(join(outDir, "report.md"), lines.join("\n") + "\n");
console.log(passed ? "結果: 合格" : `結果: 不合格（失敗${failCount}件）`);
process.exit(passed ? 0 : 1);
