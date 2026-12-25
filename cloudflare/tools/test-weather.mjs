import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker, { parseWeatherForecast } from "../src/worker.js";

const evening = [
  {
    publishingOffice: "熊本地方気象台",
    reportDatetime: "2026-12-09T17:00:00+09:00",
    timeSeries: [{
      timeDefines: ["2026-12-09T17:00:00+09:00", "2026-12-10T00:00:00+09:00", "2026-12-11T00:00:00+09:00"],
      areas: [
        { area: { name: "阿蘇地方", code: "430020" }, weatherCodes: ["100", "100", "100"] },
        { area: { name: "熊本地方", code: "430010" }, weatherCodes: ["200", "212", "200"] },
      ],
    }],
  },
];
const morning = structuredClone(evening);
morning[0].reportDatetime = "2026-12-10T05:00:00+09:00";
morning[0].timeSeries[0].timeDefines = ["2026-12-10T05:00:00+09:00", "2026-12-11T00:00:00+09:00"];
morning[0].timeSeries[0].areas = [
  { area: { name: "熊本地方", code: "430010" }, weatherCodes: ["110", "300"] },
];

const beforeMidnight = Date.parse("2026-12-09T23:59:59+09:00");
const afterMidnight = Date.parse("2026-12-10T00:00:00+09:00");
assert.deepEqual(parseWeatherForecast(evening, beforeMidnight), {
  date: "2026-12-09", weatherCode: "200", tomorrowCode: "212", pop: null, reportDatetime: evening[0].reportDatetime, office: "熊本地方気象台",
});
assert.deepEqual(parseWeatherForecast(evening, Date.parse("2026-12-10T02:00:00+09:00")), {
  date: "2026-12-10", weatherCode: "212", tomorrowCode: "200", pop: null, reportDatetime: evening[0].reportDatetime, office: "熊本地方気象台",
});
assert.equal(parseWeatherForecast(morning, Date.parse("2026-12-10T08:00:00+09:00"))?.weatherCode, "110");
const utcMorning = structuredClone(morning);
utcMorning[0].timeSeries[0].timeDefines[0] = "2026-12-09T20:00:00Z";
assert.equal(parseWeatherForecast(utcMorning, afterMidnight)?.weatherCode, "110");
assert.equal(parseWeatherForecast(evening, Date.parse("2026-12-12T00:00:00+09:00")), null);
assert.equal(parseWeatherForecast({}, beforeMidnight), null);
const missingArea = structuredClone(evening);
missingArea[0].timeSeries[0].areas.pop();
assert.equal(parseWeatherForecast(missingArea, beforeMidnight), null);
const broken = structuredClone(evening);
broken[0].timeSeries[0].timeDefines[0] = "不正な日時";
assert.equal(parseWeatherForecast(broken, beforeMidnight), null);

const rainy = structuredClone(morning);
const rain = {
  timeDefines: ["2026-12-09T15:00:00Z", "2026-12-10T06:00:00+09:00", "2026-12-10T12:00:00+09:00", "2026-12-10T15:00:00Z"],
  areas: [
    { area: { code: "430020" }, pops: ["100", "100", "100", "100"] },
    { area: { code: "430010" }, pops: ["40", "90x", "10", "80"] },
  ],
};
rainy[0].timeSeries.push(rain);
assert.equal(parseWeatherForecast(rainy, afterMidnight).pop, 40);
assert.equal(parseWeatherForecast(rainy, afterMidnight + 86400000).tomorrowCode, null);
rainy[0].timeSeries[0].areas[0].weatherCodes[1] = "bad";
assert.equal(parseWeatherForecast(rainy, afterMidnight).tomorrowCode, null);
assert.equal(parseWeatherForecast(rainy, afterMidnight + 86400000), null);
rain.areas[1].pops = ["0", "", "101", "80"];
assert.equal(parseWeatherForecast(rainy, afterMidnight).pop, 0);
rain.areas[1].pops.pop();
for (const malformed of [rain, {}, { areas: {}, timeDefines: [] }, null]) {
  rainy[0].timeSeries[1] = malformed;
  assert.equal(parseWeatherForecast(rainy, afterMidnight).pop, null);
}

