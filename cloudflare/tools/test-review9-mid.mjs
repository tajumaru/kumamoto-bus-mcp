// 監査第9弾「中」6件の回帰テスト（2026-12-08）。
// 1. 家族画面：URL作成・番号発行の途中で閉じる／選び直すと、古い
//    結果が新しい準備を消したり、QRと番号で別の行き先が渡ったり
//    しないこと。
// 2. 番号受け取り中に閉じても、届いた行き先は保存され、別の画面の
//    スクロール固定を余分に解除しないこと。開き直した画面の数字や
//    案内を、前の受け取りの完了が触らないこと。
// 3. 番号の期限（Worker）：掃除の前後で 410 が 404 に化けず、
//    受け取り済みは元の期限を過ぎたら 404 になること。
// 4. かんたん画面の深夜バス：選んだ便そのものが開くこと（見つから
//    なければバス停の発車案内のまま）。
// 5. 通常画面の深夜バス：読み込み中に別の行を押すと、後から押した
//    便だけが開くこと。途中でモードを切り替えたら開かないこと。
// 6. 家族画面の検索：連続検索・近くのバス停の待ちの間に名前検索が
//    挟まった場合・行き先の並びが変わった場合に、古い結果が新しい
//    欄を上書きしないこと。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { HandoffStore, HANDOFF_TTL_MS, HANDOFF_EXPIRED_NOTICE_MS } from "../src/worker.js";

const simpleJs = await readFile(new URL("../public/js/simple.js", import.meta.url), "utf8");
const homeJs = await readFile(new URL("../public/js/home.js", import.meta.url), "utf8");
const coreJs = await readFile(new URL("../public/js/core.js", import.meta.url), "utf8");
const departuresJs = await readFile(new URL("../public/js/departures.js", import.meta.url), "utf8");

function sliceFunctionFrom(src, name) {
  let start = src.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} が無い`);
  if (src.slice(start - 6, start) === "async ") start -= 6;
  return src.slice(start, src.indexOf("\n}\n", start) + 3);
}
function sliceDeclFrom(src, prefix) {
  const start = src.indexOf(prefix);
  assert.ok(start >= 0, `${prefix} が無い`);
  return src.slice(start, src.indexOf("\n", start) + 1);
}
function sliceHandler(src, id) {
  const start = src.indexOf(`$("${id}").addEventListener`);
  assert.ok(start >= 0, `${id} の配線が無い`);
  return src.slice(start, src.indexOf("\n});\n", start) + 5);
}
const deferred = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};

// ============================================================
// 3. Worker：番号の期限まわり
// ============================================================
class FakeStorage {
  alarmAt = null;
  async getAlarm() { return this.alarmAt; }
  async setAlarm(at) { this.alarmAt = at; }
  async deleteAlarm() { this.alarmAt = null; }
  constructor() { this.map = new Map(); }
  async get(key) { return this.map.get(key); }
  async put(key, value) {
    if (typeof key === "object") {
      for (const [k, v] of Object.entries(key)) this.map.set(k, v);
    } else this.map.set(key, value);
  }
  async delete(keys) {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.map.delete(key);
  }
  async list({ prefix } = {}) {
    const out = new Map();
    for (const [k, v] of this.map) if (!prefix || k.startsWith(prefix)) out.set(k, v);
    return out;
  }
}
const post = (store, path, body) => store.fetch(new Request(`https://example.test${path}`, {
  method: "POST",
  headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" },
  body: JSON.stringify(body ?? {}),
}));
const payload = { v: 1, dests: [{ name: "熊本市民病院", lat: 32.79, lon: 130.72 }], home: null };
const dests = payload;

assert.equal(HANDOFF_TTL_MS, 10 * 60 * 1000, "受け取れる期限は10分");
assert.equal(HANDOFF_EXPIRED_NOTICE_MS, 10 * 60 * 1000, "期限切れの案内は期限の後さらに10分");

