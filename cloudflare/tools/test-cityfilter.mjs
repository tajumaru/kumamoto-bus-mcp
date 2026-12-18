import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { hasCityStop, inKumamotoCity } from "./kumamoto-city.mjs";

for (const [name, lat, lon, expected] of [
  ["桜町バスターミナル", 32.8002, 130.7035, true],
  ["植木三丁目", 32.8970, 130.6923, true],
  ["本渡バスセンター", 32.4540, 130.1941, false],
  ["上益城振興局前", 32.7083, 130.8038, false],
  ["宇土駅前", 32.6941, 130.6680, false],
]) {
  assert.equal(inKumamotoCity(lat, lon), expected, name);
}

const { trips, stops } = JSON.parse(await readFile(new URL("../public/data.json", import.meta.url), "utf8"));
const hondo = "本渡バスセンター", sakura = "桜町バスターミナル";
const includesStop = (trip, name) => trip.some(([i]) => stops[i].name === name);

const local = trips.find(trip => stops[trip[0][0]].name === hondo && stops[trip.at(-1)[0]].name === "松島");
assert.ok(local, "本渡バスセンター発・松島行き");
assert.equal(hasCityStop(local, stops), false);

// 市外発でも市内に停まれば対象。
const through = trips.find(trip => includesStop(trip, hondo) && stops[trip.at(-1)[0]].name === sakura);
assert.ok(through, "本渡バスセンター経由・桜町バスターミナル行き");
assert.equal(hasCityStop(through, stops), true);