const originalFetch = globalThis.fetch;
const originalNow = Date.now;
const originalCaches = Object.getOwnPropertyDescriptor(globalThis, "caches");
const cache = new Map();
const request = new Request("https://example.com/api/weather");
try {
  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    value: { default: {
      match: async key => cache.get(key.url)?.clone(),
      put: async (key, response) => { cache.set(key.url, response); },
    } },
  });
  Date.now = () => beforeMidnight;
  let fetchCount = 0;
  globalThis.fetch = async url => {
    assert.equal(url, "https://www.jma.go.jp/bosai/forecast/data/forecast/430000.json");
    fetchCount += 1;
    return Response.json(evening);
  };
  const ok = await worker.fetch(request, {});
  assert.equal(ok.status, 200);
  assert.ok(cache.has("https://weather.internal/api/weather/v2/20261209"));
  assert.equal(ok.headers.get("Cache-Control"), "public, max-age=1800");
  assert.deepEqual(await ok.json(), { ...parseWeatherForecast(evening, beforeMidnight), fetchedAt: beforeMidnight });
  assert.equal((await (await worker.fetch(request, {})).json()).weatherCode, "200");
  assert.equal(fetchCount, 1);
  Date.now = () => afterMidnight;
  assert.equal((await (await worker.fetch(request, {})).json()).weatherCode, "212");
  assert.equal(fetchCount, 2);

  cache.clear();
  for (const fetcher of [
    async () => { throw new Error("network down"); },
    async () => new Response(null, { status: 503 }),
    async () => new Response("{"),
    async () => Response.json(broken),
  ]) {
    globalThis.fetch = fetcher;
    const fail = await worker.fetch(request, {});
    assert.equal(fail.status, 200);
    assert.equal(fail.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await fail.json(), { weatherCode: null });
    assert.equal(cache.size, 0);
  }
  const methodNotAllowed = await worker.fetch(new Request(request, { method: "POST" }), {});
  assert.equal(methodNotAllowed.status, 405);
  assert.equal(methodNotAllowed.headers.get("Allow"), "GET");
} finally {
  globalThis.fetch = originalFetch;
  Date.now = originalNow;
  if (originalCaches) Object.defineProperty(globalThis, "caches", originalCaches);
  else delete globalThis.caches;
}

const home = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
function sliceFunction(name) {
  const start = home.indexOf(`function ${name}(`);
  assert.ok(start >= 0);
  return home.slice(start, home.indexOf("\n}\n", start) + 3);
}
const weatherMarksFor = new Function(`${sliceFunction("weatherMarksFor")}\nreturn weatherMarksFor;`)();
for (const [code, expected] of [
  ["200", "☁️"], ["212", "☁️→☔"], ["100", "☀️"], ["300", "☔"], ["400", "❄️"], ["110", "☀️→☁️"],
  ["111", "☀️→☁️"], ["113", "☀️→☔"], ["211", "☁️→☀️"], ["213", "☁️→☔"], ["223", "☁️"], ["424", "❄️"],
  ["101", "☀️"], ["202", "☁️"], ["303", "☔"], ["999", null], ["2x0", null], [null, null],
]) {
  assert.equal(weatherMarksFor(code), expected, String(code));
}

const renderWeather = new Function("$", "getJson", "simpleMode", "weatherMarksFor",
  `async ${sliceFunction("loadWeather")}\nreturn loadWeather();`);
for (const simpleMode of [false, true]) {
  const line = {
    firstElementChild: {},
    setAttribute(name, value) { this[name] = value; },
  };
  const render = data => renderWeather(() => line, async () => data, simpleMode, weatherMarksFor);
  await render({ weatherCode: "100", pop: 10, tomorrowCode: "300" });
  assert.equal(line.hidden, false);
  assert.equal(line.firstElementChild.textContent, "☀️ 降水確率10% 明日☔");
  assert.equal(line["aria-label"], "今日の天気 ☀️、降水確率10%、明日の天気 ☔（気象庁）");
  await render({ weatherCode: "100", pop: 0 });
  assert.equal(line.firstElementChild.textContent, "☀️ 降水確率0%");
  await render({ weatherCode: "100", pop: null, tomorrowCode: "300" });
  assert.equal(line["aria-label"], "今日の天気 ☀️、明日の天気 ☔（気象庁）");
  await render({ weatherCode: "999", pop: 10, tomorrowCode: "300" });
  assert.equal(line.hidden, true);
  assert.equal(line.firstElementChild.textContent, "");
}

const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
assert.match(html, /<div class="temp-row">\s*<a id="weather-line"[^>]*\shidden>[\s\S]*?<\/a>\s*<p id="temp-line"[^>]*\shidden><\/p>\s*<button type="button" id="header-duty" hidden><\/button>\s*<\/div>/);
assert.ok(html.indexOf('id="weather-line"') < html.indexOf('id="home-view"'));
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
assert.match(css, /\.temp-row > \* \{[^}]*flex: 0 1 300px;[^}]*min-height: 1lh;/);
assert.match(css, /#weather-line\[hidden\], body:not\(\.simple-mode\) \.temp-line\[hidden\] \{ display: block !important; visibility: hidden; \}/);
assert.match(css, /body\.simple-mode \.temp-line \{ display: none; \}/);
assert.match(home, /getJson\("\/api\/weather"/);
const simple = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
assert.doesNotMatch(simple, /weather-line/);

console.log("test-weather: OK");