// 発行の時点で、期限切れ案内の控え（墓標）が書かれる。
{
  const storage = new FakeStorage();
  const store = new HandoffStore({ storage });
  const res = await post(store, "/api/handoff", payload);
  assert.equal(res.status, 200);
  const { code, expiresAt } = await res.json();
  const tomb = storage.map.get(`x:${code}`);
  assert.ok(tomb, "発行時に期限切れ案内の控えが無い");
  assert.ok(Math.abs(tomb.expiresAt - (expiresAt + HANDOFF_EXPIRED_NOTICE_MS)) < 2000,
    "控えの期限が「受け取れる期限＋10分」になっていない");
  assert.ok(storage.map.get(`c:${code}`), "番号の本体が無い");
}
// 掃除（次の発行）で本体が物理削除された後も、期限切れは 410 のまま。
{
  const storage = new FakeStorage();
  const store = new HandoffStore({ storage });
  const a = await (await post(store, "/api/handoff", payload)).json();
  const rec = storage.map.get(`c:${a.code}`);
  storage.map.set(`c:${a.code}`, { ...rec, expiresAt: Date.now() - 1000 });
  await post(store, "/api/handoff", payload); // 発行時の掃除が走る
  assert.equal(storage.map.get(`c:${a.code}`), undefined, "掃除で期限切れの本体が消えていない");
  const claim = await post(store, "/api/handoff/claim", { code: a.code });
  assert.equal(claim.status, 410, "掃除の後に期限切れが 404 に化けている");
  assert.equal((await claim.json()).error, "expired");
}
// 期限切れの案内期間も過ぎたら 404（知らない番号と同じ）。
{
  const storage = new FakeStorage();
  const store = new HandoffStore({ storage });
  const a = await (await post(store, "/api/handoff", payload)).json();
  // 本体はアラームで物理的に消えた状態を再現し、控えも期限切れにする。
  storage.map.delete(`c:${a.code}`);
  const tomb = storage.map.get(`x:${a.code}`);
  storage.map.set(`x:${a.code}`, { ...tomb, expiresAt: Date.now() - 1000 });
  const claim = await post(store, "/api/handoff/claim", { code: a.code });
  assert.equal(claim.status, 404, "案内期間を過ぎても 410 のままになっている");
  assert.equal((await claim.json()).error, "not_found");
}
// 期限切れの受け取りを繰り返しても 410 が続く（本体削除後も控えで判定）。
{
  const storage = new FakeStorage();
  const store = new HandoffStore({ storage });
  const a = await (await post(store, "/api/handoff", payload)).json();
  const rec = storage.map.get(`c:${a.code}`);
  storage.map.set(`c:${a.code}`, { ...rec, expiresAt: Date.now() - 1000 });
  assert.equal((await post(store, "/api/handoff/claim", { code: a.code })).status, 410);
  assert.equal((await post(store, "/api/handoff/claim", { code: a.code })).status, 410,
    "2回目の期限切れが 404 に化けている");
}
// 受け取り済みは元の期限まで「使用済み」、過ぎたら 404。
{
  const storage = new FakeStorage();
  const store = new HandoffStore({ storage });
  const a = await (await post(store, "/api/handoff", payload)).json();
  assert.equal((await post(store, "/api/handoff/claim", { code: a.code })).status, 200);
  const again = await post(store, "/api/handoff/claim", { code: a.code });
  assert.equal(again.status, 409);
  assert.equal((await again.json()).error, "used");
  const used = storage.map.get(`u:${a.code}`);
  storage.map.set(`u:${a.code}`, { ...used, expiresAt: Date.now() - 1000 });
  const late = await post(store, "/api/handoff/claim", { code: a.code });
  assert.equal(late.status, 404, "使用済みの控えが元の期限を過ぎても残っている");
}

