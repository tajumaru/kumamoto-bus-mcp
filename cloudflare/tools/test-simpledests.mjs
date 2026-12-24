// かんたんモードの「行きたい場所ボタン」と家族が用意する流れの
// テスト。リンクの検証・保存（壊れたリンクを黙って捨てる、上限3件）、
// リンクの往復（作る→開く→保存される）、取り込み時の かんたん
// モード有効化とお知らせの材料、ボタン名の短縮を検証する。
// リンクの圧縮形式（gzip＋目印）と旧形式の両対応、圧縮が使えない
// 環境での従来形式への倒れ方もここで固定する。
// 画面の配線は文字列の存在で固定する（他のスイートと同じ方式）。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
assert.ok(scriptParts.length > 0, "分割した JS が index.html から参照されていない");
const html = pageHtml + "\n" + scriptParts.join("\n");
const coreJs = await readFile(new URL("../public/js/core.js", import.meta.url), "utf8");
const simpleJs = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");

function sliceFunction(name) {
  let start = html.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  if (html.slice(start - 6, start) === "async ") start -= 6;
  return html.slice(start, html.indexOf("\n}\n", start) + 3);
}

function sliceConst(name) {
  const start = html.indexOf(`const ${name} =`);
  assert.ok(start >= 0, `${name} が無い`);
  return html.slice(start, html.indexOf("\n", start) + 1);
}

// localStorage・location・history・document を差し替えて、core.js の
// 行き先まわりの関数群を評価するハーネス。圧縮の仕組み
// （CompressionStream / DecompressionStream）も差し替えられるよう
// にし、使えない環境での従来形式への倒れ方も検証する。
// navigator も差し替え、LINE 内ブラウザの UA を再現できる。
function makeHarness(options = {}) {
  const store = new Map();
  const localStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key),
  };
  const navigator = { userAgent: options.userAgent ?? "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15" };
  const location = { hash: "", href: "https://norukuma.com/", pathname: "/", search: "" };
  const replaced = [];
  const history = { replaceState: (...args) => replaced.push(args) };
  const document = { documentElement: { dataset: {} } };
  const compression = "compression" in options ? options.compression : globalThis.CompressionStream;
  const decompression = "decompression" in options ? options.decompression : globalThis.DecompressionStream;
  const factory = new Function(
    "confirm", "localStorage", "location", "history", "document", "CompressionStream", "DecompressionStream", "navigator",
    sliceConst("simpleDestsKey") +
    sliceConst("simpleHomeKey") +
    sliceConst("SIMPLE_DESTS_MAX") +
    sliceConst("destLinkCompressedPrefix") +
    "let destImportNotice = null;\n" +
    "let homeImportNotice = null;\n" +
    "let pendingDestLink = null;\n" +
    "let lineImportNotice = false;\n" +
    sliceFunction("encodeSettingsText") +
    sliceFunction("decodeSettingsText") +
    sliceFunction("bytesToBase64Url") +
    sliceFunction("base64UrlToBytes") +
    sliceFunction("pipeBytesThroughStream") +
    sliceFunction("encodeDestLinkText") +
    sliceFunction("decodeDestLinkText") +
    sliceFunction("validateSimpleDest") +
    sliceFunction("parseSimpleDests") +
    sliceFunction("loadSimpleDests") +
    sliceFunction("saveSimpleDests") +
    sliceFunction("validateSimpleHomeStop") +
    sliceFunction("loadSimpleHomeStop") +
    sliceFunction("saveSimpleHomeStop") +
    sliceFunction("destShortName") +
    sliceFunction("buildDestPayload") +
    sliceFunction("buildDestLinkUrl") +
    sliceFunction("parseDestLinkPayload") +
    sliceFunction("parseDestLinkHome") +
    sliceFunction("destLinkParts") +
    sliceFunction("parseDestLinkDecoded") +
    sliceFunction("applyDestLink") +
    sliceFunction("resolvePendingDestLink") +
    sliceFunction("isLineInAppBrowser") +
    sliceFunction("importDestsFromHash") +
    "\nreturn { validateSimpleDest, parseSimpleDests, loadSimpleDests, saveSimpleDests," +
    " validateSimpleHomeStop, loadSimpleHomeStop, saveSimpleHomeStop," +
    " destShortName, buildDestLinkUrl, parseDestLinkPayload, parseDestLinkHome," +
    " parseDestLinkDecoded, resolvePendingDestLink, importDestsFromHash," +
    " isLineInAppBrowser," +
    " notice: () => destImportNotice, homeNotice: () => homeImportNotice," +
    " pending: () => pendingDestLink, lineNotice: () => lineImportNotice };",
  );
  return {
    api: factory(options.confirm || (() => true), localStorage, location, history, document, compression, decompression, navigator),
    store, location, replaced, document,
  };
}

const destA = { label: "市民病院へ行く", name: "市民病院", lat: 32.8, lon: 130.7 };
const destB = { label: "スーパーへ行く", name: "ゆめタウンはません", lat: 32.79, lon: 130.75 };
const destBoard = {
  ...destA,
  boardName: "桜町バスターミナル", boardLat: 32.8039, boardLon: 130.7079,
};

