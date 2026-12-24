// 番号で渡す（行き先の受け渡し）のテスト。
// - Worker（HandoffStore）：番号の発行→受け取り→即時削除、10分の
//   期限（切れたら expired として区別し、その場で消す）、間違った
//   番号、試行回数の歯止め、期限切れの掃除、材料の検証
// - クライアント（core.js）：実物の HandoffStore を fetch の裏に
//   置いた往復（作る→受け取る→保存される）、期限切れの理由分け
// - 画面の配線は文字列の存在で固定する（他のスイートと同じ方式）
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { HandoffStore, HANDOFF_TTL_MS, HANDOFF_ATTEMPT_LIMIT } from "../src/worker.js";

// 期限は本人の指定で10分。24時間などに伸びたらここで落ちる。
assert.equal(HANDOFF_TTL_MS, 10 * 60 * 1000, "番号の有効期限は10分");

// --- インメモリの疑似 DO ストレージ ---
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

const payload = {
  v: 1,
  dests: [{ label: "市民病院へ行く", name: "熊本市民病院", lat: 32.79, lon: 130.72 }],
  home: { name: "帯山中学前", lat: 32.8, lon: 130.74 },
};
const post = (store, path, body, ip = "203.0.113.10") => store.fetch(new Request(`https://handoff.internal${path}`, {
  method: "POST",
  headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
  body: JSON.stringify(body),
}));

// 発行した番号を破棄しても、存在しない番号と同じ応答になる。
{
  const storage = new FakeStorage();
  const store = new HandoffStore({ storage }, {});
  const { code } = await (await post(store, "/api/handoff", { payload })).json();
  const revoke = "/api/handoff/revoke";
  for (let i = 0; i < 2; i++) {
    const response = await post(store, revoke, { code });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
  }
  assert.equal(storage.map.has(`x:${code}`), false);
  const missing = await post(store, "/api/handoff/claim", { code });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, "not_found");
  assert.equal((await post(store, revoke, { code: "1234a" })).status, 400);
  for (let i = 3; i < HANDOFF_ATTEMPT_LIMIT; i++) await post(store, revoke, { code });
  assert.equal((await post(store, revoke, { code })).status, 429);
}

// --- 発行→受け取り→即時削除 ---
{
  const storage = new FakeStorage();
  const store = new HandoffStore({ storage }, {});
  const before = Date.now();
  const created = await post(store, "/api/handoff", { payload });
  const after = Date.now();
  assert.equal(created.status, 200, "発行できる");
  const { code, expiresAt } = await created.json();
  assert.match(code, /^\d{4}$/, "番号は4桁の数字");
  assert.ok(before + HANDOFF_TTL_MS <= expiresAt && expiresAt <= after + HANDOFF_TTL_MS, "期限は10分後に付く");
  const record = storage.map.get(`c:${code}`);
  assert.ok(record, "番号が保存される");
  assert.equal(JSON.parse(record.payload).dests[0].name, "熊本市民病院", "材料がそのまま保存される");

  const mismatch = await post(store, "/api/handoff/claim", { code, expect: "pickup" });
  assert.equal(mismatch.status, 422);
  assert.deepEqual(await mismatch.json(), { error: "kind_mismatch" }, "行き先の内容は返さない");
  const claimed = await post(store, "/api/handoff/claim", { code });
  assert.equal(claimed.status, 200, "受け取れる");
  assert.deepEqual((await claimed.json()).payload, payload, "材料がそのまま戻る");
  assert.equal(storage.map.has(`c:${code}`), false, "受け取ったら即時に消える");
  const again = await post(store, "/api/handoff/claim", { code });
  assert.equal(again.status, 409, "同じ番号は二度使えない");
  assert.equal((await again.json()).error, "used", "受け取り済みは番号違いと区別して used と返す");
  await post(store, "/api/handoff/revoke", { code });
  assert.equal(storage.map.has(`u:${code}`), false, "受け取り済みの控えも消える");
  assert.equal((await post(store, "/api/handoff/claim", { code })).status, 404);
}

