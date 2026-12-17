// 徒歩が早い時のバス候補の畳みのテスト。
// 徒歩カード（「歩くと 約○分・約○m です」）が出る時は、バス候補を最初から並べず
// 畳んで出し、開くボタン（バスで行きたい人はこちら）だけを置く。
// 畳む条件は徒歩カードの有無そのもので、新しい閾値は持たない
// （本人の承認した推し 2026-12-07）。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const routeJs = await readFile(new URL("../public/js/route.js", import.meta.url), "utf8");
const style = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

// 最小の偽 DOM。appendRouteCards が触る面だけを再現する。
function fakeElement(tag, content, className) {
  const node = {
    tag, textContent: content ?? "", className: className ?? "",
    children: [], hidden: false, attrs: {}, listeners: {},
    classList: {
      add(name) { node.className = node.className ? `${node.className} ${name}` : name; },
    },
    setAttribute(name, value) { node.attrs[name] = value; },
    addEventListener(type, handler) { node.listeners[type] = handler; },
    append(...kids) { node.children.push(...kids); },
    prepend(...kids) { node.children.unshift(...kids); },
    click() { node.listeners.click?.(); },
  };
  return node;
}
function fakeButton(label, action) {
  const node = fakeElement("button", label);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

const noteDecls = [...routeJs.matchAll(/const (tramScheduleNote|tramAttribution) = "[^"]*";/g)]
  .map(match => match[0]);
assert.equal(noteDecls.length, 2, "市電の注記・出典の定数が無い");

const factory = new Function("element", "button",
  `${noteDecls.join("\n")}\n${sliceFunction("appendRouteCards")}\n` +
  "return { appendRouteCards, tramScheduleNote, tramAttribution };");
const { appendRouteCards, tramScheduleNote, tramAttribution } =
  factory(fakeElement, fakeButton);

const card = label => ({ node: fakeElement("article", label, "bus") });
const texts = box => box.children.map(child => child.textContent);
const tail = "カードを押すと、選んだ行き方の案内が開きます。";

// --- 畳まない時（通常の検索）：従来と完全に同じ並び ---
{
  const box = fakeElement("div");
  box.append(fakeElement("p", "見出し", "muted"));
  appendRouteCards(box, [card("便1"), card("便2")], false, tail, false);
  assert.deepEqual(texts(box), ["見出し", "便1", "便2", tail],
    "畳まない時は見出し→候補→末尾案内の順で従来どおり");
  assert.ok(!box.children.some(child => child.className.includes("route-cards-toggle")),
    "畳まない時に開くボタンは出ない");
}
// 市電込みでも従来どおり：注記は結果欄の先頭、出典は候補の後。
{
  const box = fakeElement("div");
  box.append(fakeElement("p", "見出し", "muted"));
  appendRouteCards(box, [card("便1")], true, tail, false);
  assert.deepEqual(texts(box), [tramScheduleNote, "見出し", "便1", tramAttribution, tail],
    "市電込み・畳まない時も従来の並びのまま");
}

// --- 畳む時（徒歩が早い時）：候補は畳まれ、ボタンだけが出る ---
{
  const box = fakeElement("div");
  box.append(fakeElement("article", "歩くと 約6分・約480m です", "walk-card"));
  appendRouteCards(box, [card("便1"), card("便2")], false, tail, true);
  assert.equal(box.children.length, 3, "徒歩カード＋ボタン＋入れ物だけ");
  const [, toggle, group] = box.children;
  assert.equal(toggle.tag, "button", "導線はボタン");
  assert.equal(toggle.textContent, "バスで行きたい人はこちら", "ボタンの文言");
  assert.ok(toggle.className.includes("route-cards-toggle"), "ボタンに専用クラス");
  assert.equal(toggle.attrs["aria-expanded"], "false", "最初は閉じていると伝える");
  assert.equal(group.hidden, true, "候補の入れ物は最初は隠れている");
  assert.deepEqual(texts(group), ["便1", "便2", tail], "入れ物の中は従来の候補と末尾案内");
  // 開くと候補が出て、もう一度押すと畳める。
  toggle.click();
  assert.equal(group.hidden, false, "押すと候補が開く");
  assert.equal(toggle.attrs["aria-expanded"], "true", "開いた状態を伝える");
  toggle.click();
  assert.equal(group.hidden, true, "もう一度押すと畳める");
  assert.equal(toggle.attrs["aria-expanded"], "false");
}
// 市電込みで畳む時：注記と出典は入れ物の中（候補と一緒）に収まる。
{
  const box = fakeElement("div");
  appendRouteCards(box, [card("便1")], true, tail, true);
  const group = box.children[1];
  assert.deepEqual(texts(group), [tramScheduleNote, "便1", tramAttribution, tail],
    "市電込みで畳む時は注記・出典も入れ物の中");
}

// 500m 圏外の降車停も、降車後の徒歩を含めて全徒歩と比べる。
{
  const walkCard = new Function("element", "button", "distanceMeters", `
    const routeOrigin = { geo: true };
    const routeOriginPoint = () => ({ lat: 32.8, lon: 130.7 });
    const routeDestination = { place: { lat: 32.81, lon: 130.7 }, walkByName: new Map() };
    const placeShortLabel = () => ({ main: "目的地" });
    const stopsByName = new Map([["降車停", [1]]]);
    const stopsById = new Map([[1, { lat: 32.801, lon: 130.7 }]]);
    ${sliceFunction("destWalkMinutes")}
    ${sliceFunction("walkCard")}
    return walkCard;
  `)(fakeElement, fakeButton, (lat, lon, point) => point.lat === 32.801 ? 1489 : 1600);
  const bus = { arrStopName: "降車停", arr: 60 };
  assert.equal(walkCard(0, [bus])?.className, "walk-card",
    "全徒歩20分と乗車1分＋降車後徒歩19分が同着なら徒歩カードを出す");
  assert.equal(walkCard(0, [{ ...bus, arr: 59 }]), null, "バスが1秒早ければ出さない");
}

// --- 配線：畳む条件は徒歩カードの有無だけ（新しい閾値を作らない） ---
{
  const start = routeJs.indexOf("async function renderRouteResults");
  const body = routeJs.slice(start, routeJs.indexOf("\n}\n", start));
  assert.ok(body.includes("const walk = lastBus || tomorrowSelected() ? null : walkCard(now, cards);"),
    "徒歩カードの判定は従来のまま");
  assert.ok(body.includes("const foldBus = Boolean(walk) && destination.privateHome !== true;"),
    "畳みは徒歩カードの有無で決まる（自宅に帰る時だけ免除）");
  assert.ok(body.includes("appendRouteCards(box, visible, hasTram, tailText, foldBus)"),
    "畳み判定が appendRouteCards に渡る");
  assert.ok(body.includes("if (walk && !foldBus) box.append(walk);"),
    "畳まない時は徒歩を結果の下に添える");
  const helper = sliceFunction("appendRouteCards");
  assert.ok(!helper.includes("walkCard("), "ヘルパー側で徒歩判定をやり直さない");
  assert.ok(!/distance|walkMinutes/.test(helper), "ヘルパーに距離・時間の閾値が無い");
}
assert.ok(style.includes(".route-cards-toggle"), "開くボタンのスタイルが無い");

console.log("test-walkfold: OK");