// --- 1件の検証（validateSimpleDest） ---
{
  const { api } = makeHarness();
  assert.deepEqual(api.validateSimpleDest({ ...destA, label: " 市民病院へ行く " }), destA,
    "前後の空白は落として正規化する");
  assert.deepEqual(api.validateSimpleDest({ ...destA, lat: "32.8", lon: "130.7" }), destA,
    "文字列の座標（地名検索の結果形）も数値に直して受ける");
  assert.equal(api.validateSimpleDest(null), null);
  assert.equal(api.validateSimpleDest("市民病院"), null, "オブジェクトでなければ捨てる");
  assert.equal(api.validateSimpleDest({ ...destA, label: "" }), null, "ボタン名が空なら捨てる");
  assert.equal(api.validateSimpleDest({ ...destA, label: "あ".repeat(31) }), null, "ボタン名が長すぎれば捨てる");
  assert.equal(api.validateSimpleDest({ ...destA, name: "" }), null, "場所名が空なら捨てる");
  assert.equal(api.validateSimpleDest({ ...destA, lat: "abc" }), null, "座標が数値でなければ捨てる");
  assert.equal(api.validateSimpleDest({ ...destA, lat: 91 }), null, "緯度の範囲外は捨てる");
  assert.equal(api.validateSimpleDest({ ...destA, lon: -181 }), null, "経度の範囲外は捨てる");
  // 乗るバス停（任意）：3つ揃って正しければ残り、不正ならバス停
  // だけを落として行き先は受ける。
  assert.deepEqual(api.validateSimpleDest(destBoard), destBoard,
    "乗るバス停が正しければそのまま残る");
  assert.deepEqual(
    api.validateSimpleDest({ ...destBoard, boardLat: "32.8039", boardLon: "130.7079" }),
    destBoard, "乗るバス停の座標も文字列から数値に直す");
  assert.deepEqual(api.validateSimpleDest({ ...destBoard, boardLat: 91 }), destA,
    "乗るバス停の座標が範囲外ならバス停だけ落とす");
  assert.deepEqual(api.validateSimpleDest({ ...destBoard, boardName: "あ".repeat(61) }), destA,
    "乗るバス停の名前が長すぎればバス停だけ落とす");
  assert.deepEqual(api.validateSimpleDest({ ...destA, boardName: "桜町バスターミナル" }), destA,
    "座標の無い乗るバス停は落とす");
  assert.deepEqual(api.validateSimpleDest({ ...destA, boardLat: 32.8, boardLon: 130.7 }), destA,
    "名前の無い乗るバス停は落とす");
}

// --- 並びの検証（parseSimpleDests） ---
{
  const { api } = makeHarness();
  assert.deepEqual(api.parseSimpleDests(null), [], "配列でなければ空");
  assert.deepEqual(api.parseSimpleDests("x"), [], "文字列は空");
  assert.deepEqual(api.parseSimpleDests([destA, { label: "" }, destB]), [destA, destB],
    "不正な件だけ落とす");
  assert.deepEqual(api.parseSimpleDests([destBoard]), [destBoard],
    "乗るバス停付きの行き先もそのまま通る");
  const five = [destA, destB, destA, destB, destA];
  assert.equal(api.parseSimpleDests(five).length, 3, "上限は3件");
}

// --- 保存と読み出し（localStorage） ---
{
  const { api, store } = makeHarness();
  api.saveSimpleDests([destA, destB]);
  assert.deepEqual(api.loadSimpleDests(), [destA, destB], "保存した行き先がそのまま戻る");
  api.saveSimpleDests([destBoard]);
  assert.deepEqual(api.loadSimpleDests(), [destBoard], "乗るバス停も保存されて戻る");
  store.set("kumamoto-bus-simple-dests", "{壊れたJSON");
  assert.deepEqual(api.loadSimpleDests(), [], "保存が壊れていれば空に倒す");
  api.saveSimpleDests([destA, { label: "" }, destB, destA, destB]);
  assert.equal(api.loadSimpleDests().length, 3, "保存時にも検証と上限が効く");
}

// --- リンクの往復（buildDestLinkUrl → 読み解き） ---
{
  const { api } = makeHarness();
  const encode = obj => Buffer.from(JSON.stringify(obj), "utf8").toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  // 新しく作るリンクは圧縮形式（目印 "z" つき）で、旧形式より短い。
  const url = await api.buildDestLinkUrl([destA, destB]);
  const match = /#d=([A-Za-z0-9_-]+)/.exec(url);
  assert.ok(match, "リンクに #d= が付く");
  assert.ok(url.includes("?openExternalBrowser=1#d="),
    "リンクには LINE の標準ブラウザ起動パラメータが付く（ハッシュと両立）");
  assert.ok(match[1].startsWith("z"), "新しいリンクには圧縮形式の目印が付く");
  const oldEncoded = encode({ v: 1, dests: [destA, destB] });
  assert.ok(match[1].length < oldEncoded.length, "圧縮形式は旧形式より短い");
  assert.deepEqual((await api.parseDestLinkDecoded(match[1])).dests, [destA, destB],
    "作ったリンクを開くと行き先がそのまま戻る（日本語のボタン名も含む）");
  assert.equal(api.parseDestLinkPayload(match[1]), null,
    "圧縮形式は同期の読み解きでは受けない（解凍を待つ経路でのみ受ける）");
  const boardUrl = await api.buildDestLinkUrl([destBoard]);
  const boardMatch = /#d=([A-Za-z0-9_-]+)/.exec(boardUrl);
  assert.ok(boardMatch, "乗るバス停付きでもリンクに #d= が付く");
  assert.deepEqual((await api.parseDestLinkDecoded(boardMatch[1])).dests, [destBoard],
    "乗るバス停もリンクで往復する");
  // 旧形式（すでに配られたリンク）は従来どおり同期でも非同期でも読める。
  assert.deepEqual(api.parseDestLinkPayload(oldEncoded), [destA, destB],
    "旧形式のリンクは同期の読み解きでそのまま戻る");
  assert.deepEqual((await api.parseDestLinkDecoded(oldEncoded)).dests, [destA, destB],
    "旧形式のリンクは非同期の読み解きでも戻る");
  assert.equal(api.parseDestLinkPayload("AAAA"), null, "壊れたリンクは null");
  assert.equal(api.parseDestLinkPayload(""), null, "空は null");
  assert.equal(await api.parseDestLinkDecoded("zAAAA"), null, "壊れた圧縮リンクは null");
  assert.equal(api.parseDestLinkPayload(encode({ v: 2, dests: [destA] })), null,
    "版が違うリンクは受けない");
  assert.equal(api.parseDestLinkPayload(encode({ v: 1, dests: [] })), null,
    "行き先が空のリンクは受けない");
  assert.deepEqual(api.parseDestLinkPayload(encode({ v: 1, dests: [destA, { label: "" }] })), [destA],
    "リンクの中の不正な件は落として受ける");
}

