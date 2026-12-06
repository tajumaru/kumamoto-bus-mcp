// かんたんモードの「行きたい場所ボタン」と家族が用意する流れの
// テスト。リンクの検証・保存（壊れたリンクを黙って捨てる、上限3件）、
// リンクの往復（作る→開く→保存される）、取り込み時の かんたん
// モード有効化とお知らせの材料、ボタン名の短縮を検証する。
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
// 行き先まわりの関数群を評価するハーネス。
function makeHarness() {
  const store = new Map();
  const localStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key),
  };
  const location = { hash: "", href: "https://norukuma.com/", pathname: "/", search: "" };
  const replaced = [];
  const history = { replaceState: (...args) => replaced.push(args) };
  const document = { documentElement: { dataset: {} } };
  const factory = new Function(
    "localStorage", "location", "history", "document",
    sliceConst("simpleDestsKey") +
    sliceConst("SIMPLE_DESTS_MAX") +
    "let destImportNotice = null;\n" +
    sliceFunction("encodeSettingsText") +
    sliceFunction("decodeSettingsText") +
    sliceFunction("validateSimpleDest") +
    sliceFunction("parseSimpleDests") +
    sliceFunction("loadSimpleDests") +
    sliceFunction("saveSimpleDests") +
    sliceFunction("destShortName") +
    sliceFunction("buildDestLinkUrl") +
    sliceFunction("parseDestLinkPayload") +
    sliceFunction("importDestsFromHash") +
    "\nreturn { validateSimpleDest, parseSimpleDests, loadSimpleDests, saveSimpleDests," +
    " destShortName, buildDestLinkUrl, parseDestLinkPayload, importDestsFromHash," +
    " notice: () => destImportNotice };",
  );
  return { api: factory(localStorage, location, history, document), store, location, replaced, document };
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

// --- リンクの往復（buildDestLinkUrl → parseDestLinkPayload） ---
{
  const { api } = makeHarness();
  const url = api.buildDestLinkUrl([destA, destB]);
  const match = /#d=([A-Za-z0-9_-]+)/.exec(url);
  assert.ok(match, "リンクに #d= が付く");
  assert.deepEqual(api.parseDestLinkPayload(match[1]), [destA, destB],
    "作ったリンクを開くと行き先がそのまま戻る（日本語のボタン名も含む）");
  const boardUrl = api.buildDestLinkUrl([destBoard]);
  const boardMatch = /#d=([A-Za-z0-9_-]+)/.exec(boardUrl);
  assert.ok(boardMatch, "乗るバス停付きでもリンクに #d= が付く");
  assert.deepEqual(api.parseDestLinkPayload(boardMatch[1]), [destBoard],
    "乗るバス停もリンクで往復する");
  assert.equal(api.parseDestLinkPayload("AAAA"), null, "壊れたリンクは null");
  assert.equal(api.parseDestLinkPayload(""), null, "空は null");
  const encode = obj => Buffer.from(JSON.stringify(obj), "utf8").toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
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
  const url = api.buildDestLinkUrl([destA, destB]);
  location.hash = url.slice(url.indexOf("#"));
  api.importDestsFromHash();
  assert.deepEqual(api.loadSimpleDests(), [destA, destB], "リンクの行き先が保存される");
  assert.deepEqual(api.notice(), ["市民病院", "スーパー"], "お知らせの材料（短い名前）が残る");
  const boardUrl = api.buildDestLinkUrl([destBoard]);
  location.hash = boardUrl.slice(boardUrl.indexOf("#"));
  api.importDestsFromHash();
  assert.deepEqual(api.loadSimpleDests(), [destBoard], "乗るバス停付きのリンクも保存される");
  assert.equal(document.documentElement.dataset.simple, "on", "かんたんモードが有効になる");
  assert.equal(store.get("kumamoto-bus-simple"), "on", "次回起動でも かんたんモードが維持される");
  assert.ok(replaced.length >= 1, "リンクは一度だけ処理するようハッシュを消す");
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

// --- 画面と配線の存在 ---
for (const id of [
  "simple-dests", "simple-dest-list", "simple-dest-notice", "simple-dest-notice-names",
  "family-dest-open", "family-modal", "family-close", "family-step1", "family-step2",
  "family-form", "family-query", "family-status", "family-results", "family-picked",
  "family-to-names", "family-names", "family-make-link", "family-link-box",
  "family-line", "family-copy", "family-copy-status", "family-back",
]) {
  assert.ok(pageHtml.includes(`id="${id}"`), `id="${id}" が index.html にない`);
}
// リンクの文字列そのものは画面に出さない（出すのはボタンだけ）。
assert.ok(!pageHtml.includes('id="family-link-url"'), "リンク文字列の表示欄が残っている");
assert.ok(!simpleJs.includes('$("family-link-url")'), "リンク文字列を画面に書いている");
// コピーは☆と同じ 44px のアイコンボタンで、機能は今までどおり。
assert.ok(pageHtml.includes('id="family-copy" class="icon-btn family-copy-btn"'),
  "コピーがアイコンボタンになっていない");
assert.ok(pageHtml.includes('aria-label="リンクをコピー"'), "コピーボタンの名前がない");
assert.ok(simpleJs.includes("navigator.clipboard.writeText(familyLinkUrl)"),
  "コピーの中身が変わっている");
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
// 家族側：検索→名前決め→リンク作成→LINE の配線。
assert.ok(simpleJs.includes("searchLocalPlaces(query)"), "家族画面の行き先検索がない");
assert.ok(simpleJs.includes("poiCategoryKeyForQuery(query)"), "家族画面で業種の言葉が効いていない");
assert.ok(simpleJs.includes("categoryWordCandidates(categoryKey)"), "家族画面にカテゴリ一覧の合成がない");
assert.ok(simpleJs.includes("mergeCategoryWordResults(exact, categoryResults)"), "家族画面で完全一致が先に置かれていない");
assert.ok(simpleJs.includes("buildDestLinkUrl(dests)"), "送るリンクの組み立てがない");
assert.ok(simpleJs.includes("https://line.me/R/msg/text/?"), "LINEで送る導線がない");
assert.ok(simpleJs.includes("SIMPLE_DESTS_MAX"), "家族画面の上限が共通の上限を見ていない");
// 乗るバス停（任意）：家族側で探して決め、リンクに同梱し、本人側は
// 決めてあればそこから乗る。
assert.ok(simpleJs.includes("familySearchBoardStops"), "家族画面の乗るバス停検索がない");
assert.ok(simpleJs.includes("乗るバス停を決める（任意）"), "乗るバス停の欄がない");
assert.ok(simpleJs.includes("boardName: dest.boardName"), "リンクに乗るバス停が入っていない");
assert.ok(simpleJs.includes("dest.boardName ?? null"), "ボタン押下で乗るバス停が渡っていない");
assert.ok(simpleJs.includes("boardStopName"), "行き方の出発地に乗るバス停が効いていない");
// 取り込みは設定の取り込みより先（ハッシュを消される前に処理する）。
assert.ok(coreJs.includes("importDestsFromHash();\nimportSettingsFromHash();"),
  "行き先の取り込みが設定の取り込みより前に呼ばれていない");

console.log("test-simpledests: OK（検証・保存・往復・取り込み・配線）");
