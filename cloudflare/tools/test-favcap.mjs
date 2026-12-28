// ホーム「いつものバス停」のバス停カード表示枠の単体テスト。
// ☆お気に入り（バス停）は件数上限なしで全部出し、自動学習分は
// お気に入りとは別枠で最大3件、という拾い方を検証する。
// （従来は合計3件上限で、4件目以降のお気に入りがホームに出なかった）
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 本体スクリプトは public/js/ へ分割済み。index.html の読み込み順に
// 連結した JS 全文から対象関数を切り出して検証する（他テストと同じ流儀）。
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

const minCountLine = html.split("\n").find(line => line.startsWith("const usualDisplayMinCount"));
assert.ok(minCountLine, "usualDisplayMinCount が無い");

const factory = new Function(
  "favorites", "usualStops", "stopsById", "stopsByName", "data", "favOrder", "usualOrder",
  "$", "element", "appendStopCard", "appendLineCard",
  [
    sliceFunction("favoriteSelection"),
    sliceFunction("sameFavorite"),
    sliceFunction("favoriteOrderId"),
    sliceFunction("orderedFavoriteCards"),
    sliceFunction("sortFavoriteCards"),
    minCountLine,
    sliceFunction("orderedUsualStops"),
    // 削除の記録は未保存＝空（何も消していない状態）を再現する。
    "let usualHidden = [];",
    sliceFunction("isUsualHidden"),
    sliceFunction("usualNameList"),
    sliceFunction("usualNames"),
    "let favOrderEditing = false;",
    "const moveControls = () => null;",
    "const usualEditControls = () => null;",
    "const favoriteEditControls = () => null;",
    "const renderReturnKeep = () => null;",
    "const renderNearbyHome = () => null;",
    "const migrateLineFavorites = () => {};",
    "const rescueLineFavorites = () => {};",
    sliceFunction("renderUsual"),
  ].join("\n") +
  "\nreturn { usualNames, renderUsual };",
);

const stopNames = ["バス停A", "バス停B", "バス停C", "バス停D", "バス停E", "バス停F"];

function makeEnv({ favorites = [], usualStops = [], favOrder = [] } = {}) {
  const stopsById = new Map(stopNames.map((name, i) => [`s${i + 1}`, { id: `s${i + 1}`, name }]));
  const stopsByName = new Map(stopNames.map((name, i) => [name, [`s${i + 1}`]]));
  const rendered = [];
  const boxes = {
    "usual-section": { hidden: true },
    "fav-order-toggle": { hidden: true, textContent: "", setAttribute() {} },
    "usual-stops": { replaceChildren() {}, append() {} },
  };
  const api = factory(
    favorites, usualStops, stopsById, stopsByName, { stops: [] }, favOrder, [],
    id => boxes[id],
    (tag, text, cls) => ({ tag, text, cls }),
    (box, name) => { rendered.push({ kind: "stop", name }); },
    (box, favorite) => { rendered.push({ kind: "line", favorite }); },
  );
  return { api, rendered, boxes };
}

const favStops = (...names) => names; // バス停お気に入りは名前の文字列で保存される
const learned = (...names) => names.map(name => ({ name, count: 5, last: 0 }));

// 1) お気に入り5件：上限で隠れず全部出る
{
  const { api, rendered } = makeEnv({ favorites: favStops(...stopNames.slice(0, 5)) });
  api.renderUsual();
  assert.deepEqual(rendered.map(r => r.name), stopNames.slice(0, 5),
    "お気に入り5件が全部ホームに出ること");
  assert.deepEqual(api.usualNames(), stopNames.slice(0, 5),
    "usualNames でもお気に入り5件が全部拾えること");
}

// 2) お気に入り2件＋自動学習5件：学習分は別枠で最大3件まで
{
  const { api, rendered } = makeEnv({
    favorites: favStops("バス停A", "バス停B"),
    usualStops: learned("バス停C", "バス停D", "バス停E", "バス停F", "バス停A"),
  });
  api.renderUsual();
  assert.deepEqual(rendered.map(r => r.name),
    ["バス停A", "バス停B", "バス停C", "バス停D", "バス停E"],
    "お気に入りの後ろに自動学習分が最大3件だけ付くこと");
  assert.deepEqual(api.usualNames(),
    ["バス停A", "バス停B", "バス停C", "バス停D", "バス停E"],
    "usualNames でも自動学習分は別枠で最大3件のこと");
}