// --- ボタン名の短縮（destShortName） ---
{
  const { api } = makeHarness();
  assert.equal(api.destShortName(destA), "市民病院", "末尾の「へ行く」は落とす");
  assert.equal(api.destShortName(destB), "スーパー");
  assert.equal(api.destShortName({ label: "家に帰る", name: "家", lat: 32.8, lon: 130.7 }), "家に帰る",
    "「へ行く」で終わらない名前はそのまま");
}

// --- リンクを開いた側（importDestsFromHash） ---
{
  const { api, store, location, replaced, document } = makeHarness();
  const encode = obj => Buffer.from(JSON.stringify(obj), "utf8").toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  // 旧形式のリンクは従来どおり、その場で取り込まれる。
  location.hash = `#d=${encode({ v: 1, dests: [destA, destB] })}`;
  api.importDestsFromHash();
  assert.deepEqual(api.loadSimpleDests(), [destA, destB], "旧形式リンクの行き先が保存される");
  assert.deepEqual(api.notice(), ["市民病院", "スーパー"], "お知らせの材料（短い名前）が残る");
  assert.equal(api.pending(), null, "旧形式では解凍待ちは残らない");
  // 圧縮形式のリンクは材料だけ控えられ、解凍が終わってから取り込まれる。
  const url = await api.buildDestLinkUrl([destBoard, destB]);
  location.hash = url.slice(url.indexOf("#"));
  api.importDestsFromHash();
  assert.ok(api.pending(), "圧縮形式では解凍待ちの材料が残る");
  assert.deepEqual(api.loadSimpleDests(), [destA, destB], "解凍が終わるまでは保存されない");
  assert.equal(await api.resolvePendingDestLink(), true, "解凍後の取り込みが成立する");
  assert.equal(api.pending(), null, "取り込み後は解凍待ちが消える");
  assert.deepEqual(api.loadSimpleDests(), [destBoard, destB], "乗るバス停付きのリンクも保存される");
  assert.equal(document.documentElement.dataset.simple, "on", "かんたんモードが有効になる");
  assert.equal(store.get("kumamoto-bus-simple"), "on", "次回起動でも かんたんモードが維持される");
  assert.ok(replaced.length >= 1, "リンクは一度だけ処理するようハッシュを消す");
}
{
  // 壊れた圧縮リンクは解凍に失敗し、何も取り込まれない。
  const { api, store, location, document } = makeHarness();
  location.hash = "#d=zAAAA";
  api.importDestsFromHash();
  assert.equal(await api.resolvePendingDestLink(), false, "壊れた圧縮リンクは取り込めない");
  assert.deepEqual(api.loadSimpleDests(), [], "壊れたリンクでは何も保存されない");
  assert.equal(api.notice(), null, "壊れたリンクではお知らせも出ない");
  assert.equal(document.documentElement.dataset.simple, undefined, "モードも変わらない");
  assert.ok(!store.has("kumamoto-bus-simple"), "保存キーも書かれない");
}
{
  const { api, store, location, document } = makeHarness();
  location.hash = "#d=AAAA";
  api.importDestsFromHash();
  assert.deepEqual(api.loadSimpleDests(), [], "壊れたリンクでは何も保存されない");
  assert.equal(api.notice(), null, "壊れたリンクではお知らせも出ない");
  assert.equal(document.documentElement.dataset.simple, undefined, "モードも変わらない");
  assert.ok(!store.has("kumamoto-bus-simple"), "保存キーも書かれない");
}
{
  const { api, location } = makeHarness();
  location.hash = "";
  api.importDestsFromHash();
  assert.equal(api.notice(), null, "リンクが無ければ何もしない");
}

// 変更を断ると、行き先もモードも元のまま。承認しても自宅の指定がなければ残る。
for (const allow of [false, true]) {
  const prompts = [];
  const { api, location, document } = makeHarness({ confirm: message => {
    prompts.push(message);
    return allow;
  } });
  const home = { name: "自宅前", lat: 32.8, lon: 130.7 };
  api.saveSimpleHomeStop(home);
  api.saveSimpleDests([destA]);
  document.documentElement.dataset.simple = "off";
  const url = await api.buildDestLinkUrl([destB]);
  location.hash = url.slice(url.indexOf("#"));
  api.importDestsFromHash();
  await api.resolvePendingDestLink();
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /置き換わります/);
  assert.match(prompts[0], /かんたんモード/);
  assert.deepEqual(api.loadSimpleDests(), [allow ? destB : destA]);
  assert.deepEqual(api.loadSimpleHomeStop(), home);
  assert.equal(document.documentElement.dataset.simple, allow ? "on" : "off");
}

