import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { sliceFunction } from "./source-slice.mjs";

const core = await readFile(new URL("../public/js/core.js", import.meta.url), "utf8");
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
assert.match(css, /body\.text-input-focused #bottom-bar\s*\{\s*display: none;/);

const listeners = {};
const pending = [];
let hidden;
const document = {
  body: { classList: { toggle(name, on) {
    assert.equal(name, "text-input-focused");
    hidden = on;
  } } },
  addEventListener(type, fn) { listeners[type] = fn; },
};
runInNewContext(sliceFunction(core, "initKeyboardTabBar") + "\ninitKeyboardTabBar();", {
  document, setTimeout: fn => pending.push(fn),
});
function focus(tagName, type) {
  document.activeElement = { tagName, type };
  listeners.focusin();
}
function blur() {
  document.activeElement = document.body;
  listeners.focusout();
}
function flush() {
  for (const fn of pending.splice(0)) fn();
}

assert.equal(hidden, false);
focus("INPUT", "text");
assert.equal(hidden, true);
blur();
flush();
assert.equal(hidden, false);

focus("INPUT", "search");
for (const type of ["tel", "number", "email", "url", "password", "textarea"]) {
  assert.equal(hidden, true);
  blur();
  assert.equal(hidden, true);
  focus(type === "textarea" ? "TEXTAREA" : "INPUT", type);
  flush();
  assert.equal(hidden, true);
}
blur();
focus("BUTTON", "button");
assert.equal(hidden, false);
flush();
focus("INPUT", "checkbox");
assert.equal(hidden, false);
console.log("keyboard-tabbar: OK");
