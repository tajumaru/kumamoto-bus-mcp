// 徒歩カード（「歩くと 約○分・約○m です」）から歩く道の地図を開くテスト。
// カードはただの告知ではなくボタンになっていて、押すと出発地から
// 行き先までの歩く道を共有地図モーダルで見られる（近さだけでは
// どっちへ歩けばいいか分からない、という本人の指摘 2026-12-08）。
// ここでは walkCard の組み立て（出す条件・ボタンの配線・開く側へ
// 渡す両端と名前）と、openWalkRouteMap の配線を検証する。道なりの
// 決め方（resolveWalkLatLngs / walkLineOptions）自体は
// test-itinmap が固定しているので、ここでは使い回していることだけ見る。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const style = await readFile(new URL("../public/style.css", import.meta.url), "utf8");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}
function sliceAsyncFunction(name) {
  const start = html.indexOf(`async function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

// 最小の偽 DOM。walkCard が触る面だけを再現する。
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

let opened = null;
const factory = new Function(
  "routeDestination", "routeOrigin", "stopsByName", "stopsById",
  "element", "button", "openWalkRouteMap",
  `${sliceFunction("distanceMeters")}\n${sliceFunction("placeShortLabel")}\n` +
  `${sliceFunction("routeOriginPoint")}\n${sliceFunction("walkCard")}\n` +
  "return { walkCard };",
);
const makeEnv = (routeDestination, routeOrigin, stopsByName, stopsById) => {
  opened = null;
  return factory(routeDestination, routeOrigin, stopsByName, stopsById,
    fakeElement, fakeButton, walkRoute => { opened = walkRoute; });
};

const A = [32.8032, 130.7425]; // 上保田窪
const NEAR = [32.8032, 130.7475]; // 約470m東（徒歩 約6分）
const FAR = [32.8032, 130.7650]; // 約2.1km東（徒歩 27分）
const stops = [{ id: "a", name: "上保田窪", lat: A[0], lon: A[1] }];
const stopsByName = new Map(stops.map(stop => [stop.name, [stop.id]]));
const stopsById = new Map(stops.map(stop => [stop.id, stop]));
const now = 1767225600; // 2026-01-01 09:00 JST 相当のエポック秒
const destinationTo = point => ({
  place: { name: "帯山小学校", lat: point[0], lon: point[1] },
  walkByName: new Map(),
});

// --- 歩いた方が早い時：カードはボタンで、押すと歩く道の地図を
// 出発地→行き先の両端と名前つきで開く ---
{
  const env = makeEnv(destinationTo(NEAR), { name: "上保田窪" }, stopsByName, stopsById);
  const card = env.walkCard(now, [{ total: now + 15 * 60 }]);
  assert.ok(card, "歩いた方が早い時にカードが出ない");
  assert.equal(card.tag, "button", "カードがボタンになっていない");
  assert.ok(card.className.includes("walk-card"), "徒歩カードのクラスが無い");
  assert.match(card.textContent, /^歩くと 約6分・約\d+m です$/,
    "カードの文言が事実だけの言い方と違う");
  const hint = card.children.find(child => child.className.includes("walk-card-hint"));
  assert.ok(hint, "地図への案内がカードに無い");
  assert.equal(hint.textContent, "歩く道を地図で見る ›");
  assert.equal(opened, null, "押す前に地図が開いている");
  card.click();
  assert.deepEqual(opened, {
    from: A, to: NEAR, fromName: "上保田窪", toName: "帯山小学校",
  }, "地図に渡す両端と名前が違う");
}

// --- 出発地が現在地の時：始点の名前は「現在地」、座標は GPS の点 ---
{
  const env = makeEnv(destinationTo(NEAR),
    { name: "上保田窪", geo: true, lat: A[0], lon: A[1], distance: 120 }, stopsByName, stopsById);
  const card = env.walkCard(now, [{ total: now + 15 * 60 }]);
  assert.ok(card, "現在地出発でカードが出ない");
  card.click();
  assert.equal(opened.fromName, "現在地", "現在地出発なのに始点の名前が違う");
  assert.deepEqual(opened.from, A, "始点が GPS の座標になっていない");
}

// --- バスの方が早い時・徒歩20分超・便が無い時は従来どおり出さない ---
{
  const env = makeEnv(destinationTo(NEAR), { name: "上保田窪" }, stopsByName, stopsById);
  assert.equal(env.walkCard(now, [{ total: now + 3 * 60 }]), null,
    "バスの方が早いのにカードが出る");
  assert.equal(env.walkCard(now, []), null, "便が無いのにカードが出る");
  const envFar = makeEnv(destinationTo(FAR), { name: "上保田窪" }, stopsByName, stopsById);
  assert.equal(envFar.walkCard(now, [{ total: now + 60 * 60 }]), null,
    "徒歩20分を超えるのにカードが出る");
}

// --- 配線：openWalkRouteMap は共有モーダル・共有地図の流儀で開き、
// 画角は両端に一度だけ合わせ、線は既存の徒歩の決め方で重ねる ---
{
  const body = sliceAsyncFunction("openWalkRouteMap");
  assert.ok(body.includes("openPlaceMapModal()"), "共有モーダルを開いていない");
  assert.ok(body.includes("ensurePlaceMap()"), "共有地図の初期化を使っていない");
  assert.ok(body.includes('$("place-map-title").textContent = "歩く道の地図"'),
    "モーダルの見出しが歩く道用になっていない");
  assert.ok(body.includes("fitBounds"), "両端が収まる画角にしていない");
  assert.ok(body.includes("request !== placeMapRequest"),
    "世代管理（閉じた後の応答を捨てる）が無い");
  assert.ok(body.includes("resolveWalkLatLngs({ from, to })"),
    "徒歩の線の決め方を使い回していない");
  assert.ok(body.includes("walkLineOptions(resolved.road)"),
    "徒歩の線の見た目を使い回していない");
  assert.ok(body.includes("徒歩の道なりを取得できないため、直線で表示しています。"),
    "直線に倒した時の断りが無い");
  assert.ok(sliceFunction("walkCard").includes("openWalkRouteMap"),
    "徒歩カードから地図を開く配線が無い");
  const cardRule = /\.walk-card \{[^}]*\}/.exec(style);
  assert.ok(cardRule && cardRule[0].includes("cursor: pointer"),
    "徒歩カードが押せる見た目になっていない");
}

console.log("test-walkmap: ok");
