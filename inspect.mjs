import { chromium } from '/home/hatch/workspace/tools/n8n/node_modules/playwright-core/index.mjs';
const browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
await page.goto('http://localhost:8932/', { waitUntil: 'load', timeout: 30000 });
await page.waitForTimeout(5000);
await page.locator('#bottom-favorites').click();
await page.waitForTimeout(800);
const info = await page.evaluate(() => {
  const led = document.querySelector('.led');
  const r = led.getBoundingClientRect();
  const cs = getComputedStyle(led);
  let chain = [];
  let el = led;
  while (el && el !== document.body) { chain.push(el.tagName + '.' + (el.className?.baseVal !== undefined ? '' : el.className)); el = el.parentElement; }
  return { rect: { top: r.top, height: r.height }, display: cs.display, visibility: cs.visibility, position: cs.position, parentChain: chain, scrollY: window.scrollY, bodyClass: document.body.className };
});
console.log(JSON.stringify(info, null, 1));
await browser.close();