// --- LINE のアプリ内ブラウザ対策 ---
{
  // 通常のブラウザでは案内の材料は立たない。
  const { api, location } = makeHarness();
  const url = await api.buildDestLinkUrl([destA]);
  location.hash = url.slice(url.indexOf("#"));
  api.importDestsFromHash();
  await api.resolvePendingDestLink();
  assert.equal(api.isLineInAppBrowser(), false, "通常の UA は LINE 内ブラウザではない");
  assert.equal(api.lineNotice(), false, "通常のブラウザでは開き直しの案内は出ない");
}
{
  // LINE 内ブラウザ（UA に Line/ を含む）で開くと案内の材料が立つ。
  const lineUa = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Line/14.0.0";
  const { api, location } = makeHarness({ userAgent: lineUa });
  const url = await api.buildDestLinkUrl([destA]);
  location.hash = url.slice(url.indexOf("#"));
  api.importDestsFromHash();
  await api.resolvePendingDestLink();
  assert.equal(api.isLineInAppBrowser(), true, "Line/ を含む UA を検知する");
  assert.equal(api.lineNotice(), true, "LINE 内ブラウザでは開き直しの案内の材料が立つ");
  assert.deepEqual(api.loadSimpleDests(), [destA], "取り込み自体は通常どおり行われる");
}

// --- 自宅のバス停（検証・保存・往復・取り込み） ---
const homeStop = { name: "帯山中学前", lat: 32.81, lon: 130.74 };
{
  const { api } = makeHarness();
  assert.deepEqual(api.validateSimpleHomeStop({ ...homeStop, name: " 帯山中学前 " }), homeStop,
    "自宅のバス停は前後の空白を落として受ける");
  assert.deepEqual(api.validateSimpleHomeStop({ ...homeStop, lat: "32.81", lon: "130.74" }), homeStop,
    "自宅の座標も文字列から数値に直す");
  assert.equal(api.validateSimpleHomeStop(null), null);
  assert.equal(api.validateSimpleHomeStop({ ...homeStop, name: "" }), null, "バス停名が空なら捨てる");
  assert.equal(api.validateSimpleHomeStop({ ...homeStop, name: "あ".repeat(61) }), null, "バス停名が長すぎれば捨てる");
  assert.equal(api.validateSimpleHomeStop({ ...homeStop, lat: 91 }), null, "緯度の範囲外は捨てる");
  assert.equal(api.validateSimpleHomeStop({ ...homeStop, lon: "abc" }), null, "座標が数値でなければ捨てる");
}
{
  const { api, store } = makeHarness();
  api.saveSimpleHomeStop(homeStop);
  assert.deepEqual(api.loadSimpleHomeStop(), homeStop, "保存した自宅のバス停がそのまま戻る");
  api.saveSimpleHomeStop(null);
  assert.equal(api.loadSimpleHomeStop(), null, "null で保存すると消える");
  store.set("kumamoto-bus-simple-home", "{壊れたJSON");
  assert.equal(api.loadSimpleHomeStop(), null, "保存が壊れていれば無しに倒す");
}
{
  const { api } = makeHarness();
  const encode = obj => Buffer.from(JSON.stringify(obj), "utf8").toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  // 行き先0件ではリンクを作らない（本人の決定 2026-12-08：自宅だけを
  // 渡す使い方は廃止。自宅のバス停は行き先への任意の付け足し）。
  assert.equal(await api.buildDestLinkUrl([], homeStop), null,
    "行き先0件（自宅あり）ではリンクを作らない");
  assert.equal(await api.buildDestLinkUrl([]), null,
    "行き先0件ではリンクを作らない");
  // すでに配られた自宅だけの旧リンクは、受け取り側で従来どおり読める。
  const oldHomeOnly = encode({ v: 1, dests: [], home: homeStop });
  assert.equal(api.parseDestLinkPayload(oldHomeOnly), null,
    "自宅だけの旧リンクでは行き先は無い");
  assert.deepEqual(api.parseDestLinkHome(oldHomeOnly), homeStop,
    "自宅だけの旧リンクで自宅が戻る");
  // 行き先＋自宅のリンク：両方往復する。
  const bothUrl = await api.buildDestLinkUrl([destA], homeStop);
  const bothMatch = /#d=([A-Za-z0-9_-]+)/.exec(bothUrl);
  const both = await api.parseDestLinkDecoded(bothMatch[1]);
  assert.deepEqual(both.dests, [destA], "行き先も従来どおり戻る");
  assert.deepEqual(both.home, homeStop, "自宅も一緒に往復する");
  // 旧形式のリンク（自宅つき・自宅なし）も従来どおり読める。
  const oldBoth = encode({ v: 1, dests: [destA], home: homeStop });
  assert.deepEqual(api.parseDestLinkPayload(oldBoth), [destA], "旧形式の行き先が戻る");
  assert.deepEqual(api.parseDestLinkHome(oldBoth), homeStop, "旧形式の自宅が戻る");
  const oldPlain = encode({ v: 1, dests: [destA] });
  assert.equal(api.parseDestLinkHome(oldPlain), null, "自宅の無いリンクでは null");
  assert.equal(api.parseDestLinkHome("AAAA"), null, "壊れたリンクでは自宅も null");
}
{
  const { api, location, document } = makeHarness();
  // すでに配られた自宅だけの旧リンク（従来形式）は、開いた側で
  // その場で取り込まれる（受け取り側は従来どおり）。
  const encode = obj => Buffer.from(JSON.stringify(obj), "utf8").toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const homeOnlyUrl = `https://norukuma.com/#d=${encode({ v: 1, dests: [], home: homeStop })}`;
  location.hash = homeOnlyUrl.slice(homeOnlyUrl.indexOf("#"));
  api.importDestsFromHash();
  assert.equal(api.pending(), null, "従来形式では解凍待ちは残らない");
  assert.deepEqual(api.loadSimpleHomeStop(), homeStop, "自宅だけのリンクで自宅が保存される");
  assert.deepEqual(api.loadSimpleDests(), [], "自宅だけのリンクでは行き先は空のまま");
  assert.equal(api.homeNotice(), "帯山中学前", "自宅のお知らせの材料が残る");
  assert.equal(api.notice(), null, "行き先のお知らせは出ない");
  assert.equal(document.documentElement.dataset.simple, "on", "自宅だけでも かんたんモードが有効になる");
  // 続けて行き先だけのリンクを開いても、自宅は消えない。
  const destUrl = await api.buildDestLinkUrl([destA]);
  assert.ok(!destUrl.includes("#d=z"), "材料が小さいリンクは圧縮形式にしない");
  location.hash = destUrl.slice(destUrl.indexOf("#"));
  api.importDestsFromHash();
  await api.resolvePendingDestLink();
  assert.deepEqual(api.loadSimpleDests(), [destA], "行き先が保存される");
  assert.deepEqual(api.loadSimpleHomeStop(), homeStop, "行き先だけのリンクで自宅は消えない");
}