// ============================================================
// 家族画面・番号画面の実挙動ハーネス（simple.js の実物を切り出す）
// ============================================================
class FakeEl {
  constructor(tag) {
    this.tagName = tag; this.children = []; this.listeners = {};
    this.disabled = false; this.textContent = ""; this.className = "";
    this.value = ""; this.hidden = false;
  }
  append(...kids) { this.children.push(...kids); }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  setAttribute() {}
}
function makeDollar() {
  const els = new Map();
  const $ = id => {
    if (!els.has(id)) {
      const slots = Array.from({ length: 4 }, () => ({ textContent: "", classList: { toggle() {} } }));
      els.set(id, {
        hidden: false, disabled: false, textContent: "", value: "", href: "",
        listeners: {},
        addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
        replaceChildren() {},
        setAttribute() {},
        querySelector: () => ({ focus() {} }),
        querySelectorAll: () => slots,
        slots,
      });
    }
    return els.get(id);
  };
  return { $, els };
}
function makeSimpleHarness(overrides = {}) {
  const { $, els } = makeDollar();
  const element = (tag, content, className) => {
    const el = new FakeEl(tag);
    if (content != null) el.textContent = String(content);
    if (className) el.className = className;
    return el;
  };
  const documentStub = { createElement: tag => new FakeEl(tag) };
  const factory = new Function(
    "$", "document", "element", "setTimeout", "clearTimeout",
    "buildDestLinkUrl", "createHandoffCode", "claimHandoffCode",
    "searchLocalPlaces", "familyLocateNearbyStops", "familySearchBoardStops",
    `
    const applyCalls = [];
    const qrMatrixForText = () => null;
    let destImportNotice = null; let homeImportNotice = null; let lineImportNotice = false;
    const simpleMode = true; let simpleView = "qr";
    let simpleDestNotice = null; let simpleHomeNotice = null; let simpleLineNotice = false;
    const counts = { views: 0, unlocks: 0, locks: 0, names: 0 };
    function applyDestLink(d, h) { applyCalls.push([d, h]); destImportNotice = "入りました"; return true; }
    function renderSimpleViews() { counts.views++; }
    function speakSimpleText() {}
    function lockBodyScroll() { counts.locks++; }
    function unlockBodyScroll() { counts.unlocks++; }
    function renderFamilyResults() {}
    function renderFamilyPicked() {}
    function renderFamilyHome() {}
    function renderFamilyNames() { counts.names++; }
    function familyCollectLabels() {}
    function familyRemoveButton() { return element("button", "外す", ""); }
    const withLocalDeadline = p => p;
    const poiCategoryKeyForQuery = () => null;
    const dedupePlaces = list => list;
    const distanceMeters = () => 0;
    ` +
    sliceFunctionFrom(coreJs, "makeGenerationGuard") +
    "const familyHomePlaceGuard = makeGenerationGuard();\n" +
    [
      "let familyPicked", "let familyResults", "let familyResultsOpen",
      "let familyQrUrl", "let familySentDests", "let familySentHome",
      "let familyCodeExpiresAt", "let familyCodeTimer",
      "let familyHomeStop", "let familyHomeEditing", "let familyHomeResults", "let familyHomeSearched",
      "let familyHomeNote", "let familyBoardResults", "let familyBoardIndex",
      "let familyBoardEditIndex", "let familyBoardNote",
      "const familyFormGuard", "const familySearchGuard",
      "const familyHomeNearbyGuard", "const familyBoardNearbyGuard",
      "let simpleCodeDigits", "const simpleCodeGuard", "let simpleCodeSession",
      "let pendingSimpleCode", "let simpleCodeBusy",
      "const familySearchIconSvg", "const familyNearPinSvg",
    ].map(p => sliceDeclFrom(simpleJs, p)).join("") +
    [
      "familySamePlace", "familyBoardFor", "familySearchPlaces",
      "familyStopSearchForm", "renderFamilyBoard", "clearFamilyInputs",
      "resetFamilyCode", "expireFamilyCode", "showFamilyCode",
      "invalidateFamilyHandoff", "resetFamilyForm", "renderSimpleCodeDisplay", "openSimpleCodePanel",
      "closeSimpleCodePanel", "submitSimpleCode",
    ].map(n => sliceFunctionFrom(simpleJs, n)).join("") +
    sliceHandler(simpleJs, "family-prepare-handoff") +
    sliceHandler(simpleJs, "family-make-code") +
    `
    return {
      counts, applyCalls,
      state: () => ({ familyPicked, familyResults, familyQrUrl, familySentDests,
        familyCodeExpiresAt, familyBoardIndex, familyBoardResults, simpleCodeDigits }),
      setPicked(v) { familyPicked = v; },
      editBoard(index) { familyBoardEditIndex = index; },
      setSent(d, h) { familySentDests = d; familySentHome = h; familyQrUrl = "https://norukuma.com/#d=prep"; },
      resetFamilyForm, familySearchPlaces, renderFamilyBoard,
      openSimpleCodePanel, closeSimpleCodePanel, submitSimpleCode,
      setDigits(v) { simpleCodeDigits = v; renderSimpleCodeDisplay(); },
      newForm(opts) {
        const guard = makeGenerationGuard();
        const form = familyStopSearchForm({ ...opts, guard });
        return { form, guard };
      },
    };`,
  );
  const api = factory(
    $, documentStub, element,
    () => 0, () => {},
    overrides.buildDestLinkUrl ?? (async () => "https://norukuma.com/#d=x"),
    overrides.createHandoffCode ?? (async () => ({ code: "1234", expiresAt: Date.now() + 600_000 })),
    overrides.claimHandoffCode ?? (async () => ({ ok: false, reason: "not_found" })),
    overrides.searchLocalPlaces ?? (async () => []),
    overrides.familyLocateNearbyStops ?? (async () => []),
    overrides.familySearchBoardStops ?? (() => []),
  );
  const click = id => els.get(id).listeners.click[0]();
  return { api, els, click };
}
const destOne = { name: "熊本市民病院", lat: 32.79, lon: 130.72, label: "病院へ行く" };
const destTwo = { name: "別の行き先", lat: 32.8, lon: 130.7, label: "買い物" };