// 3) お気に入り4件＋自動学習2件：お気に入り全件＋学習分が両方出る
{
  const { api, rendered } = makeEnv({
    favorites: favStops("バス停A", "バス停B", "バス停C", "バス停D"),
    usualStops: learned("バス停E", "バス停F"),
  });
  api.renderUsual();
  assert.deepEqual(rendered.map(r => r.name),
    ["バス停A", "バス停B", "バス停C", "バス停D", "バス停E", "バス停F"],
    "お気に入り4件全件と自動学習2件が並ぶこと");
}

// 4) 学習分がお気に入りと同名の時は二重に出さず、学習枠も消費しない
{
  const { api, rendered } = makeEnv({
    favorites: favStops("バス停A"),
    usualStops: learned("バス停A", "バス停B", "バス停C", "バス停D", "バス停E"),
  });
  api.renderUsual();
  assert.deepEqual(rendered.map(r => r.name),
    ["バス停A", "バス停B", "バス停C", "バス停D"],
    "同名の学習分は二重に出ず、後続の学習分が3件まで出ること");
}

// 5) 並び替え（favOrder）：隠れていた4件目以降も保存順どおりに現れる
{
  const { api, rendered } = makeEnv({
    favorites: favStops("バス停A", "バス停B", "バス停C", "バス停D"),
    favOrder: ["stop:バス停D", "stop:バス停C", "stop:バス停B", "stop:バス停A"],
  });
  api.renderUsual();
  assert.deepEqual(rendered.map(r => r.name),
    ["バス停D", "バス停C", "バス停B", "バス停A"],
    "並び替え保存順で4件全部が現れること");
}

// 6) 系統お気に入りは従来どおり全件出る（バス停お気に入り4件と併せても隠れない）
{
  const lineFav = { t: "line", sid: "s1", rid: 0, hid: 0 };
  const { api, rendered } = makeEnv({
    favorites: [...favStops("バス停B", "バス停C", "バス停D", "バス停E"), lineFav],
  });
  api.renderUsual();
  const stops = rendered.filter(r => r.kind === "stop").map(r => r.name);
  const lines = rendered.filter(r => r.kind === "line");
  assert.deepEqual(stops, ["バス停B", "バス停C", "バス停D", "バス停E"],
    "系統お気に入りがあってもバス停お気に入り4件が全部出ること");
  assert.equal(lines.length, 1, "系統お気に入りも出ること");
}

// 7) 先行PRの絞り込みとの併用：1回だけ開いた学習分は出ず、枠も消費しない
{
  const { api, rendered } = makeEnv({
    favorites: favStops("バス停A"),
    usualStops: [
      { name: "バス停B", count: 1, last: 0 },
      ...learned("バス停C", "バス停D", "バス停E", "バス停F"),
    ],
  });
  api.renderUsual();
  assert.deepEqual(rendered.map(r => r.name),
    ["バス停A", "バス停C", "バス停D", "バス停E"],
    "1回だけ開いたバス停は表示されず、2回以上の学習分が3件まで出ること");
}

// 8) 編集ボタンはカードが1件でもあれば出る（☆ 1件だけでも出す）
{
  const { api, boxes } = makeEnv({ favorites: favStops("バス停A") });
  api.renderUsual();
  assert.equal(boxes["usual-section"].hidden, false);
  assert.equal(boxes["fav-order-toggle"].hidden, false,
    "☆ カードが1件だけでも編集ボタンが出ること");
}

// 9) 自動学習だけでも2回目から見出しと編集ボタンを出す
{
  const stop = { name: "バス停A", count: 1, last: 0 };
  const { api, boxes } = makeEnv({ usualStops: [stop] });
  api.renderUsual();
  assert.equal(boxes["usual-section"].hidden, true);
  stop.count = 2;
  api.renderUsual();
  assert.equal(boxes["usual-section"].hidden, false);
  assert.equal(boxes["fav-order-toggle"].hidden, false);
  stop.count = 0;
  api.renderUsual();
  assert.equal(boxes["usual-section"].hidden, true);
  assert.equal(boxes["fav-order-toggle"].hidden, true,
    "カードが無い時は編集ボタンを出さないこと");
}

console.log("test-favcap: ok");