// --- 間違った番号・自宅だけの材料は発行しない ---
{
  const storage = new FakeStorage();
  const store = new HandoffStore({ storage }, {});
  const miss = await post(store, "/api/handoff/claim", { code: "9999" });
  assert.equal(miss.status, 404, "無い番号は not_found");
  const bad = await post(store, "/api/handoff/claim", { code: "12345" });
  assert.equal(bad.status, 400, "桁が違う番号は bad_code");
  assert.equal((await bad.json()).error, "bad_code");

  // 番号方式は行き先1件以上が前提（本人の決定：自宅だけはなし）。
  // 自宅のバス停は行き先と一緒なら材料に含まれてよい。
  const homeOnly = await post(store, "/api/handoff", { payload: { v: 1, dests: [], home: payload.home } });
  assert.equal(homeOnly.status, 400, "自宅だけの材料では発行しない");
  const withHome = await post(store, "/api/handoff", { payload });
  assert.equal(withHome.status, 200, "行き先＋自宅の材料は発行できる");
  const { code } = await withHome.json();
  const claimed = await post(store, "/api/handoff/claim", { code });
  assert.equal(claimed.status, 200);
  assert.deepEqual((await claimed.json()).payload.home, payload.home, "自宅も一緒に届く");
}

// --- 期限切れ：expired として区別し、その場で消す ---
{
  const storage = new FakeStorage();
  const store = new HandoffStore({ storage }, {});
  const { code } = await (await post(store, "/api/handoff", { payload })).json();
  const record = storage.map.get(`c:${code}`);
  storage.map.set(`c:${code}`, { ...record, expiresAt: Date.now() - 1 });
  const res = await post(store, "/api/handoff/claim", { code });
  assert.equal(res.status, 410, "期限切れは 410");
  assert.equal((await res.json()).error, "expired", "期限切れは not_found と区別する");
  assert.equal(storage.map.has(`c:${code}`), false, "期限切れは受け取りの試行で消える");
}

// --- 期限切れの掃除（発行のついで） ---
{
  const storage = new FakeStorage();
  const store = new HandoffStore({ storage }, {});
  const { code: stale } = await (await post(store, "/api/handoff", { payload })).json();
  const record = storage.map.get(`c:${stale}`);
  storage.map.set(`c:${stale}`, { ...record, expiresAt: Date.now() - 1 });
  const { code: fresh } = await (await post(store, "/api/handoff", { payload })).json();
  assert.equal(storage.map.has(`c:${stale}`), false, "期限切れは次の発行で掃除される");
  assert.equal(storage.map.has(`c:${fresh}`), true, "新しい番号は残る");
}

// --- 試行回数の歯止め（総当たり対策） ---
{
  const storage = new FakeStorage();
  const store = new HandoffStore({ storage }, {});
  for (let i = 0; i < HANDOFF_ATTEMPT_LIMIT; i++) {
    const res = await post(store, "/api/handoff/claim", { code: "0000" });
    assert.equal(res.status, 404, `${i + 1}回目の試行は通常どおり`);
  }
  const over = await post(store, "/api/handoff/claim", { code: "0000" });
  assert.equal(over.status, 429, "上限を超えたら 429");
  assert.equal((await over.json()).error, "limited");
  const otherIp = await post(store, "/api/handoff/claim", { code: "0000" }, "203.0.113.99");
  assert.equal(otherIp.status, 404, "歯止めは接続元ごと（別の接続元は影響を受けない）");
}

// --- 材料の検証 ---
{
  const storage = new FakeStorage();
  const store = new HandoffStore({ storage }, {});
  const wrongVersion = await post(store, "/api/handoff", { payload: { v: 2, dests: [] } });
  assert.equal(wrongVersion.status, 400, "版が違う材料は受けない");
  const empty = await post(store, "/api/handoff", { payload: { v: 1 } });
  assert.equal(empty.status, 400, "行き先が無い材料は受けない");
  const big = await post(store, "/api/handoff", {
    payload: { v: 1, dests: [{ label: "あ".repeat(3000), name: "病院", lat: 32.8, lon: 130.7 }] },
  });
  assert.equal(big.status, 400, "大きすぎる材料は受けない");
}