// ============================================================
// 1. URL作成の途中で閉じて選び直すと、古い結果は捨てられる
// ============================================================
{
  const d = deferred();
  const h = makeSimpleHarness({ buildDestLinkUrl: () => d.promise });
  h.api.setPicked([destOne]);
  const p = h.click("family-prepare-handoff");
  h.api.resetFamilyForm(); // 閉じる（開く時も同じリセットが走る）
  h.api.setPicked([destTwo]); // 開き直して選び直した
  d.resolve("https://norukuma.com/#d=old");
  await p;
  const s = h.api.state();
  assert.equal(s.familyQrUrl, "", "古いURLが残っている");
  assert.equal(s.familySentDests, null, "古い材料の控えが残っている");
  assert.deepEqual(s.familyPicked.map(x => x.name), ["別の行き先"], "選び直した入力が消えている");
  assert.equal(h.els.get("family-handoff-options").hidden, true, "古い準備の表示が出ている");
}
// 正常系：待ちの間に何も挟まなければ、準備がそのまま出る。
{
  const h = makeSimpleHarness({ buildDestLinkUrl: async () => "https://norukuma.com/#d=new" });
  h.api.setPicked([destOne]);
  await h.click("family-prepare-handoff");
  const s = h.api.state();
  assert.equal(s.familyQrUrl, "https://norukuma.com/#d=new");
  assert.equal(s.familySentDests.length, 1);
  assert.equal(s.familySentDests[0].name, "熊本市民病院");
  assert.deepEqual(s.familyPicked, [destOne], "準備の後に入力が消えた");
  assert.equal(h.els.get("family-handoff-options").hidden, false, "準備の表示が出ていない");
}
// ============================================================
// 1. 番号発行の途中で準備し直すと、古い番号は表示されない
// ============================================================
{
  const d = deferred();
  const h = makeSimpleHarness({ createHandoffCode: () => d.promise });
  h.api.setSent([destOne], null);
  const p = h.click("family-make-code");
  h.api.resetFamilyForm();
  h.api.setSent([destTwo], null); // 別の行き先で準備し直した
  d.resolve({ code: "1234", expiresAt: Date.now() + 600_000 });
  await p;
  const s = h.api.state();
  assert.equal(s.familyCodeExpiresAt, 0, "古い材料の番号が出ている");
  assert.equal(h.els.get("family-code-text").textContent, "", "古い番号が表示されている");
  assert.deepEqual(s.familySentDests.map(x => x.name), ["別の行き先"], "新しい材料の控えが消えている");
}
// 正常系：番号はそのまま表示される。
{
  const h = makeSimpleHarness({ createHandoffCode: async () => ({ code: "3886", expiresAt: Date.now() + 600_000 }) });
  h.api.setSent([destOne], null);
  await h.click("family-make-code");
  assert.ok(h.api.state().familyCodeExpiresAt > Date.now(), "番号の期限が立っていない");
  assert.equal(h.els.get("family-code-text").textContent, "3886");
  assert.equal(h.els.get("family-make-code").hidden, true, "発行ボタンが隠れていない");
}

