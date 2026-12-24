import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const home = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
const start = home.indexOf("function tempLineLocation(");
const stop = home.indexOf("// ===== 期間限定のイベントポップ =====", start);
assert.ok(start >= 0 && stop > start);

const setup = new Function("$", "fetch", "lastPosition", `
  let simpleMode = false;
  let visible = true;
  function homeVisible() { return visible && !simpleMode; }
  ${home.slice(start, stop)}
  return {
    tempLineText, paintTempLine,
    setSimpleMode(value) { simpleMode = value; },
    setVisible(value) { visible = value; },
  };
`);

const date = "2026-12-13";
const forecast = {
  current: { time: `${date}T00:15`, temperature_2m: 14.5 },
  hourly: {
    time: ["2026-12-12T07:00", `${date}T07:00`, `${date}T19:00`, "2026-12-14T19:00"],
    temperature_2m: [99, 7.49, -2.6, 99],
  },
};
const { tempLineText } = setup();
assert.equal(tempLineText(forecast, "熊本市"), "いま 15℃　朝 7℃　夜 -3℃　（熊本市）");
assert.equal(tempLineText({ ...forecast, current: { temperature_2m: null } }, "熊本市"), "");
for (const [temperatures, expected] of [
  [[99, null, -2.6, 99], "いま 15℃　夜 -3℃　（熊本市）"],
  [[99, 7.49], "いま 15℃　朝 7℃　（熊本市）"],
  [[], "いま 15℃　（熊本市）"],
]) {
  const hourly = { ...forecast.hourly, temperature_2m: temperatures };
  assert.equal(tempLineText({ ...forecast, hourly }, "熊本市"), expected);
}

function fixture(position, fetch) {
  const box = { hidden: true, textContent: "" };
  const app = setup(id => {
    assert.equal(id, "temp-line");
    return box;
  }, fetch, position);
  return { box, ...app };
}

for (const [position, latitude, longitude, label] of [
  [null, "32.8", "130.7", "熊本市"],
  [{ lat: 33.156789, lon: 131.234567, at: 123 }, "33.2", "131.2", "現在地付近"],
]) {
  let calls = 0;
  const { box, paintTempLine, setSimpleMode, setVisible } = fixture(position, async (url, options) => {
    calls++;
    assert.equal(options.referrerPolicy, "no-referrer");
    const request = new URL(url);
    assert.equal(request.origin + request.pathname, "https://api.open-meteo.com/v1/forecast");
    assert.deepEqual(Object.fromEntries(request.searchParams), {
      latitude, longitude,
      hourly: "temperature_2m",
      current: "temperature_2m",
      timezone: "Asia/Tokyo",
      forecast_days: "2",
    });
    return { ok: true, json: async () => forecast };
  });
  setSimpleMode(true);
  await paintTempLine();
  assert.equal(calls, 0);
  assert.equal(box.hidden, true);
  setSimpleMode(false);
  setVisible(false);
  await paintTempLine();
  assert.equal(calls, 0);
  setVisible(true);
  const pending = paintTempLine();
  setSimpleMode(true);
  await pending;
  assert.equal(box.hidden, true);
  setSimpleMode(false);
  await paintTempLine();
  assert.equal(box.hidden, false);
  assert.equal(box.textContent, `いま 15℃　朝 7℃　夜 -3℃　（${label}）`);
  assert.equal(calls, 1);
}

for (const fetch of [
  async () => ({ ok: false }),
  async () => { throw new Error("offline"); },
  async () => ({ ok: true, json: async () => { throw new SyntaxError("invalid JSON"); } }),
]) {
  let calls = 0;
  const { box, paintTempLine } = fixture(null, (...args) => {
    calls++;
    return fetch(...args);
  });
  await paintTempLine();
  await paintTempLine();
  assert.equal(calls, 1);
  assert.deepEqual(box, { hidden: true, textContent: "" });
}

console.log("test-temp-line: ok");
