// 「現在地から すぐ来るバス」（現在地付近のバス停）の単体テスト。
// 一覧側の「現在地を更新」：位置を取り直す（maximumAge 0）こと、
// 成否によらず onSettled が1回呼ばれること、失敗時は従来の案内文で
// 理由が出ること。対象関数を切り出して偽の環境で検証する。
// （カードの距離表示の徒歩換算は「徒歩時間を入れる」側の変更で扱う。）
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");

function sliceFunction(name) {
  const start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

// --- 位置の取り直し -------------------------------------------------
function makeEnv({ geoImpl, stops, geoReady = true, ensureGeo = () => null }) {
  const elements = new Map();
  const el = id => {
    if (!elements.has(id)) {
      elements.set(id, { hidden: true, textContent: "", focus() {}, scrollIntoView() {}, classList: { add() {}, remove() {} } });
    }
    return elements.get(id);
  };
  const calls = { options: null, selected: null, settled: 0 };
  const data = { stops };
  const stopsByName = new Map();
  for (const stop of stops) {
    if (!stopsByName.has(stop.name)) stopsByName.set(stop.name, []);
    stopsByName.get(stop.name).push(stop.id);
  }
  const navigator = geoImpl === null ? {} : {
    geolocation: {
      getCurrentPosition(ok, ng, options) {
        calls.options = options;
        geoImpl(ok, ng);
      },
    },
  };
  const factory = new Function(
    "$", "navigator", "data", "stopsByName", "selectStop", "geoReady", "ensureGeo",
    sliceFunction("distanceMeters") + "\n" +
    sliceFunction("showStatusError") + "\n" +
    sliceFunction("clearStatusError") + "\n" +
    sliceFunction("makeGenerationGuard") +
    html.match(/^const locateNearbyGuard = .*;$/m)[0] + "\n" +
    "let selection = null;\n" +
    sliceFunction("locateNearbyStops") +
    "\nreturn { locateNearbyStops, setReady(value) { geoReady = value; } };",
  );
  const env = factory(
    el, navigator, data, stopsByName,
    selection => { calls.selected = selection; }, geoReady, ensureGeo,
  );
  return { ...env, calls, status: el("nearby-refresh-status"), geoStatus: el("geo-status") };
}

const here = { coords: { latitude: 32.8, longitude: 130.7 } };
const stops = [
  { id: "s1", name: "近い駅前", lat: 32.8005, lon: 130.7 },
  { id: "s2", name: "近い駅前", lat: 32.8006, lon: 130.7 },
  { id: "s3", name: "遠い駅前", lat: 32.82, lon: 130.7 },
];

// 通常の入口（geo ボタン）は従来どおり maximumAge 60000 を使う。
{
  const env = makeEnv({ geoImpl: ok => ok(here), stops });
  env.locateNearbyStops(false, () => { env.calls.settled += 1; });
  assert.equal(env.calls.options.maximumAge, 60000, "通常の入口は maximumAge 60000");
  assert.equal(env.calls.options.timeout, 10000, "タイムアウトは従来どおり10秒");
  assert.equal(env.calls.settled, 1, "成功時に onSettled が1回呼ばれる");
  assert.equal(env.calls.selected.stopName, "現在地付近のバス停", "現在地付近の一覧が開く");
  assert.deepEqual(env.calls.selected.ids, ["s1", "s2", "s3"], "同名ののりばはまとめて拾う");
  assert.ok(env.calls.selected.distances.s1 < env.calls.selected.distances.s3, "距離が近い順の前提どおり入る");
}

// 800m以内に異なる名前のバス停が5件あっても、近い順に4件まで。
{
  const nearby = [5, 2, 4, 1, 3].map(i => ({
    id: "s" + i, name: "バス停" + i, lat: 32.8 + i * 0.001, lon: 130.7,
  }));
  const env = makeEnv({ geoImpl: ok => ok(here), stops: nearby });
  env.locateNearbyStops(false);
  assert.deepEqual(env.calls.selected.ids, ["s1", "s2", "s3", "s4"]);
}

// 更新は maximumAge 0 で取り直し、結果で一覧を作り直す（selectStop）。
{
  const env = makeEnv({ geoImpl: ok => ok(here), stops });
  env.locateNearbyStops(true, () => { env.calls.settled += 1; });
  assert.equal(env.calls.options.maximumAge, 0, "更新は maximumAge 0 で取り直す");
  assert.equal(env.calls.settled, 1, "更新の成功時も onSettled が1回呼ばれる");
  assert.ok(env.calls.selected, "更新でも一覧が作り直される");
}

// 失敗時は従来の案内文で理由が出て、onSettled も呼ばれる（一覧は
// 作り直されない＝今の表示が残る）。
{
  const env = makeEnv({
    geoImpl: (ok, ng) => ng({ code: 1, PERMISSION_DENIED: 1 }),
    stops,
  });
  env.locateNearbyStops(true, () => { env.calls.settled += 1; });
  assert.equal(env.calls.settled, 1, "失敗時も onSettled が1回呼ばれる");
  assert.equal(env.calls.selected, null, "失敗時は一覧を作り直さない");
  assert.ok(env.status.textContent.includes("位置情報の許可を確認してください"), "失敗の理由が案内文で出る");
  assert.ok(env.status.textContent.includes("バス停名からも探せます"), "代替の探し方が案内される");
}

// タイムアウトの文言も従来どおり。
{
  const env = makeEnv({
    geoImpl: (ok, ng) => ng({ code: 3, TIMEOUT: 3 }),
    stops,
  });
  env.locateNearbyStops(true, () => { env.calls.settled += 1; });
  assert.ok(env.status.textContent.includes("時間がかかりすぎました"), "タイムアウトの理由が出る");
}

// 位置情報が使えない端末でも onSettled が呼ばれてボタンが戻せる。
{
  const env = makeEnv({ geoImpl: null, stops });
  env.locateNearbyStops(true, () => { env.calls.settled += 1; });
  assert.equal(env.calls.settled, 1, "位置情報なしでも onSettled が呼ばれる");
  assert.ok(env.status.textContent.includes("この端末では現在地を使えません"), "使えない旨が出る");
}

// --- 配線 -------------------------------------------------------------
assert.ok(html.includes('$("geo-button").addEventListener("click", () => locateNearbyStops(false));'),
  "ホームの現在地ボタンが locateNearbyStops(false) に繋がっていない");
assert.ok(!html.includes('button("現在地を更新"'), "文字のピルボタン「現在地を更新」は廃止されている");
assert.ok(html.includes("locateNearbyStops(true,"), "更新ボタンが取り直し（fresh）で呼ばれていない");
assert.ok(html.includes("headIcons.append(refreshBtn)"), "更新ボタンが見出しのアイコン列に置かれていない");
const refreshBlock = html.slice(html.indexOf("headIcons.append(refreshBtn)") - 1500, html.indexOf("headIcons.append(refreshBtn)"));
assert.ok(refreshBlock.includes("if (selection.distances)"), "更新ボタンは現在地付近の一覧の時だけ出る");
assert.ok(refreshBlock.includes('classList.add("icon-btn", "geo-refresh-icon")'), "更新ボタンは見出し列のアイコンボタン（.icon-btn）になっている");
assert.ok(refreshBlock.includes('setAttribute("aria-label", "現在地を更新")'), "更新ボタンに「現在地を更新」の aria-label が付いている");


for (const success of [true, false]) {
  const stop = { id: "a", name: "駅前" };
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const env = makeEnv({ stops: [stop], geoImpl: ok => ok(here), geoReady: false,
    ensureGeo: () => pending });
  env.locateNearbyStops(false, () => env.calls.settled++);
  assert.equal(env.calls.settled, 0);
  if (success) Object.assign(stop, { lat: 32.8, lon: 130.7 });
  env.setReady(success);
  finish();
  await pending;
  assert.equal(env.calls.settled, 1);
  if (success) assert.deepEqual(env.calls.selected.ids, ["a"]);
  else assert.match(env.geoStatus.textContent, /バス停の位置情報を利用できません/);
}
console.log("test-georefresh: ok");