// ============================================================
// 6. 連続検索：遅れて戻った前の結果は捨てられる
// ============================================================
{
  const dA = deferred();
  let calls = 0;
  const placeA = { name: "前の結果", lat: 32.7, lon: 130.6 };
  const placeB = { name: "後の結果", lat: 32.8, lon: 130.7 };
  const h = makeSimpleHarness({
    searchLocalPlaces: () => (++calls === 1 ? dA.promise : Promise.resolve([placeB])),
  });
  const pa = h.api.familySearchPlaces("あ");
  const pb = h.api.familySearchPlaces("い");
  await pb;
  dA.resolve([placeA]);
  await pa;
  assert.deepEqual(h.api.state().familyResults, [placeB], "前の検索結果が後の結果を上書きしている");
}
// ============================================================
// 6. 近くのバス停の待ちの間に名前検索が挟まると、候補は出ない
// ============================================================
{
  const dLoc = deferred();
  const h = makeSimpleHarness({ familyLocateNearbyStops: () => dLoc.promise });
  const searches = [];
  const nearbys = [];
  const { form } = h.api.newForm({
    onSearch: q => searches.push(q),
    onNearby: s => nearbys.push(s),
  });
  const bar = form.children[0];
  const nearBtn = form.children[1];
  const pNear = nearBtn.listeners.click[0]();
  bar.children[0].value = "帯山中学前";
  await bar.children[1].listeners.click[0](); // 名前検索が割り込む
  dLoc.resolve([{ name: "近くのバス停", lat: 32.8, lon: 130.7 }]);
  await pNear;
  assert.deepEqual(searches, ["帯山中学前"]);
  assert.deepEqual(nearbys, [], "割り込まれた近くの候補が出ている");
}
// 正常系：割り込みが無ければ候補が出る。
{
  const h = makeSimpleHarness({
    familyLocateNearbyStops: async () => [{ name: "近くのバス停", lat: 32.8, lon: 130.7 }],
  });
  const nearbys = [];
  const { form } = h.api.newForm({ onSearch: () => {}, onNearby: s => nearbys.push(s) });
  await form.children[1].listeners.click[0]();
  assert.equal(nearbys.length, 1);
  assert.equal(nearbys[0][0].name, "近くのバス停");
}
// ============================================================
// 6. 乗るバス停：待ちの間に行き先の並びが変わると、別の欄に出ない
// ============================================================
{
  const dLoc = deferred();
  const h = makeSimpleHarness({ familyLocateNearbyStops: () => dLoc.promise });
  h.api.setPicked([destOne]);
  h.api.editBoard(0);
  const wrap = h.api.renderFamilyBoard(destOne, 0);
  const nearBtn = wrap.children[1].children[1];
  const pNear = nearBtn.listeners.click[0]();
  h.api.setPicked([destTwo]); // 行き先を外して別の行き先が同じ位置に来た
  dLoc.resolve([{ name: "近くのバス停", lat: 32.8, lon: 130.7 }]);
  await pNear;
  const s = h.api.state();
  assert.equal(s.familyBoardIndex, -1, "別の行き先の欄に結果が出ている");
  assert.deepEqual(s.familyBoardResults, []);
  assert.equal(h.api.counts.names, 0, "欄の描き直しが走っている");
}
// 正常系：並びが変わらなければ、その行き先の欄に出る。
{
  const stop = { name: "近くのバス停", lat: 32.8, lon: 130.7 };
  const h = makeSimpleHarness({ familyLocateNearbyStops: async () => [stop] });
  h.api.setPicked([destOne]);
  h.api.editBoard(0);
  const wrap = h.api.renderFamilyBoard(destOne, 0);
  await wrap.children[1].children[1].listeners.click[0]();
  const s = h.api.state();
  assert.equal(s.familyBoardIndex, 0);
  assert.deepEqual(s.familyBoardResults, [stop]);
}

