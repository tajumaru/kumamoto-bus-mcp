// 同じ localStorage を参照し、メモリは共有しない2タブを再現する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const home = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
function section(from, to) {
  const start = home.indexOf(from);
  const end = home.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return home.slice(start, end);
}
const openTab = new Function("localStorage", `
  const stopsById = new Map(), stopsByName = new Set(["A", "B", "C"]);
  const renderDepartures = () => {}, renderUsual = () => {}, renderRecentStops = () => {};
  ${section("const favoriteKey =", "function favoriteIconButton(")}
  ${section("const usualKey =", "function orderedUsualStops(")}
  ${section("const recentKey =", "function renderRecentStops(")}
  ${section("const favOrderKey =", "function orderedFavoriteCards(")}
  ${section("function moveFavoriteCard(", "function moveControls(")}
  return {
    star: stopName => toggleFavorite({ stopName }),
    usual: stopName => recordUsual({ stopName }),
    recent: stopName => recordRecent({ stopName }),
    hideUsual, unhideUsual, clearRecentStops,
    move: (ids, index) => moveFavoriteCard(ids.map(id => ({ id })), index, 1),
    routes: entries => saveFavorites(entries),
  };
`);
const values = new Map();
const storage = {
  getItem: key => values.get(key) ?? null,
  setItem: (key, value) => values.set(key, value),
  removeItem: key => values.delete(key),
};
const saved = key => JSON.parse(storage.getItem("kumamoto-bus-" + key));
const a = openTab(storage);
const b = openTab(storage);
b.star("B");
a.star("A");
assert.deepEqual(saved("favs-v1"), ["B", "A"]);
a.star("B");
b.star("C");
assert.deepEqual(saved("favs-v1"), ["A", "C"], "古いタブから保存しても削除済みのBは戻らない");

b.usual("B");
a.usual("A");
b.usual("A");
assert.deepEqual(saved("usual").map(e => [e.name, e.count]), [["A", 2], ["B", 1]]);
a.recent("A");
b.recent("B");
assert.deepEqual(saved("recent"), ["B", "A"]);
a.clearRecentStops();
assert.deepEqual(saved("recent"), ["B"]);
a.hideUsual("A");
b.hideUsual("B");
assert.deepEqual(saved("usual-hidden"), ["A", "B"]);
a.unhideUsual("A");
b.hideUsual("C");
assert.deepEqual(saved("usual-hidden"), ["B", "C"]);

storage.setItem("kumamoto-bus-fav-order", '["A","B","C","D"]');
const c = openTab(storage);
const d = openTab(storage);
c.move(["A", "B", "C", "D", "E"], 2);
d.move(["A", "B", "C", "D"], 0);
assert.deepEqual(saved("fav-order"), ["B", "A", "D", "C", "E"]);

values.clear();
const e = openTab(storage);
const f = openTab(storage);
const route = minute => ({ t: "my-route", from: "A", to: "B", minute });
e.routes([route(60)]);
f.routes([route(90)]);
assert.deepEqual(saved("favs-v1"), [route(60), route(90)]);
console.log("test-storage OK");
