import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../public/js/core.js", import.meta.url), "utf8");

function coreFunction(name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
}

const { encryptHomePlace, decryptHomePlace } = new Function("crypto", [
  ...["validateSimpleHomeStop", "validateHomePlace", "encryptHomePlace", "decryptHomePlace"].map(coreFunction),
  "return { encryptHomePlace, decryptHomePlace };",
].join("\n"))(webcrypto);

const keyOptions = { name: "AES-GCM", length: 256 };
const key = await webcrypto.subtle.generateKey(keyOptions, false, ["encrypt", "decrypt"]);
const otherKey = await webcrypto.subtle.generateKey(keyOptions, false, ["encrypt", "decrypt"]);
const home = { name: "自宅", lat: 32.8, lon: 130.7 };
const first = await encryptHomePlace(key, { ...home, name: " 自宅 ", ignored: "extra" });
const second = await encryptHomePlace(key, home);
assert.deepEqual(Object.keys(first).sort(), ["data", "iv"]);
assert.equal(Buffer.from(first.iv, "base64").length, 12);
assert.notEqual(first.iv, second.iv);
assert.notEqual(first.data, second.data);
assert.deepEqual(await decryptHomePlace(key, first), home);
assert.equal(await decryptHomePlace(otherKey, first), null);

const altered = Buffer.from(first.data, "base64");
altered[0] ^= 1;
assert.equal(await decryptHomePlace(key, { ...first, data: altered.toString("base64") }), null);
for (const malformed of [null, {}, { ...first, iv: "AA==" }, { ...first, data: "?" }]) {
  assert.equal(await decryptHomePlace(key, malformed), null);
}
for (const invalid of [
  { name: "" }, { name: 10 }, { name: "家".repeat(61) }, { lat: null },
  { lon: "130" }, { lat: NaN }, { lon: Infinity }, { lat: 91 }, { lon: -181 },
]) {
  assert.equal(await encryptHomePlace(key, { ...home, ...invalid }), null);
}
const effectiveHomePlace = new Function("loadHomePlace", "loadSimpleHomeStop",
  coreFunction("effectiveHomePlace") + "\nreturn effectiveHomePlace;");
const homeStop = { name: "バス停", lat: 32.9, lon: 130.8 };
assert.equal(await effectiveHomePlace(async () => home, () => homeStop)(), home);
assert.equal(await effectiveHomePlace(async () => null, () => homeStop)(), homeStop);
assert.equal(await effectiveHomePlace(async () => null, () => null)(), null);
console.log("home place encryption and fallback passed");
