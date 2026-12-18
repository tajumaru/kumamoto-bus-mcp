import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../public/js/core.js", import.meta.url), "utf8");

function readFunction(text, name) {
  const start = text.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  return text.slice(start, text.indexOf("\n}\n", start) + 3);
}

const coreFunction = name => readFunction(source, name);

const { validateSimpleHomeStop, validateHomePlace, encryptHomePlace, decryptHomePlace } = new Function("crypto", [
  ...["validateSimpleHomeStop", "validateHomePlace", "encryptHomePlace", "decryptHomePlace"].map(coreFunction),
  "return { validateSimpleHomeStop, validateHomePlace, encryptHomePlace, decryptHomePlace };",
].join("\n"))(webcrypto);

const keyOptions = { name: "AES-GCM", length: 256 };
const key = await webcrypto.subtle.generateKey(keyOptions, false, ["encrypt", "decrypt"]);
const otherKey = await webcrypto.subtle.generateKey(keyOptions, false, ["encrypt", "decrypt"]);
const position = { lat: 32.8, lon: 130.7 };
const home = { name: "自宅", ...position };
assert.deepEqual(validateHomePlace(position), home);
assert.equal(validateSimpleHomeStop(position), null);
for (const name of ["", 10, "家".repeat(61), "実家"]) {
  assert.deepEqual(validateHomePlace({ ...position, name }), home);
}
const first = await encryptHomePlace(key, position);
const second = await encryptHomePlace(key, position);
assert.deepEqual(Object.keys(first).sort(), ["data", "iv"]);
assert.equal(Buffer.from(first.iv, "base64").length, 12);
assert.notEqual(first.iv, second.iv);
assert.notEqual(first.data, second.data);
assert.deepEqual(await decryptHomePlace(key, first), home);
assert.equal(await decryptHomePlace(otherKey, first), null);

// 旧版と同じように利用者の名前を含むデータを暗号化して読み戻す。
const legacyIv = webcrypto.getRandomValues(new Uint8Array(12));
const legacyData = await webcrypto.subtle.encrypt({ name: "AES-GCM", iv: legacyIv }, key,
  new TextEncoder().encode(JSON.stringify({ ...position, name: "実家" })));
const legacyPayload = {
  iv: Buffer.from(legacyIv).toString("base64"),
  data: Buffer.from(legacyData).toString("base64"),
};

