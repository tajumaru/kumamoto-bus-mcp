// 地図ピンの幅・高さが配置の基準になる pinSize と一致することを確認する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
const places = await readFile(new URL("../public/js/places.js", import.meta.url), "utf8");
const sizes = places.match(/\bpinSize\s*=\s*isPirateStatue\s*\?\s*(\d+)\s*:\s*(\d+)\s*;/);
assert.ok(sizes, "places.js の pinSize の定義が見つからない");

function checkPinSize(className, size) {
  const rule = css.match(new RegExp("\\." + className + "\\s*\\{([^}]*)\\}"));
  assert.ok(rule, "." + className + " の定義が見つからない");
  for (const property of ["width", "height"]) {
    const value = rule[1].match(new RegExp("(?:^|;)\\s*" + property + "\\s*:\\s*([^;]+)"));
    const label = "." + className + " の " + property;
    assert.ok(value, label + " が見つからない");
    assert.equal(value[1].trim(), size + "px", label + " が places.js の pinSize と一致しない");
  }
}

checkPinSize("map-pin-pirate", sizes[1]);
checkPinSize("map-poi-pin", sizes[2]);

console.log("test-map-pin-size: OK");