// --- クライアント：実物の Worker を裏に置いた往復 ---
const pageHtml = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const scriptParts = [];
for (const match of pageHtml.matchAll(/<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g)) {
  scriptParts.push(await readFile(new URL(`../public/js/${match[1]}.js`, import.meta.url), "utf8"));
}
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

function makeClient() {
  const storage = new FakeStorage();
  const store = new HandoffStore({ storage }, {});
  const fetch = (url, init = {}) => store.fetch(new Request(`https://norukuma.com${url}`, init));
  const map = new Map();
  const localStorage = {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
  };
  const navigator = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15" };
  const bodyClasses = new Set();
  const document = {
    documentElement: { dataset: {} },
    body: { classList: { toggle(name, on) { on ? bodyClasses.add(name) : bodyClasses.delete(name); } } },
  };
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, { setAttribute(name, value) { this[name] = value; } });
    return elements.get(id);
  };
  const factory = new Function(
    "localStorage", "document", "navigator", "fetch", "$",
    `
    const confirm = () => true;
    let pendingSimpleCode = null;
    function speakSimpleText() {}
    function selectBottomTab() {}
    const simpleKey = "kumamoto-bus-simple";
    let simpleMode = false, simpleView = "home";
    let simpleVoiceRequest = 0, simpleVoiceFailures = 0, simpleDutyRequest = 0;
    let simpleCodeDigits = "", simpleCodeBusy = false, simpleCodeSession = 0;
    let simpleDestNotice, simpleHomeNotice, simpleLineNotice;
    const simpleCodeGuard = makeGenerationGuard();
    const window = { scrollTo() {} };
    function stopVoiceSession() {}
    function resetSimpleDeleteModes() {}
    function renderSimpleViews() {}
    function closeSimpleCodePanel() { $("simple-code-panel").hidden = true; }
    ` +
    sliceConst("simpleDestsKey") +
    sliceConst("simpleHomeKey") +
    sliceConst("SIMPLE_DESTS_MAX") +
    "let destImportNotice = null;\n" +
    "let homeImportNotice = null;\n" +
    "let lineImportNotice = false;\n" +
    sliceFunction("validateSimpleDest") +
    sliceFunction("parseSimpleDests") +
    sliceFunction("loadSimpleDests") +
    sliceFunction("saveSimpleDests") +
    sliceFunction("validateSimpleHomeStop") +
    sliceFunction("loadSimpleHomeStop") +
    sliceFunction("saveSimpleHomeStop") +
    sliceFunction("destShortName") +
    sliceFunction("buildDestPayload") +
    sliceFunction("destLinkParts") +
    sliceFunction("issueHandoff") +
    sliceFunction("createPickupCode") +
    sliceFunction("claimHandoffPayload") +
    sliceFunction("claimPickupCode") +
    sliceFunction("createHandoffCode") +
    sliceFunction("claimHandoffCode") +
    sliceFunction("isLineInAppBrowser") +
    sliceFunction("applyDestLink") +
    sliceFunction("makeGenerationGuard") +
    sliceFunction("applySimpleMode") +
    sliceFunction("submitSimpleCode") +
    "\nreturn { createPickupCode, claimPickupCode, createHandoffCode, claimHandoffCode, applyDestLink, loadSimpleDests, loadSimpleHomeStop, applySimpleMode, receive(code) { simpleCodeDigits = code; return submitSimpleCode(); }, mode: () => simpleMode };",
  );
  return { $, api: factory(localStorage, document, navigator, fetch, $), storage, localStorage, document, bodyClasses };
}