// --- 圧縮が使えない環境 ---
{
  // 作る側に圧縮の仕組みが無ければ、従来形式のリンクを作る。
  const { api } = makeHarness({ compression: undefined });
  const url = await api.buildDestLinkUrl([destA, destB]);
  const match = /#d=([A-Za-z0-9_-]+)/.exec(url);
  assert.ok(match, "圧縮が無くてもリンクは作れる");
  assert.ok(!match[1].startsWith("z"), "圧縮が無い時は従来形式で作る");
  assert.deepEqual(api.parseDestLinkPayload(match[1]), [destA, destB],
    "従来形式のリンクはそのまま往復する");
}
{
  // 開く側に解凍の仕組みが無ければ、圧縮リンクは黙って無視される
  // （旧形式のリンクは従来どおり取り込める）。
  const { api, location } = makeHarness({ decompression: undefined });
  const url = await api.buildDestLinkUrl([destA, destB]);
  assert.ok(url.includes("#d=z"), "材料が大きいリンクは圧縮形式で作られる");
  location.hash = url.slice(url.indexOf("#"));
  api.importDestsFromHash();
  assert.equal(await api.resolvePendingDestLink(), false,
    "解凍の仕組みが無い環境では圧縮リンクは取り込めない");
  assert.deepEqual(api.loadSimpleDests(), [], "何も保存されない");
}