// ============================================================
// 2. 受け取り中に閉じる：行き先は届き、背景を固定しない
// ============================================================
{
  const d = deferred();
  const h = makeSimpleHarness({ claimHandoffCode: () => d.promise });
  h.api.openSimpleCodePanel();
  h.api.setDigits("1234");
  const p = h.api.submitSimpleCode();
  h.api.closeSimpleCodePanel(); // 通信の間に閉じた
  d.resolve({ ok: true, dests: [destOne], home: null });
  await p;
  assert.equal(h.api.applyCalls.length, 1, "閉じた後の完了で行き先が届いていない");
  assert.equal(h.api.counts.unlocks, 0, "背景の固定が余分に解除されている");
  assert.equal(h.api.counts.views, 1, "ホームの描き直しが走っていない");
  assert.equal(h.api.state().simpleCodeDigits, "1234", "閉じた画面の数字を完了側が触っている");
}
// 2. 開き直した後の古い失敗は、今の画面の数字も案内も触らない
{
  const d = deferred();
  const h = makeSimpleHarness({ claimHandoffCode: () => d.promise });
  h.api.openSimpleCodePanel();
  h.api.setDigits("1111");
  const p = h.api.submitSimpleCode();
  h.api.closeSimpleCodePanel();
  h.api.openSimpleCodePanel(); // 開き直して途中まで入れた
  h.api.setDigits("22");
  d.resolve({ ok: false, reason: "not_found" });
  await p;
  assert.equal(h.api.state().simpleCodeDigits, "22", "開き直した画面の数字が消えている");
  assert.equal(h.els.get("simple-code-status").textContent, "", "古い失敗の案内が出ている");
  assert.equal(h.api.counts.unlocks, 0, "背景の固定が余分に解除されている");
}
// 正常系：開いたままの成功は、数字を消して閉じる。
{
  const h = makeSimpleHarness({
    claimHandoffCode: async () => ({ ok: true, dests: [destOne], home: null }),
  });
  h.api.openSimpleCodePanel();
  h.api.setDigits("1234");
  await h.api.submitSimpleCode();
  assert.equal(h.api.applyCalls.length, 1);
  assert.equal(h.api.state().simpleCodeDigits, "");
  assert.equal(h.els.get("simple-code-panel").hidden, true, "成功後に閉じていない");
  assert.equal(h.api.counts.unlocks, 0);
}