// 便は何人でも開ける。行き先と同じ窓口でも取り違えない。
{
  const trip = { v: 1, kind: "pickup", stop: "A", bus: 0, day: "20261219",
    time: 500, route: 1, head: 0, alight: "B", alightTime: 550 };
  const { api, storage } = makeClient();
  const start = Math.floor(Date.now() / 1000) - 500 * 60;
  const { code, expiresAt } = await api.createPickupCode(trip, start);
  assert.equal(expiresAt, (start + 610 * 60) * 1000);
  const dest = await api.createHandoffCode(payload.dests);
  assert.notEqual(dest.code, code);
  assert.equal((await api.claimHandoffCode(code)).ok, false);
  assert.equal((await api.claimPickupCode(dest.code)).reason, "destination");
  assert.ok(storage.map.has("c:" + dest.code), "待つココでは行き先を消さない");
  assert.ok(storage.map.has("x:" + dest.code), "期限切れの案内も残す");
  assert.equal(storage.map.has("u:" + dest.code), false, "使用済みにしない");
  const received = await api.claimHandoffCode(dest.code);
  assert.deepEqual(received.dests, payload.dests, "同じ番号で行き先を受け取れる");
  assert.equal((await api.claimHandoffCode(dest.code)).reason, "used");
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await api.claimPickupCode(code), { ok: true, payload: trip });
    assert.equal(storage.map.has("u:" + code), false);
  }
  storage.map.get("c:" + code).expiresAt = Date.now() - 1;
  assert.equal((await api.claimPickupCode(code)).reason, "expired");
  assert.equal((await api.claimPickupCode(code)).reason, "expired");

  const store = new HandoffStore({ storage: new FakeStorage() }, {});
  const issue = (expiresAt, fields = {}) => post(store, "/api/handoff", {
    payload: { ...trip, ...fields }, expiresAt,
  });
  const before = Date.now();
  const limit = 4 * 3600000;
  const capped = await (await issue(before + 2 * limit)).json();
  assert.ok(before + limit <= capped.expiresAt && capped.expiresAt <= Date.now() + limit);
  for (const invalid of [undefined, before - 1, "12345678901234", null]) {
    assert.equal((await (await issue(invalid)).json()).error, "bad_payload");
  }
  for (const fields of [{ bus: "0" }, { alight: undefined }, { stop: "A".repeat(4096) }]) {
    assert.equal((await issue(before + limit, fields)).status, 400);
  }
  for (let i = 0; i <= HANDOFF_ATTEMPT_LIMIT; i++) {
    const response = await post(store, "/api/handoff/claim", { code: capped.code });
    assert.equal(response.status, i < HANDOFF_ATTEMPT_LIMIT ? 200 : 429);
  }
}