// --- 行きたい場所の長押し削除 ---
{
  const { api, store } = makeHarness();
  const sameLabel = { ...destB, label: destA.label };
  api.saveSimpleDests([destA, sameLabel]);

  function element(tag, textContent, className) {
    const handlers = {};
    return {
      tag, textContent, className, children: [],
      append(...children) { this.children.push(...children); },
      replaceChildren() { this.children = []; },
      addEventListener(type, handler) { handlers[type] = handler; },
      setAttribute(name, value) { this[name] = value; },
      emit(type, event) {
        const handler = handlers[type] ?? this[`on${type}`];
        handler(event);
      },
    };
  }

  const wrap = {};
  const list = element("div");
  const voice = { scrollIntoView() {} };
  const usual = element("div");
  const destToggle = element("button");
  const stopToggle = element("button");
  const nodes = {
    "simple-home": { querySelector: () => null },
    "simple-dests": wrap,
    "simple-dest-list": list,
    "simple-usual-card": {},
    "simple-usual": usual,
    "simple-dest-delete": destToggle,
    "simple-usual-delete": stopToggle,
    "simple-voice": voice,
  };
  const stopNames = [];
  const openedStops = [];
  const removedStops = [];
  const pending = [];
  const opened = [];
  let now = 1000;
  const { renderSimpleViews, setView } = new Function(
    "$", "element", "loadSimpleDests", "saveSimpleDests", "Date", "setTimeout", "simpleVoiceShowPlace",
    "usualNames", "removeUsual", "simpleOpenStop",
    `
    function selectBottomTab() {}
    const data = {};
    let simpleMode = true, simpleView = "home";
    let simpleDeleteConfirm, simpleDestDeleteConfirm, simpleDestNotice, simpleHomeNotice;
    let simpleStopDeleteMode = false, simpleDestDeleteMode = false;
    let simpleVoiceRequest = 0;
    function stopSpeech() {}
    function paintSimpleDutyButton() {}
    function paintSimpleHomeStop() {}
    function renderSimpleDepartures() {}
    ` +
    [
      "renderSimpleViews", "renderSimpleHome", "paintSimpleDests", "resetSimpleDeleteModes",
      "attachSimpleStopPress", "attachSimplePress", "simpleDeleteConfirmBox",
    ].map(sliceFunction).join("") +
    "return { renderSimpleViews, setView(view) { simpleView = view; renderSimpleViews(); } };",
  )(id => nodes[id] ?? (id === "simple-dest-notice" ? null : nodes[id] = {}),
    element, api.loadSimpleDests, api.saveSimpleDests,
    { now: () => now }, (fn, delay) => pending.push({ fn, delay }),
    place => opened.push(place.name), () => stopNames,
    name => { removedStops.push(name); stopNames.splice(stopNames.indexOf(name), 1); },
    name => openedStops.push(name));

  renderSimpleViews();
  assert.equal(destToggle.hidden, false);
  assert.equal(stopToggle.hidden, true);
  assert.equal(nodes["simple-usual-card"].hidden, true);
  const point = { clientX: 20, clientY: 20 };
  const button = list.children[1];
  let contextMenuSuppressed = false;
  button.emit("contextmenu", { preventDefault() { contextMenuSuppressed = true; } });
  assert.ok(contextMenuSuppressed);

  for (const interruption of ["pointermove", "pointercancel"]) {
    button.emit("pointerdown", point);
    now += 500;
    button.emit(interruption, { ...point, clientX: 31 });
    button.emit("pointerup");
    assert.equal(pending.length, 0, "移動とキャンセルでは削除確認を出さない");
  }

  button.emit("pointerdown", point);
  now += 499;
  button.emit("pointerup");
  button.emit("click");
  assert.deepEqual(opened, [destB.name], "短いタップで行き方を開く");
  setView("home");

  function confirmLongPress(target) {
    target.emit("pointerdown", point);
    now += 500;
    target.emit("pointerup");
    target.emit("click");
    assert.ok(list.children.includes(target), "指を離した直後はボタンが残る");
    assert.deepEqual(opened, [destB.name], "長押し直後の click では行き方を開かない");
    const { fn, delay } = pending.shift();
    assert.equal(delay, 50);
    fn();
  }

  confirmLongPress(list.children[1]);
  let confirmation = list.children[1];
  assert.equal(list.children[0].className, "simple-dest-btn");
  assert.equal(confirmation.className, "simple-del-confirm");
  assert.equal(confirmation.children[0].textContent, `${destA.label}を消しますか？`);
  confirmation.children[1].children[1].emit("click");
  assert.deepEqual(api.loadSimpleDests(), [destA, sameLabel], "やめるでは保存内容を維持する");

  confirmLongPress(list.children[1]);
  confirmation = list.children[1];
  confirmation.children[1].children[0].emit("click");
  assert.deepEqual(JSON.parse(store.get("kumamoto-bus-simple-dests")), [destA],
    "同じ表示名でも長押しした行き先だけを保存から消す");
  assert.equal(wrap.hidden, false);

  confirmLongPress(list.children[0]);
  list.children[0].children[1].children[0].emit("click");
  assert.deepEqual(JSON.parse(store.get("kumamoto-bus-simple-dests")), []);
  assert.equal(wrap.hidden, true, "最後の行き先を消すとセクションを隠す");
  assert.equal(destToggle.hidden, true);

  // 区画ごとのボタンから、既存の確認と削除に進む。
  api.saveSimpleDests([destA, sameLabel]);
  stopNames.push("桜町バスターミナル", "通町筋");
  setView("home");
  assert.equal(destToggle.hidden, false);
  assert.equal(stopToggle.hidden, false);
  const pressed = toggle => toggle["aria-pressed"];
  for (const section of [
    { toggle: destToggle, other: stopToggle, items: list, label: destA.label,
      assertSaved: deleted => assert.deepEqual(api.loadSimpleDests(), deleted ? [sameLabel] : [destA, sameLabel]) },
    { toggle: stopToggle, other: destToggle, items: usual, label: stopNames[0],
      assertSaved: deleted => assert.deepEqual(removedStops, deleted ? ["桜町バスターミナル"] : []) },
  ]) {
    const { toggle, other, items, label, assertSaved } = section;
    toggle.emit("click");
    renderSimpleViews();
    assert.equal(pressed(toggle), "true", "再描画しても消す用モードが続く");
    assert.equal(pressed(other), "false", "もう一方の区画は通常のまま");
    toggle.emit("click");
    assert.equal(pressed(toggle), "false");
    assert.notEqual(items.children[0].className, "simple-del-confirm");

    toggle.emit("click");
    setView("departures");
    setView("home");
    assert.equal(pressed(toggle), "false", "ホームに戻った時は通常に戻る");

    for (const choice of [1, 0]) {
      toggle.emit("click");
      items.children[0].emit("click");
      const [question, actions] = items.children[0].children;
      assert.equal(question.textContent, `${label}を消しますか？`);
      assert.deepEqual(opened, [destB.name], "削除対象のタップで行き方を開かない");
      assert.deepEqual(openedStops, [], "削除対象のタップでバス停を開かない");
      actions.children[choice].emit("click");
      assert.equal(pressed(toggle), "false");
      assertSaved(choice === 0);
    }
  }
  assert.equal(nodes["simple-usual-card"].hidden, false, "残り1件なら見出しも表示する");
  stopToggle.emit("click");
  usual.children[0].emit("click");
  usual.children[0].children[1].children[0].emit("click");
  assert.equal(nodes["simple-usual-card"].hidden, true);
  assert.equal(stopToggle.hidden, true, "最後のバス停を消すと削除ボタンを隠す");
}

for (const [toggleId, listId, label] of [
  ["simple-dest-delete", "simple-dest-list", "行き先を編集"], ["simple-usual-delete", "simple-usual", "バス停を編集"],
]) {
  assert.match(pageHtml, new RegExp(
    `<button[^>]*id="${toggleId}"[^>]*hidden>${label}</button>\\s*<div id="${listId}">`,
  ));
}

