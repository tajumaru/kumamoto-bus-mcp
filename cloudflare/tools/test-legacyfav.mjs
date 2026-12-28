// 旧形式（番号）の路線お気に入りの移行テスト。
// 番号は 2026-12-23 の生成方法変更より前の路線表への番号なので、
// 移行は凍結した当時の表（legacy-line-names.json）でだけ行い、
// 今の表では引かないこと、引けない番号は推測で直さず残すことを検証する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");

// namedLineFavorite から migrateLineFavorites の終わりまでを一続きで切り出す。
const blockStart = html.indexOf("function namedLineFavorite");
assert.ok(blockStart >= 0, "namedLineFavorite が無い");
const migrateStart = html.indexOf("function migrateLineFavorites", blockStart);
assert.ok(migrateStart >= 0, "migrateLineFavorites が無い");
const blockEnd = html.indexOf("\n}\n", migrateStart) + 3;
const block = html.slice(blockStart, blockEnd);
assert.ok(block.includes("legacy-line-names.json"), "凍結表の読み込みが移行処理に無い");

const factory = new Function(
  "favorites", "data", "getJson", "saveFavorites", "renderUsual",
  block + "\nreturn { namedLineFavorite, needsLineMigration, migrateLineFavorites };",
);

const legacyTable = {
  routes: ["路線A", "路線B", "路線C"],
  heads: ["行き先X", "行き先Y"],
};
const currentData = {
  routes: ["今の路線A", "今の路線B（別の路線）", "今の路線C"],
  heads: ["今の行き先X", "今の行き先Y"],
};

function makeEnv({ favorites = [], jsonResult = legacyTable, jsonError = null } = {}) {
  const calls = { getJson: 0, save: [], renderUsual: 0 };
  const getJson = async () => {
    calls.getJson += 1;
    if (jsonError) throw jsonError;
    return jsonResult;
  };
  const api = factory(
    favorites, currentData, getJson,
    next => { calls.save.push(next); },
    () => { calls.renderUsual += 1; },
  );
  return { api, calls };
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

// 1) 凍結表で引くと当時の名前になる（今の表の同番号は別の路線）。
{
  const { api } = makeEnv();
  const named = api.namedLineFavorite({ t: "line", sid: "s1", rid: 1, hid: 0 }, legacyTable);
  assert.deepEqual(named, { t: "line", sid: "s1", rname: "路線B", hname: "行き先X" });
}

// 2) 名前表を渡さなければ今の表で引く（新規登録の経路は従来どおり）。
{
  const { api } = makeEnv();
  const named = api.namedLineFavorite({ t: "line", sid: "s1", rid: 1, hid: 0 });
  assert.deepEqual(named, { t: "line", sid: "s1", rname: "今の路線B（別の路線）", hname: "今の行き先X" });
}

// 3) 凍結表に無い番号は、推測で直さず元の登録そのままを返す。
{
  const { api } = makeEnv();
  const entry = { t: "line", sid: "s1", rid: 99, hid: 0 };
  assert.equal(api.namedLineFavorite(entry, legacyTable), entry);
}

// 4) 移行：凍結表が届くまで保存せず、届いたら凍結表の名前で保存する。
{
  const entry = { t: "line", sid: "s1", rid: 1, hid: 1 };
  const { api, calls } = makeEnv({ favorites: [entry] });
  api.migrateLineFavorites();
  assert.equal(calls.save.length, 0, "凍結表が届く前に保存してはいけない");
  assert.equal(calls.getJson, 1, "凍結表を読みにいく");
  await tick();
  assert.equal(calls.renderUsual, 1, "凍結表が届いたら描き直して移行を続ける");
  api.migrateLineFavorites();
  assert.equal(calls.save.length, 1, "移行結果を保存する");
  assert.deepEqual(calls.save[0], [{ t: "line", sid: "s1", rname: "路線B", hname: "行き先Y" }]);
  api.migrateLineFavorites();
  assert.equal(calls.save.length, 1, "移行は1回だけ");
}

// 5) 番号形式の登録が無ければ凍結表を読まない。
{
  const named = { t: "line", sid: "s1", rname: "路線B", hname: "行き先Y" };
  const { api, calls } = makeEnv({ favorites: [named, "バス停名"] });
  api.migrateLineFavorites();
  await tick();
  assert.equal(calls.getJson, 0);
  assert.equal(calls.save.length, 0);
}

// 6) 凍結表が届かない時は移行せず、読み込みも繰り返さない（次に開いた時にやり直す）。
{
  const entry = { t: "line", sid: "s1", rid: 1, hid: 1 };
  const { api, calls } = makeEnv({ favorites: [entry], jsonError: new Error("offline") });
  api.migrateLineFavorites();
  await tick();
  api.migrateLineFavorites();
  await tick();
  assert.equal(calls.getJson, 1);
  assert.equal(calls.save.length, 0);
  assert.equal(calls.renderUsual, 0);
}

// 7) 凍結表で引けない番号だけの登録は、番号のまま残して保存しない。
{
  const entry = { t: "line", sid: "s1", rid: 99, hid: 0 };
  const { api, calls } = makeEnv({ favorites: [entry] });
  api.migrateLineFavorites();
  await tick();
  api.migrateLineFavorites();
  assert.equal(calls.save.length, 0, "引けない番号を今の表の名前で保存してはいけない");
}

// 8) 実物の凍結表と今の表：番号1が指す路線が実際に食い違っていること
//    （この食い違いが誤変換の実体。凍結表は 2026-12-09〜12-21 の版の路線表）。
{
  const legacy = JSON.parse(await readFile(new URL("../public/legacy-line-names.json", import.meta.url), "utf8"));
  const current = JSON.parse(await readFile(new URL("../public/stops-routes.json", import.meta.url), "utf8"));
  assert.equal(legacy.routes.length, 1258);
  assert.equal(legacy.heads.length, 211);
  assert.equal(legacy.routes[1], "辻久保→富の原→菊池プラザ");
  assert.notEqual(current.routes[1], legacy.routes[1], "今の表の番号1は別の路線のはず");
  assert.deepEqual(legacy.heads, current.heads, "行き先表は当時も今も同一のはず");
}

console.log("test-legacyfav: OK");