assert.match(pageHtml, /id="pickup-code" inputmode="numeric"/);
assert.match(sliceFunction("openPickupSearch"), /codeForm.hidden = sending/);
assert.match(sliceFunction("submitPickupCode"), /claimPickupCode\(code\)[\s\S]*restorePickup\(link, params, "そのバス/);
assert.match(sliceFunction("selectSendBus"), /pickupShareUrl[\s\S]*createPickupCode[\s\S]*リンクで送ってください[\s\S]*番号をコピー/);

{
  const { api, storage } = makeClient();
  const dests = [{ label: "市民病院へ行く", name: "熊本市民病院", lat: 32.79, lon: 130.72 }];
  const home = { name: "帯山中学前", lat: 32.8, lon: 130.74 };
  const { code, expiresAt } = await api.createHandoffCode(dests, home);
  assert.equal(expiresAt, storage.map.get(`c:${code}`).expiresAt, "Workerの期限がそのまま返る");
  assert.match(code, /^\d{4}$/, "クライアントから番号を作れる");
  const claimed = await api.claimHandoffCode(code);
  assert.equal(claimed.ok, true, "クライアントから受け取れる");
  assert.equal(claimed.dests[0].name, "熊本市民病院");
  assert.deepEqual(claimed.home, home);
  api.applyDestLink(claimed.dests, claimed.home);
  assert.equal(api.loadSimpleDests()[0].label, "市民病院へ行く", "受け取りが保存まで届く");
  assert.deepEqual(api.loadSimpleHomeStop(), home, "自宅のバス停も保存される");
  const again = await api.claimHandoffCode(code);
  assert.deepEqual(again, { ok: false, reason: "used" }, "受け取り済みの番号は used");

  const miss = await api.claimHandoffCode("4242");
  assert.deepEqual(miss, { ok: false, reason: "not_found" }, "間違った番号は not_found");
  const none = await api.createHandoffCode([], null);
  assert.equal(none, null, "材料が空なら番号は作らない");
  const homeOnly = await api.createHandoffCode([], home);
  assert.equal(homeOnly, null, "自宅だけでは番号を作らない（行き先が前提）");
}

// 番号を消費した後に保存だけ失敗しても、同じ画面でやり直せる。
{
  const { api, localStorage, $ } = makeClient();
  const dests = [{ label: "病院", name: "市民病院", lat: 32.79, lon: 130.72 }];
  const { code } = await api.createHandoffCode(dests);
  const write = localStorage.setItem;
  localStorage.setItem = () => { throw new Error("容量不足"); };
  await api.receive(code);
  assert.equal((await api.claimHandoffCode(code)).reason, "used");
  assert.notEqual($("simple-code-panel").hidden, true);
  assert.match($("simple-code-status").textContent, /保存できません/);
  assert.equal($("simple-code-retry").hidden, false);
  localStorage.setItem = write;
  await api.receive(code);
  assert.deepEqual(api.loadSimpleDests(), dests);
  assert.equal($("simple-code-panel").hidden, true);
}

// 番号受け取り中に通常モードへ切り替えても、保存は完了する。
for (const switchToNormal of [true, false]) {
  const { api, localStorage, document, bodyClasses } = makeClient();
  const dests = [{ label: "病院へ行く", name: "熊本市民病院", lat: 32.79, lon: 130.72 }];
  const home = { name: "帯山中学前", lat: 32.8, lon: 130.74 };
  const { code } = await api.createHandoffCode(dests, home);
  api.applySimpleMode(true);
  const receiving = api.receive(code);
  if (switchToNormal) {
    api.applySimpleMode(false);
  } else {
    // 受け取り成功時に有効化を書き戻す既存の効果も確認する。
    delete document.documentElement.dataset.simple;
    localStorage.removeItem("kumamoto-bus-simple");
  }
  await receiving;

  const expectedMode = switchToNormal ? "off" : "on";
  assert.deepEqual(api.loadSimpleDests(), dests);
  assert.deepEqual(api.loadSimpleHomeStop(), home);
  assert.equal(document.documentElement.dataset.simple, expectedMode);
  assert.equal(localStorage.getItem("kumamoto-bus-simple"), expectedMode);
  assert.equal(bodyClasses.has("simple-mode"), !switchToNormal);
  assert.equal(api.mode(), !switchToNormal);
}

{
  const { api, storage } = makeClient();
  const { code } = await api.createHandoffCode(
    [{ label: "病院へ行く", name: "熊本市民病院", lat: 32.79, lon: 130.72 }], null);
  const record = storage.map.get(`c:${code}`);
  storage.map.set(`c:${code}`, { ...record, expiresAt: Date.now() - 1 });
  const claimed = await api.claimHandoffCode(code);
  assert.deepEqual(claimed, { ok: false, reason: "expired" }, "期限切れは expired として返る");
}

// --- 画面の配線 ---
assert.ok(pageHtml.includes('id="family-make-code"'), "家族画面に「番号で渡す」ボタンが無い");
assert.ok(pageHtml.includes('id="family-code-text"'), "家族画面に番号の表示が無い");
assert.ok(pageHtml.includes("10分だけ有効"), "家族画面に期限（10分）の明記が無い");
assert.doesNotMatch(pageHtml, /id="simple-code(-open)?"/, "ホームに番号入力の枠かボタンが残っている");
const qrView = pageHtml.match(/<section [^>]*id="simple-qr"[^>]*>([\s\S]*?)<\/section>/)?.[1] || "";
assert.match(qrView, /id="simple-bus-code">バスの番号/);
assert.match(pageHtml, /for="pickup-code">バスの番号[\s\S]*id="pickup-destination-code">行き先の番号/);
assert.match(qrView, /<button type="button" id="simple-qr-code">行き先の番号<\/button>/, "QR読み込みに番号で受け取るボタンが無い");
assert.ok(qrView.includes('id="simple-code-pad"'), "QR画面の中に番号入力がない");
assert.ok(!pageHtml.includes('id="simple-code-modal"'));
assert.ok(!pageHtml.includes('id="simple-code-title"'), "番号入力に見出しが残っている（入口ボタンと重複するので置かない）");
assert.ok(pageHtml.includes('aria-label="番号を入れる"'), "番号入力の支援技術向けの名前が無い");
assert.ok(qrView.includes('id="simple-code-close">やめる</button>'));
assert.match(simpleJs, /"simple-qr-code"\).*?stopSimpleCamera\(\);\s*openSimpleCodePanel\(\)/s);
assert.match(simpleJs, /"simple-code-close"\).*?closeSimpleCodePanel\(\);\s*void startSimpleCamera\(\)/s);
assert.ok(!pageHtml.includes('id="simple-code-form"'), "番号入力にフォームが残っている");
assert.ok(!pageHtml.includes('id="simple-code-input"'), "番号入力にテキスト入力欄が残っている");
assert.ok(!pageHtml.includes('id="simple-code-submit"'), "番号入力に「入れる」ボタンが残っている");
assert.ok(pageHtml.includes('id="simple-code-display"'), "番号入力に数字の表示エリアが無い");
assert.ok(pageHtml.includes("simple-code-slot"), "数字の表示エリアに桁の枠が無い");
assert.ok(!pageHtml.includes("家族から番号を聞いた"), "旧見出しの言い方が残っている");
assert.ok(!pageHtml.includes("simple-code-note"), "説明文の段落が残っている");
assert.ok(pageHtml.includes('id="simple-code-pad"'), "番号入力に番号のボタン（キーパッド）が無い");
assert.ok(pageHtml.includes('data-digit="1"') && pageHtml.includes('data-digit="0"'), "番号のボタンに数字キーが無い");
assert.ok(pageHtml.includes('data-del="1"'), "番号のボタンに「消す」キーが無い");
assert.match(simpleJs, /\$\("simple-qr-code"\)\.addEventListener\("click", [^}]*openSimpleCodePanel\(\)/, "QR読み込みから番号入力を開けない");
assert.ok(simpleJs.includes('$("simple-code-close").addEventListener("click"'), "閉じるボタンの配線が無い");
assert.ok(simpleJs.includes('$("simple-code-pad").addEventListener("click"'), "番号のボタンの配線が無い");
assert.ok(simpleJs.includes('$("family-make-code").addEventListener("click"'), "「番号で渡す」の配線が無い");
assert.ok(!simpleJs.includes("simple-code-input"), "テキスト入力欄への配線が残っている");
assert.ok(simpleJs.includes("renderSimpleCodeDisplay"), "数字の表示エリアの描画が無い");
assert.ok(simpleJs.includes("simpleCodeDigits"), "キーパッドの数字の保持が無い");
assert.ok(simpleJs.includes("createHandoffCode(sentDests") && simpleJs.includes("const sentDests = familySentDests;"),
  "番号の発行が材料の控え（発行開始時点の控え）に繋がっていない");
assert.ok(simpleJs.includes("番号の期限が切れています。もう一度作ってもらってください。"),
  "期限切れの案内文が無い");
assert.ok(simpleJs.includes("その番号は、もう使われています。新しい番号を作ってもらってください。"),
  "使用済みの案内文が無い");
assert.ok(coreJs.includes('reason: "used"'), "使用済みの理由分けが無い");
assert.ok(coreJs.includes('fetch("/api/handoff"'), "発行の窓口が無い");
assert.ok(coreJs.includes('fetch("/api/handoff/claim"'), "受け取りの窓口が無い");
const wrangler = await readFile(new URL("../wrangler.toml", import.meta.url), "utf8");
assert.ok(wrangler.includes('class_name = "HandoffStore"'), "HandoffStore のバインディングが無い");
assert.ok(wrangler.includes('tag = "v3"'), "HandoffStore のマイグレーションが無い");

console.log("test-handoff: ok");