// --- 番号ポップアップ ---
const css = await readFile(new URL("../public/style.css", import.meta.url), "utf8");
assert.match(css, /\.simple-code-status\s*\{[^}]*min-height:\s*5\.85rem;/);
assert.match(css, /\.simple-code-key,\s*#simple-code-close\s*\{\s*touch-action:\s*manipulation;/);
assert.match(pageHtml, /<p id="simple-code-status" class="simple-code-status" role="status"><\/p>/);

// --- 画面と配線の存在 ---
for (const id of [
  "simple-dests", "simple-dest-list", "simple-dest-notice", "simple-dest-notice-names",
  "simple-dest-notice-title", "simple-home-stop", "simple-home-stop-body",
  "bottom-create", "create-view", "create-title", "family-step1", "family-step2",
  "family-form", "family-query", "family-status", "family-results", "family-picked",
  "family-to-names", "family-names", "family-prepare-handoff", "family-handoff-options",
  "family-edit", "family-qr-box", "family-qr-canvas", "family-qr-status", "family-back",
]) {
  assert.ok(pageHtml.includes(`id="${id}"`), `id="${id}" が index.html にない`);
}
const createView = pageHtml.match(/<main id="create-view"[^]*?<\/main>/)[0];
assert.doesNotMatch(createView, /family-note/);
assert.match(css, /body:not\(\.simple-mode\):has\(#create-view:not\(\[hidden\]\)\)[^{]*\{\s*padding-bottom: var\(--bottom-bar-space\);/);
// リンクの文字列そのものは画面に出さない（出すのはボタンだけ）。
assert.ok(!pageHtml.includes('id="family-link-url"'), "リンク文字列の表示欄が残っている");
assert.ok(!simpleJs.includes('$("family-link-url")'), "リンク文字列を画面に書いている");
// 渡し方は QR と番号の2本（2026-12-08 本人決定）。リンクを送る
// 導線（LINE送信・コピー）は廃止し、QR の中身はリンクと同じ URL。
assert.ok(!pageHtml.includes('id="family-line"'), "LINEで送るボタンが残っている");
assert.ok(!pageHtml.includes('id="family-copy"'), "リンクのコピーボタンが残っている");
assert.ok(!pageHtml.includes("LINEで送る"), "「LINEで送る」の文言が残っている");
assert.ok(!simpleJs.includes("https://line.me/R/msg/text/?"), "LINE送信の配線が残っている");
assert.ok(!pageHtml.includes("QRを見せる"));
assert.ok(pageHtml.includes("渡す画面へ"));
assert.ok(simpleJs.includes("qrMatrixForText(familyQrUrl)"),
  "QR の中身がリンクと同じ URL になっていない");
// かんたんホームでは行きたい場所が いつものバス停より上に出る。
{
  const homeAt = pageHtml.indexOf('id="simple-home"');
  const destAt = pageHtml.indexOf('id="simple-dests"', homeAt);
  const usualAt = pageHtml.indexOf("<h2>いつものバス停</h2>", homeAt);
  assert.ok(destAt > homeAt && destAt < usualAt, "行きたい場所は いつものバス停より上");
}
// 本人側：ボタンは保存済みの行き先から描かれ、タップは声の行き方と
// 同じ大きな表示へつながる。
assert.ok(simpleJs.includes("paintSimpleDests();"), "かんたんホームで行き先ボタンが描かれていない");
assert.ok(simpleJs.includes("loadSimpleDests()"), "保存済みの行き先を読んでいない");
assert.ok(simpleJs.includes("simpleVoiceShowPlace("), "行き方の大きな表示につながっていない");
assert.ok(simpleJs.includes("simpleDestNotice.join(\"と、\")"), "お知らせ文の組み立てがない");
assert.ok(simpleJs.includes('simpleView = "voice";'), "タップで声の結果画面へ移らない");
// 家族側：検索→名前決め→渡す準備→QR・番号 の配線。
assert.ok(simpleJs.includes("searchLocalPlaces(query)"), "家族画面の行き先検索がない");
assert.ok(simpleJs.includes("poiCategoryKeyForQuery(query)"), "家族画面で業種の言葉が効いていない");
assert.ok(simpleJs.includes("categoryWordCandidates(categoryKey)"), "家族画面にカテゴリ一覧の合成がない");
assert.ok(simpleJs.includes("mergeCategoryWordResults(exact, categoryResults)"), "家族画面で完全一致が先に置かれていない");
assert.ok(simpleJs.includes("buildDestLinkUrl(dests)"),
  "渡す中身（URL）の組み立てがない");
assert.ok(simpleJs.includes("SIMPLE_DESTS_MAX"), "家族画面の上限が共通の上限を見ていない");
// 乗るバス停（任意）：家族側で探して決め、リンクに同梱し、本人側は
// 決めてあればそこから乗る。
assert.ok(simpleJs.includes("familySearchBoardStops"), "家族画面の乗るバス停検索がない");
assert.ok(simpleJs.includes("乗るバス停（任意）："), "乗るバス停の欄がない");
assert.ok(simpleJs.includes("boardName: board.name"), "リンクに乗るバス停が入っていない");
assert.ok(simpleJs.includes("familyBoardFor(dest)"), "リンクの乗るバス停が行き先ごとの指定で組み立てられていない");
assert.ok(simpleJs.includes("dest.boardName ?? null"), "ボタン押下で乗るバス停が渡っていない");
assert.ok(simpleJs.includes("boardStopName"), "行き方の出発地に乗るバス停が効いていない");
// 取り込みは設定の取り込みより先（ハッシュを消される前に処理する）。
assert.ok(coreJs.includes("importDestsFromHash();\nimportSettingsFromHash();"),
  "行き先の取り込みが設定の取り込みより前に呼ばれていない");
// 圧縮形式：作る側は圧縮を待ち、開く側は初期化の後に解凍して取り込む。
assert.ok(coreJs.includes("destLinkCompressedPrefix"), "圧縮形式の目印がない");
assert.ok(coreJs.includes("new CompressionStream(\"gzip\")"), "gzip 圧縮の経路がない");
assert.ok(coreJs.includes("new DecompressionStream(\"gzip\")"), "gzip 解凍の経路がない");
assert.ok(simpleJs.includes("await buildDestLinkUrl(dests)"),
  "リンク作成が圧縮（非同期）を待っていない");
assert.ok(simpleJs.includes("resolvePendingDestLink()"),
  "圧縮リンクの後取り込みが配線されていない");
// 作る側は自宅を含めず、受け取り側は保存済みの自宅を表示する。
assert.doesNotMatch(simpleJs, /renderFamilyHome|familyHomeStop|familySentHome/);
assert.ok(simpleJs.includes("await createHandoffCode(sentDests)"));
assert.ok(simpleJs.includes("paintSimpleHomeStop();"), "かんたんホームで自宅のバス停が描かれていない");
assert.ok(simpleJs.includes("loadSimpleHomeStop()"), "保存済みの自宅のバス停を読んでいない");
assert.ok(simpleJs.includes("simpleOpenStop(stop.name)"), "自宅ボタンからバス停が開かない");
{
  const homeAt = pageHtml.indexOf('id="simple-home"');
  const homeStopAt = pageHtml.indexOf('id="simple-home-stop"', homeAt);
  const destAt = pageHtml.indexOf('id="simple-dests"', homeAt);
  assert.ok(homeStopAt > homeAt && homeStopAt < destAt, "自宅のバス停は行きたい場所より上（ホーム先頭側）");
}

// --- 起動直後のホーム描画（home.js 未読み込みでも止まらない） ---
// simple.js は home.js より先に読み込まれるため、かんたんモードが
// 有効な状態で開くと、起動直後の renderSimpleHome では home.js の
// 描画関数がまだ無い。以前はここで例外になり、simple.js の残りの
// 初期化（圧縮リンクの取り込み）が止まって、圧縮リンクが黙って
// 捨てられていた（v233 の実機不具合）。未定義の間は飛ばし、
// 行き先ボタンの描画まで到達することを固定する。
function makeRenderHomeHarness(homeFns) {
  const calls = [];
  const record = name => () => { calls.push(name); };
  const box = { replaceChildren: () => {}, append: () => {} };
  const homeEl = { querySelector: () => null };
  const deleteToggle = { setAttribute() {} };
  const nodes = { "simple-usual-card": {}, "simple-usual": box, "simple-home": homeEl, "simple-usual-delete": deleteToggle };
  const $ = id => nodes[id];
  const factory = new Function(
    "$", "data", "element",
    "paintSimpleDutyButton", "paintSimpleBousai",
    "paintSimpleShelter", "paintSimpleKansui", "paintSimpleDests", "paintSimpleHomeStop",
    "let simpleDeleteConfirm = null, simpleStopDeleteMode = false;\n" +
    sliceFunction("renderSimpleHome") +
    "\nreturn { renderSimpleHome };",
  );
  const api = factory(
    $, null, () => ({}),
    record("paintSimpleDutyButton"),
    homeFns.paintSimpleBousai, homeFns.paintSimpleShelter, homeFns.paintSimpleKansui,
    record("paintSimpleDests"), record("paintSimpleHomeStop"),
  );
  return { api, calls, card: nodes["simple-usual-card"] };
}
{
  // home.js の関数がまだ無い状態：例外なく、行き先ボタンまで描く。
  const { api, calls, card } = makeRenderHomeHarness({});
  api.renderSimpleHome();
  assert.equal(card.hidden, true);
  assert.deepEqual(calls, ["paintSimpleDutyButton", "paintSimpleDests", "paintSimpleHomeStop"],
    "home.js の描画が未定義でも、行き先ボタンの描画まで到達する");
}
{
  // home.js の関数が揃った状態：従来どおり全部が順に呼ばれる。
  const record = (calls, name) => () => { calls.push(name); };
  const calls = [];
  const { api } = makeRenderHomeHarness({
    paintSimpleBousai: record(calls, "paintSimpleBousai"),
    paintSimpleShelter: record(calls, "paintSimpleShelter"),
    paintSimpleKansui: record(calls, "paintSimpleKansui"),
  });
  api.renderSimpleHome();
  assert.deepEqual(calls, [
    "paintSimpleBousai", "paintSimpleShelter", "paintSimpleKansui",
  ], "home.js の描画が揃えば従来どおり呼ばれる");
}
// 圧縮リンクの取り込みは、初期描画より先に仕掛け、失敗を握りつぶす
// （取り込みの成否がホーム描画に影響しないことの配線固定）。
{
  const pendingAt = simpleJs.indexOf("if (pendingDestLink) {");
  const applyAt = simpleJs.indexOf("applySimpleMode(document.documentElement.dataset.simple");
  assert.ok(pendingAt >= 0 && applyAt > pendingAt,
    "圧縮リンクの取り込みが初期描画より後に置かれている");
  const tail = simpleJs.slice(pendingAt, applyAt);
  assert.ok(tail.includes("resolvePendingDestLink()"), "末尾で圧縮リンクの取り込みが配線されていない");
  assert.ok(tail.includes(".catch("), "取り込みの失敗を握りつぶしていない");
  for (const name of ["paintSimpleBousai", "paintSimpleShelter", "paintSimpleKansui"]) {
    assert.ok(simpleJs.includes(`typeof ${name} === "function"`), `${name} の未定義ガードがない`);
  }
}

console.log("test-simpledests: OK（検証・保存・往復・取り込み・配線）");