// ============================================================
// 深夜バス（home.js の実物を切り出す）
// ============================================================
function makeEventHarness(overrides = {}) {
  const factory = new Function(
    "ensureStopDepartures", "busesAtStop",
    `
    let data = { heads: ["イオンモール熊本", "菊池プラザ"] };
    let selection = null;
    let simpleMode = false;
    const shownBuses = []; const simpleShownBuses = []; const simpleOpenedStops = [];
    function selectStop(target) { selection = target; }
    function simpleOpenStop(name) { simpleOpenedStops.push(name); selection = { stopName: name }; }
    async function showBus(bus) { shownBuses.push(bus); }
    async function simpleOpenBus(bus) { simpleShownBuses.push(bus); }
    const targetStopIds = () => [101];
    ` +
    sliceDeclFrom(coreJs, "const jst") +
    sliceDeclFrom(coreJs, "const daySeconds") +
    sliceFunctionFrom(coreJs, "makeGenerationGuard") +
    sliceFunctionFrom(departuresJs, "serviceDay") +
    sliceFunctionFrom(homeJs, "eventNowParts") +
    sliceDeclFrom(homeJs, "const eventTripGuard") +
    sliceFunctionFrom(homeJs, "findEventBus") +
    sliceFunctionFrom(homeJs, "openEventTrip") +
    `
    return { openEventTrip, eventNowParts, serviceDay, shownBuses, simpleShownBuses,
      simpleOpenedStops, setSimpleMode(v) { simpleMode = v; }, selection: () => selection };
    `,
  );
  return factory(
    overrides.ensureStopDepartures ?? (() => null),
    overrides.busesAtStop ?? (() => []),
  );
}
const itemA = { stopName: "桜町バスターミナル", minutes: 1420, head: "イオンモール熊本" };
const itemB = { stopName: "桜町バスターミナル", minutes: 1425, head: "菊池プラザ" };
function eventBuses(api) {
  const day = api.serviceDay(api.eventNowParts().start);
  return [
    { scheduled: day.start + 1420 * 60, head: 0, tag: "A" },
    { scheduled: day.start + 1425 * 60, head: 1, tag: "B" },
  ];
}
// 5. 同じバス停の行を続けて押すと、後から押した便だけが開く
{
  const d = deferred();
  let api;
  api = makeEventHarness({
    ensureStopDepartures: () => d.promise,
    busesAtStop: () => eventBuses(api),
  });
  const pA = api.openEventTrip(itemA);
  const pB = api.openEventTrip(itemB);
  d.resolve(true);
  await Promise.all([pA, pB]);
  assert.deepEqual(api.shownBuses.map(b => b.tag), ["B"], "先に押した便の詳細が後から開いている");
}
// 5. 読み込み中にかんたんモードへ切り替えると、詳細は開かない
{
  const d = deferred();
  let api;
  api = makeEventHarness({
    ensureStopDepartures: () => d.promise,
    busesAtStop: () => eventBuses(api),
  });
  const p = api.openEventTrip(itemA);
  api.setSimpleMode(true);
  d.resolve(true);
  await p;
  assert.deepEqual(api.shownBuses, [], "モードを切り替えた後に詳細が開いている");
}
// 4. かんたん画面では、選んだ便そのものが開く
{
  let api;
  api = makeEventHarness({ busesAtStop: () => eventBuses(api) });
  api.setSimpleMode(true);
  await api.openEventTrip(itemA);
  assert.deepEqual(api.simpleOpenedStops, ["桜町バスターミナル"]);
  assert.deepEqual(api.simpleShownBuses.map(b => b.tag), ["A"], "選んだ便でなくバス停全体が開いている");
}
// 4. 便が見つからなければ、バス停の発車案内のまま（フォールバック）
{
  const api = makeEventHarness({ busesAtStop: () => [] });
  api.setSimpleMode(true);
  await api.openEventTrip(itemA);
  assert.deepEqual(api.simpleOpenedStops, ["桜町バスターミナル"]);
  assert.deepEqual(api.simpleShownBuses, []);
}
// 正常系（通常モード）：便が見つかれば詳細が開き、無ければバス停のまま
{
  let api;
  api = makeEventHarness({ busesAtStop: () => eventBuses(api) });
  await api.openEventTrip(itemB);
  assert.deepEqual(api.shownBuses.map(b => b.tag), ["B"]);
  const api2 = makeEventHarness({ busesAtStop: () => [] });
  await api2.openEventTrip(itemA);
  assert.deepEqual(api2.shownBuses, []);
  assert.equal(api2.selection().stopName, "桜町バスターミナル");
}

console.log("test-review9-mid: OK（監査第9弾・中6件：家族の非同期・番号の期限と受け取り・深夜バスの遷移）");