const altered = Buffer.from(first.data, "base64");
altered[0] ^= 1;
assert.equal(await decryptHomePlace(key, { ...first, data: altered.toString("base64") }), null);
for (const malformed of [null, {}, { ...first, iv: "AA==" }, { ...first, data: "?" }]) {
  assert.equal(await decryptHomePlace(key, malformed), null);
}
for (const invalid of [
  { lat: null },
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

const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
assert.doesNotMatch(html, /id="home-return(?:-entry|-change)?"/);
assert.match(html, /<main id="settings-view"[^>]*>[\s\S]*?id="settings-home-edit"[\s\S]*?<\/main>/);
assert.match(html, /<p id="home-place-title" class="family-title">自宅<\/p>/);
assert.doesNotMatch(html, /id="home-place-note"/);
const family = html.slice(html.indexOf('<main id="create-view"'), html.indexOf('<script src="/js/core.js">'));
assert.ok(family.startsWith('<main id="create-view"'));
assert.doesNotMatch(family, /family-home-place/);
assert.match(family, /id="family-step2"[^]*?id="family-home"/);
assert.match(family, /自宅のバス停は、次の画面で入れられます（任意）/);
assert.match(family, /id="family-home"/);

function node(textContent = "", tagName, className = "") {
  return {
    textContent,
    tagName,
    className,
    children: [],
    setAttribute() {},
    focus() {},
    scrollIntoView() {},
    addEventListener(type, handler) { this[type] = handler; },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
  };
}

const ids = ["settings-home-status", "settings-home-edit",
  "home-place-modal", "home-place-close", "home-place-content"];
const nodes = Object.fromEntries(ids.map(id => [id, node()]));
nodes["home-place-modal"].hidden = true;
const stored = new Map();
let scrollLocks = 0;
const homeSource = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
const placesSource = await readFile(new URL("../public/js/places.js", import.meta.url), "utf8");
const homePlaceSection = homeSource.slice(homeSource.indexOf("const homePlaceGuard"),
  homeSource.indexOf("function renderUsual()"));
const run = new Function("$", "element", "button", "crypto", "homePlaceKey", "localStorage", "data",
  "loadSimpleHomeStop", "currentPosition", "lockBodyScroll", "unlockBodyScroll", "saveSimpleHomeStop", "paintSimpleHomeStop", [
    source.match(/^const homePlaceStorageKey = .*;$/m)[0],
    'let homePlaceMutation = Promise.resolve();',
    ...["makeGenerationGuard", "validateSimpleHomeStop", "validateHomePlace", "encryptHomePlace",
      "decryptHomePlace", "loadHomePlace", "saveHomePlace", "clearHomePlace", "effectiveHomePlace"].map(coreFunction),
    "const homeSettingsGuard = makeGenerationGuard();",
    readFunction(homeSource, "paintHomeSettings"),
    homeSource.match(/^\$\("settings-home-edit"\).*$/m)[0],
    readFunction(homeSource, "nearestHomeStop"),
    readFunction(placesSource, "distanceMeters"),
    homePlaceSection,
    "return { paintHomeSettings, loadHomePlace, renderHomePlace };",
  ].join("\n"));
const data = {};
let cardStop = homeStop;
let cardPaints = 0;
const { paintHomeSettings, loadHomePlace, renderHomePlace } = run(id => nodes[id],
  (tag, label, className) => node(label, tag, className),
  (label, onclick) => Object.assign(node(label), { onclick }), webcrypto, async () => key,
  { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value),
    removeItem: key => stored.delete(key) }, data,
  () => cardStop, async () => ({ lat: home.lat, lon: home.lon }),
  () => ++scrollLocks, () => --scrollLocks, stop => { cardStop = stop; return true; }, () => ++cardPaints);

const statusLabel = nodes["settings-home-status"];
const editButton = nodes["settings-home-edit"];
const modal = nodes["home-place-modal"];
await paintHomeSettings();
assert.equal(statusLabel.textContent, "未登録");
assert.equal(editButton.textContent, "自宅を登録する");
assert.equal(editButton.disabled, false);
editButton.click();
assert.equal(modal.hidden, false);
assert.equal(scrollLocks, 1);
await new Promise(resolve => setImmediate(resolve));

const [panel, actions] = nodes["home-place-content"].children;
assert.equal(actions.className, "home-place-actions");
assert.equal(actions.children.length, 1);
const [save] = actions.children;
assert.equal(nodes["home-place-content"].children.length, 2);
assert.equal(panel.className, "route-group");
const [form, results, map, gps, status] = panel.children;
assert.deepEqual(panel.children.map(child => child.tagName),
  ["form", "div", undefined, undefined, "p"]);
const [bar] = form.children;
assert.equal(bar.className, "bar");
const [query, search] = bar.children;
assert.equal(query.type, "search");
assert.equal(query.className, "");
assert.equal(search.className, "bar-go");
assert.equal(search.textContent, "検索");
assert.equal(search.type, "submit");
assert.deepEqual(results.children, []);
assert.equal(map.className, "row home-place-method");
assert.equal(map.textContent, "地図から選ぶ");
assert.deepEqual(map.children.map(child => child.textContent), ["地図から選ぶ", "名前が分からないとき"]);
assert.equal(gps.className, "row home-place-method");
assert.equal(gps.children[0].textContent, "今いる場所を自宅にする");
assert.equal(status.className, "family-note");
assert.equal(save.className, "home-place-save");
assert.equal(save.disabled, true);
await gps.onclick();
assert.equal(status.textContent, "場所を選びました。保存してください。");
await save.onclick();
assert.equal(modal.hidden, true);
assert.equal(scrollLocks, 0);
const payload = stored.get("kumamoto-bus-home-place");
assert.ok(payload);
assert.doesNotMatch(payload, /自宅|"lat"|"lon"|32\.8|130\.7/);
assert.deepEqual(await loadHomePlace(), home);

stored.set("kumamoto-bus-home-place", JSON.stringify(legacyPayload));
assert.deepEqual(await loadHomePlace(), home);

await paintHomeSettings();
assert.equal(statusLabel.textContent, "登録済み");
assert.equal(editButton.textContent, "自宅を変更する");
assert.equal(modal.hidden, true);

editButton.click();
assert.equal(modal.hidden, false);
await renderHomePlace();
const [unloadedPanel] = nodes["home-place-content"].children;
assert.equal(unloadedPanel.children.length, 1, "見出しは題と重なるので置かない");
assert.equal(unloadedPanel.children[0].textContent, "変更");

data.stops = [
  { name: "遠いバス停", lat: 33, lon: 131 },
  { name: "最寄りのバス停", ...position },
];
await renderHomePlace();
const [registeredPanel, remove, deleteStatus] = nodes["home-place-content"].children;
assert.equal(registeredPanel.className, "route-group");
const [nearest, edit] = registeredPanel.children;
assert.equal(nearest.textContent, "最寄りバス停：");
const veil = nearest.children[0];
assert.equal(veil.className, "home-nearest-veil");
assert.equal(veil.textContent, "", "最寄りの名前は最初は出ていない（砂嵐で隠す）");
veil.onclick();
assert.equal(veil.textContent, "最寄りのバス停", "さわると名前が出る");
veil.onclick();
assert.equal(veil.textContent, "", "もう一度さわると隠れる");
assert.equal(edit.textContent, "変更");
assert.equal(edit.className, "row home-place-method");
assert.equal(remove.textContent, "削除");
assert.equal(remove.className, "family-board-clear");
assert.equal(deleteStatus.textContent, "");
edit.onclick();
const [editPanel, editActions] = nodes["home-place-content"].children;
assert.equal(editActions.className, "home-place-actions");
assert.equal(editActions.children.length, 2);
const [cancel, editSave] = editActions.children;
assert.equal(cancel.className, "home-place-cancel");
assert.equal(editSave.className, "home-place-save");
assert.deepEqual(editPanel.children.map(child => child.tagName),
  ["form", "div", undefined, undefined, "p"]);
assert.equal(editSave.disabled, false);
assert.equal(cancel.textContent, "変更をやめる");
cancel.onclick();
await renderHomePlace();
// カードからの削除では、設定で登録した自宅位置を残す。
await renderHomePlace(true);
const [, removeStop] = nodes["home-place-content"].children;
await removeStop.onclick();
assert.equal(cardStop, null);
assert.equal(cardPaints, 1);
assert.equal(modal.hidden, true);
assert.deepEqual(await loadHomePlace(), home);
editButton.click();
await renderHomePlace();
const [, currentRemove] = nodes["home-place-content"].children;
await currentRemove.onclick();
await renderHomePlace();
await paintHomeSettings();
assert.equal(statusLabel.textContent, "未登録");
assert.equal(editButton.textContent, "自宅を登録する");
assert.equal(await loadHomePlace(), null);
console.log("home entry, registration modal and family markup passed");

const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
assert.doesNotMatch(css, /#home-place-modal \.family-name-input/);
const saveRule = css.match(/#home-place-modal \.home-place-save\s*\{([^}]+)\}/)?.[1] ?? "";
const actionsRule = css.match(/#home-place-modal \.home-place-actions\s*\{([^}]+)\}/)?.[1] ?? "";
assert.match(actionsRule, /display: flex;/);
assert.match(actionsRule, /gap: 10px;/);
assert.match(actionsRule, /width: 100%;/);
assert.match(css, /#home-place-modal \.home-place-actions button \{[^}]*min-height: 52px;/);
assert.match(css, /#home-place-modal \.home-place-cancel \{ flex: 1;/);
assert.match(saveRule, /flex: 2;/);
assert.match(saveRule, /background:\s*var\(--primary\)/);
assert.match(saveRule, /color:\s*var\(--primary-ink\)/);
console.log("home place modal layout and styles passed");
