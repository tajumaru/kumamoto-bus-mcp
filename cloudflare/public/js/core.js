"use strict";

const $ = id => document.getElementById(id);

// 画面（index.html）と JS の版番号。SW のキャッシュ名（busdoko-vNN）の
// NN と同じ番号でそろえ、三者の一致は test-sw が守る。更新の途中で
// 画面と JS の版が混ざると、新しい版で足した要素が無い画面のまま
// 新しい JS が走り、起動処理が途中で止まることがある。そのため
// startup.js は起動前にこの番号と画面側の印（meta）を照合し、
// 食い違っていたら一度だけ読み直して版をそろえる。
const APP_VERSION = 556;

// 画面側の印と JS の版が食い違っていたら、他の JS が走る前に一度だけ
// 読み直す。読み込み時の配線が、古い画面には無い要素を触って止まる
// のを防ぐため、照合は一番最初に読み込まれるこのファイルで行う。
// startup.js 側にも同じ照合がある（core.js 自体が古い版で混ざった
// 場合に備え）。読み直してもそろわない場合はそのまま進む（各所の
// 要素防御で致命傷にはならない）。
{
  const versionMeta = document.querySelector('meta[name="busdoko-app-version"]');
  if (!versionMeta || Number(versionMeta.content) !== APP_VERSION) {
    try {
      const reloadKey = "kumamoto-bus-version-reload";
      if (sessionStorage.getItem(reloadKey) !== String(APP_VERSION)) {
        sessionStorage.setItem(reloadKey, String(APP_VERSION));
        location.reload();
      }
    } catch { /* 保存できない環境では読み直さない */ }
  }
}

// モーダル表示中の背景スクロール固定（地図モーダルと家族モーダルで
// 共用）。iOS Safari では body の overflow:hidden だけでは背景が
// スクロールしてしまうため、開いた位置で body を position:fixed に
// して固定し、閉じる時に元のスクロール位置へ戻す。モーダルが重なって
// 開かれても壊れないよう、参照カウントで管理する。
let bodyScrollLockCount = 0;
let bodyScrollLockY = 0;
function lockBodyScroll() {
  if (bodyScrollLockCount === 0) {
    bodyScrollLockY = window.scrollY || document.documentElement.scrollTop || 0;
    const body = document.body;
    body.style.position = "fixed";
    body.style.top = `-${bodyScrollLockY}px`;
    body.style.left = "0";
    body.style.right = "0";
    body.style.overflow = "hidden";
  }
  bodyScrollLockCount++;
}
function unlockBodyScroll() {
  if (bodyScrollLockCount === 0) return;
  bodyScrollLockCount--;
  if (bodyScrollLockCount > 0) return;
  const body = document.body;
  body.style.position = "";
  body.style.top = "";
  body.style.left = "";
  body.style.right = "";
  body.style.overflow = "";
  window.scrollTo(0, bodyScrollLockY);
}

// 設定の持ち運び：お気に入りや表示設定などを、リンク1本で別の端末へ
// 移せるようにする（家族のスマホへ渡す用途）。設定は JSON にして
// Base64URL でリンクの #s= に載せる。リンクには設定だけを入れ、
// 個人情報やプッシュ購読そのものは含めない（購読は端末固有のため。
// 通知タイミングの設定値だけは移す）。壊れたリンクは黙って無視する。
const settingsTransferKeys = [
  "kumamoto-bus-favs-v1",   // お気に入り（バス停・路線）
  "kumamoto-bus-place-favs", // お気に入りの場所
  "kumamoto-bus-usual",     // いつものバス停
  "kumamoto-bus-recent",    // 最近見たバス停
  "kumamoto-bus-font",      // 文字サイズ
  "kumamoto-bus-romaji",    // ローマ字表示
  "kumamoto-bus-map-tile",  // 地図タイル
  "kumamoto-bus-push-lead", // 通知タイミング（何分前に知らせるか）
];
// 取り込み時に許す値（単純な文字列の設定）。範囲外は取り込まない。
const settingsValueRules = {
  "kumamoto-bus-font": ["normal", "large"],
  "kumamoto-bus-romaji": ["on", "off"],
  "kumamoto-bus-map-tile": ["std", "pale", "photo"],
  "kumamoto-bus-push-lead": ["5", "10", "15"],
};
// JSON 配列として保存されている設定。配列でない値は取り込まない。
const settingsJsonKeys = ["kumamoto-bus-favs-v1", "kumamoto-bus-place-favs", "kumamoto-bus-usual", "kumamoto-bus-recent"];

function encodeSettingsText(text) {
  return bytesToBase64Url(new TextEncoder().encode(text));
}

function decodeSettingsText(encoded) {
  const bytes = base64UrlToBytes(encoded);
  return new TextDecoder().decode(bytes);
}

function collectTransferSettings(settings) {
  const incoming = {};
  for (const key of settingsTransferKeys) {
    const value = settings[key];
    if (typeof value !== "string") continue;
    const allowedValues = settingsValueRules[key];
    if (allowedValues && !allowedValues.includes(value)) continue;
    if (settingsJsonKeys.includes(key)) {
      try { if (!Array.isArray(JSON.parse(value))) continue; } catch { continue; }
    }
    incoming[key] = value;
  }
  return incoming;
}

// リンクを開いた側：#s= があれば中身を検証し、確認のうえで取り込む。
// （リンクを作る入口ボタンは 2026-12-06 に本人の判断で画面から外した。
// 既存の移行リンクを開いた時の受け取りは壊さないよう、こちらは残す。）
// 他の設定読み込み（お気に入り等）より前に呼ぶ必要があるため、
// スクリプトの冒頭で実行する。
function importSettingsFromHash() {
  const match = /(?:^#|&)s=([A-Za-z0-9_-]+)/.exec(location.hash);
  // リンクは一度だけ処理し、再読み込みで再び聞かないよう消しておく。
  if (location.hash) {
    try { history.replaceState(null, "", location.pathname + location.search); } catch {}
  }
  if (!match) return;
  let parsed;
  try {
    parsed = JSON.parse(decodeSettingsText(match[1]));
  } catch { return; /* 壊れたリンクは無視する */ }
  if (!parsed || parsed.v !== 1 || !parsed.s || typeof parsed.s !== "object") return;
  const incoming = collectTransferSettings(parsed.s);
  if (!Object.keys(incoming).length) return;
  let accepted = false;
  try {
    accepted = confirm("受け取った設定（お気に入り・表示設定など）をこの端末に取り込みますか？\n今の設定は上書きされます。");
  } catch {}
  if (!accepted) return;
  for (const [key, value] of Object.entries(incoming)) {
    try { localStorage.setItem(key, value); } catch {}
  }
  // 文字・ローマ字は head のスクリプトが dataset に読み込み済み
  // なので、取り込んだ値で上書きしておく（この後の初期化が拾う）。
  // 配色は熊本城ブラック固定のため、移す対象に含めない。
  if (incoming["kumamoto-bus-font"]) document.documentElement.dataset.font = incoming["kumamoto-bus-font"];
  if (incoming["kumamoto-bus-romaji"]) document.documentElement.dataset.romaji = incoming["kumamoto-bus-romaji"];
}
// かんたんモードの「行きたい場所ボタン」の持ち運び。家族が行き先を
// 最大3つまで選び、ボタンの名前を付けてリンク1本で本人の端末へ渡す
// （設計書の軸D：本人が迷わない・失敗しない／家族が先に用意できる）。
// 設定の持ち運び（#s=）と同じ Base64URL の流儀だが、行き先は設定と
// 混ぜず #d= に分ける。受け取った側は確認ダイアログを出さず、保存
// してかんたんモードのホームに大きなお知らせで知らせる（本人に
// 操作させない）。壊れたリンクは黙って無視する。
const simpleDestsKey = "kumamoto-bus-simple-dests";
const simpleHomeKey = "kumamoto-bus-simple-home";
const SIMPLE_DESTS_MAX = 3;
// リンクで取り込んだ直後だけ、かんたんホームに出すお知らせの材料
// （ボタンの短い名前の並び）。取り込みが無ければ null のまま。
let destImportNotice = null;
// リンクを LINE のアプリ内ブラウザで開いた時は true。保存が内
// ブラウザ側に残ってホーム画面のアプリに出ないので、受け取り側で
// 標準ブラウザへの開き直しを案内する材料にする。
let lineImportNotice = false;
// 自宅のバス停がリンクで届いた直後だけのお知らせの材料（バス停名）。
let homeImportNotice = null;
// 圧縮形式の行き先リンクは解凍が非同期のため、ハッシュから抜いた
// 材料だけをここに控えておき、初期化の後に resolvePendingDestLink
// が取り込む（simple.js の初期化の最後で呼ばれる）。
let pendingDestLink = null;

// 行き先1件の検証と正規化。名前とボタン名は文字列、座標は有限の
// 数値でなければ捨てる。ボタン名は本人が読む文字なので長さを絞る。
// 乗るバス停（boardName / boardLat / boardLon）は任意：家族が決めた
// 時だけ入り、3つ揃って正しい時だけ残す。欠けたり不正なら乗る
// バス停だけを落とし、行き先そのものは従来どおり受ける（古い
// リンクや保存との互換のため）。
function validateSimpleDest(entry) {
  if (!entry || typeof entry !== "object") return null;
  const label = typeof entry.label === "string" ? entry.label.trim() : "";
  const name = typeof entry.name === "string" ? entry.name.trim() : "";
  const lat = Number(entry.lat);
  const lon = Number(entry.lon);
  if (!label || label.length > 30 || !name || name.length > 60) return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const dest = { label, name, lat, lon };
  const boardName = typeof entry.boardName === "string" ? entry.boardName.trim() : "";
  const boardLat = Number(entry.boardLat);
  const boardLon = Number(entry.boardLon);
  if (boardName && boardName.length <= 60 &&
      Number.isFinite(boardLat) && Number.isFinite(boardLon) &&
      boardLat >= -90 && boardLat <= 90 && boardLon >= -180 && boardLon <= 180) {
    dest.boardName = boardName;
    dest.boardLat = boardLat;
    dest.boardLon = boardLon;
  }
  return dest;
}

// 行き先の並びの検証。配列でなければ空にし、不正な件は落として
// 上限（3件）までに絞る。
function parseSimpleDests(value) {
  if (!Array.isArray(value)) return [];
  const dests = [];
  for (const entry of value) {
    const dest = validateSimpleDest(entry);
    if (dest) dests.push(dest);
    if (dests.length >= SIMPLE_DESTS_MAX) break;
  }
  return dests;
}

function loadSimpleDests() {
  try {
    return parseSimpleDests(JSON.parse(localStorage.getItem(simpleDestsKey) || "[]"));
  } catch { return []; }
}

function saveSimpleDests(dests) {
  try {
    localStorage.setItem(simpleDestsKey, JSON.stringify(parseSimpleDests(dests)));
    return true;
  } catch { return false; }
}

// 「自宅のバス停」1件の検証と正規化（利用者の声への改善 2026-12-08）。
// 家族が #d= リンクで行き先と一緒に渡せる。受け取り側は、すでに
// 配られた自宅だけの旧リンクも従来どおり受ける。
// バス停名と座標が揃って正しい時だけ受ける（行き先と違い、ボタン
// 名は持たない）。不正なら自宅だけを落とし、行き先は従来どおり受ける。
function validateSimpleHomeStop(entry) {
  if (!entry || typeof entry !== "object") return null;
  const name = typeof entry.name === "string" ? entry.name.trim() : "";
  const lat = Number(entry.lat);
  const lon = Number(entry.lon);
  if (!name || name.length > 60) return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { name, lat, lon };
}

function loadSimpleHomeStop() {
  try {
    return validateSimpleHomeStop(JSON.parse(localStorage.getItem(simpleHomeKey) || "null"));
  } catch { return null; }
}

function saveSimpleHomeStop(stop) {
  try {
    const valid = validateSimpleHomeStop(stop);
    if (valid) localStorage.setItem(simpleHomeKey, JSON.stringify(valid));
    else localStorage.removeItem(simpleHomeKey);
    return true;
  } catch { return false; }
}

// 自宅の場所は端末内で暗号化する。家族に渡す自宅のバス停とは別に扱う。
const homePlaceStorageKey = "kumamoto-bus-home-place";

function validateHomePlace(place) {
  if (!Number.isFinite(place?.lat) || !Number.isFinite(place?.lon)) return null;
  return validateSimpleHomeStop({ name: "自宅", lat: place.lat, lon: place.lon });
}

async function encryptHomePlace(key, place) {
  const valid = validateHomePlace(place);
  if (!valid) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(valid)));
  return {
    iv: btoa(String.fromCharCode(...iv)),
    data: btoa(String.fromCharCode(...new Uint8Array(ciphertext))),
  };
}

async function decryptHomePlace(key, payload) {
  try {
    const iv = Uint8Array.from(atob(payload.iv), char => char.charCodeAt(0));
    if (iv.length !== 12) return null;
    const ciphertext = Uint8Array.from(atob(payload.data), char => char.charCodeAt(0));
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
    return validateHomePlace(JSON.parse(new TextDecoder().decode(plaintext)));
  } catch { return null; }
}

function openHomePlaceKeyDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("kumamoto-bus-home", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("keys");
    let blocked = false;
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error("Home key database is blocked"));
    };
  });
}

async function homePlaceKey(newKey) {
  const db = await openHomePlaceKeyDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("keys", newKey ? "readwrite" : "readonly");
      const store = tx.objectStore("keys");
      const request = store.get("home-place");
      let key;
      request.onsuccess = () => {
        key = request.result ?? newKey;
        if (!request.result && newKey) store.add(newKey, "home-place");
      };
      tx.oncomplete = () => resolve(key);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

let homePlaceMutation = Promise.resolve();

async function loadHomePlace() {
  try {
    await homePlaceMutation;
    const payload = localStorage.getItem(homePlaceStorageKey);
    if (!payload) return null;
    const key = await homePlaceKey();
    return key ? await decryptHomePlace(key, JSON.parse(payload)) : null;
  } catch { return null; }
}

async function saveHomePlace(place) {
  const valid = validateHomePlace(place);
  if (!valid) return false;
  const saved = homePlaceMutation.then(async () => {
    try {
      const key = await homePlaceKey() ?? await homePlaceKey(
        await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]));
      const payload = await encryptHomePlace(key, valid);
      localStorage.setItem(homePlaceStorageKey, JSON.stringify(payload));
      return true;
    } catch { return false; }
  });
  homePlaceMutation = saved;
  return saved;
}

async function clearHomePlace() {
  const cleared = homePlaceMutation.then(() => localStorage.removeItem(homePlaceStorageKey));
  homePlaceMutation = cleared.catch(() => {});
  await cleared;
}

async function effectiveHomePlace() {
  return await loadHomePlace() ?? loadSimpleHomeStop();
}

// お知らせ文用の短い名前。ボタン名の末尾の「へ行く」は落とす
// （「市民病院へ行く」→「市民病院」）。それ以外の形はそのまま使う。
function destShortName(dest) {
  return dest.label.replace(/へ行く$/, "") || dest.label;
}

// 行き先リンクの圧縮形式（2026-12-08）。行き先が増えると無圧縮の
// リンクが LINE で何行にもなるため、新しく作るリンクは JSON を
// gzip 圧縮してから Base64URL にし、先頭に目印の "z" を付ける。
// 旧形式は JSON の Base64URL で先頭が必ず "eyJ" になるので混ざら
// ない。受け取り側は両形式を読める（すでに配られた旧リンクを壊さ
// ない）。圧縮・解凍はブラウザ標準の CompressionStream /
// DecompressionStream を使い、サーバーや外部の短縮サービスには
// 一切置かない（行き先は個人情報に近いので端末間だけで運ぶ）。
const destLinkCompressedPrefix = "z";

function bytesToBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 4096) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 4096));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(encoded) {
  const binary = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, ch => ch.charCodeAt(0));
}

async function pipeBytesThroughStream(bytes, transform) {
  const stream = new Blob([bytes]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// テキストを gzip 圧縮して、目印つきの Base64URL にする。圧縮の
// 仕組みが無い・失敗した時は null を返し、呼び出し側が従来形式に
// 倒す。
async function encodeDestLinkText(text) {
  if (typeof CompressionStream !== "function") return null;
  try {
    const gz = await pipeBytesThroughStream(
      new TextEncoder().encode(text), new CompressionStream("gzip"));
    return destLinkCompressedPrefix + bytesToBase64Url(gz);
  } catch { return null; }
}

// 行き先リンクの中身を JSON テキストに戻す。目印が無ければ旧形式
// としてそのまま解く。解凍できない・壊れている時は null。
async function decodeDestLinkText(encoded) {
  if (!encoded.startsWith(destLinkCompressedPrefix)) {
    try { return decodeSettingsText(encoded); } catch { return null; }
  }
  if (typeof DecompressionStream !== "function") return null;
  try {
    const bytes = await pipeBytesThroughStream(
      base64UrlToBytes(encoded.slice(destLinkCompressedPrefix.length)),
      new DecompressionStream("gzip"));
    return new TextDecoder().decode(bytes);
  } catch { return null; }
}

// 行き先リンクの組み立てと読み解き（#d=）。中身は { v: 1, dests }。
// 自宅のバス停（homeStop）がある時だけ home を足す。行き先0件では
// リンクを作らない（null を返す。本人の決定 2026-12-08：自宅だけを
// 渡す使い方は廃止し、自宅のバス停は行き先への任意の付け足しに
// した）。受け取り側は、すでに配られた自宅だけの旧リンクも従来
// どおり取り込める。
// 新しく作るリンクは圧縮形式を試みるが、材料が小さいと圧縮の
// 頭打ちで逆に長くなるため、従来形式より短くなる時だけ圧縮形式に
// し、圧縮が使えない環境でも従来形式に倒す。
// 行き先の受け渡しの材料（リンクと番号で共用）。{ v: 1, dests } に、
// 自宅のバス停がある時だけ home を足す。
function buildDestPayload(dests, homeStop = null) {
  const payload = { v: 1, dests: parseSimpleDests(dests) };
  const home = validateSimpleHomeStop(homeStop);
  if (home) payload.home = home;
  return payload;
}

async function buildDestLinkUrl(dests, homeStop = null) {
  const payload = buildDestPayload(dests, homeStop);
  // 行き先0件ではリンクを作らない（番号方式と揃える）。
  if (!payload.dests.length) return null;
  const text = JSON.stringify(payload);
  const plain = encodeSettingsText(text);
  const compressed = await encodeDestLinkText(text);
  const encoded = compressed && compressed.length < plain.length ? compressed : plain;
  const url = new URL(location.href);
  // この URL は QR の中身に使う。受け取りには送付済みの旧リンクと
  // 同じ #d= 形式を使い、URL の設定も従来どおりに保つ。
  url.search = "?openExternalBrowser=1";
  url.hash = `d=${encoded}`;
  return url.href;
}

function parseDestLinkPayload(text) {
  let parsed;
  try {
    parsed = JSON.parse(decodeSettingsText(text));
  } catch { return null; }
  if (!parsed || parsed.v !== 1) return null;
  const dests = parseSimpleDests(parsed.dests);
  return dests.length ? dests : null;
}

// リンクの中の「自宅のバス停」だけを読み解く。行き先が空のリンク
// でも自宅は受けられるよう、行き先の読み解きとは分けて用意する。
// 古いリンク（home 無し）では null になる。
function parseDestLinkHome(text) {
  let parsed;
  try {
    parsed = JSON.parse(decodeSettingsText(text));
  } catch { return null; }
  if (!parsed || parsed.v !== 1) return null;
  return validateSimpleHomeStop(parsed.home);
}

// 読み解いた材料（オブジェクト）から、行き先と自宅を取り出す。
// 版が違う・形が壊れている時は null。行き先が空でも自宅だけの
// 材料は受けられるよう、{ dests: null, home } の形も返す。
function destLinkParts(parsed) {
  if (!parsed || parsed.v !== 1) return null;
  const dests = parseSimpleDests(parsed.dests);
  return {
    dests: dests.length ? dests : null,
    home: validateSimpleHomeStop(parsed.home),
  };
}

// 圧縮形式も含めて行き先リンクを読み解く（非同期）。行き先と自宅を
// まとめて返す。解けない・壊れている時は null。
async function parseDestLinkDecoded(encoded) {
  const text = await decodeDestLinkText(encoded);
  if (text === null) return null;
  let parsed;
  try { parsed = JSON.parse(text); } catch { return null; }
  return destLinkParts(parsed);
}

// 番号で渡す（2026-12-08）：iPhone では Safari とホーム画面アプリ
// で保存場所が別々のため、リンクではホーム画面に配置済みのアプリ
// へ取り込めない。材料を Worker に一時的に預けて4桁の番号だけを
// 伝え、受け取る側はその番号で材料を取りに来る。預かりは10分だけ
// で、受け取りが完了したらサーバー側でも消える。作れたら番号と
// サーバー側の期限を返す。作れなければ null を返す。
async function createHandoffCode(dests, homeStop = null) {
  const payload = buildDestPayload(dests, homeStop);
  // 番号方式は行き先が1件以上ある時だけ（自宅だけでは作らない）。
  if (!payload.dests.length) return null;
  return issueHandoff(payload);
}

function createPickupCode(payload, dayStart) {
  const arrival = (dayStart + payload.alightTime * 60) * 1000;
  return issueHandoff(payload, Math.min(arrival + 3600000, Date.now() + 4 * 3600000));
}

async function revokePickupCode(code) {
  try {
    await fetch("/api/handoff/revoke", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }), keepalive: true,
    });
  } catch {
    // 通信できないときも便の選び直しは続ける。
  }
}

async function issueHandoff(payload, expiresAt) {
  try {
    const response = await fetch("/api/handoff", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payload, expiresAt }),
    });
    if (!response.ok) return null;
    const body = await response.json().catch(() => null);
    if (typeof body?.code !== "string" || !/^\d{4}$/.test(body.code)
      || !Number.isSafeInteger(body.expiresAt) || body.expiresAt <= 0) return null;
    return { code: body.code, expiresAt: body.expiresAt };
  } catch { return null; }
}

// 番号の受け取り。成功したら { ok: true, dests, home }、失敗したら
// { ok: false, reason } を返す（reason は expired / not_found /
// used / limited / error）。保存そのものは呼び出し側が applyDestLink で
// 行う（リンク取り込みと後処理を揃えるため）。
async function claimHandoffCode(code) {
  const result = await claimHandoffPayload(code);
  if (!result.ok) return result;
  const parts = result.payload.kind !== "pickup" && destLinkParts(result.payload);
  if (!parts || (!parts.dests && !parts.home)) return { ok: false, reason: "error" };
  return { ok: true, dests: parts.dests, home: parts.home };
}

async function claimPickupCode(code) {
  const result = await claimHandoffPayload(code, "pickup");
  if (result.ok && result.payload.kind !== "pickup") return { ok: false, reason: "destination" };
  return result;
}

async function claimHandoffPayload(code, expect) {
  let response;
  try {
    response = await fetch("/api/handoff/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, expect }),
    });
  } catch { return { ok: false, reason: "error" }; }
  if (response.status === 200) {
    const body = await response.json().catch(() => null);
    return body?.payload ? { ok: true, payload: body.payload } : { ok: false, reason: "error" };
  }
  if (expect === "pickup" && response.status === 422) return { ok: false, reason: "destination" };
  if (response.status === 410) return { ok: false, reason: "expired" };
  if (response.status === 409) return { ok: false, reason: "used" };
  if (response.status === 404) return { ok: false, reason: "not_found" };
  if (response.status === 429) return { ok: false, reason: "limited" };
  return { ok: false, reason: "error" };
}

// LINE のアプリ内ブラウザかどうか（UA に「Line/」を含む）。
function isLineInAppBrowser() {
  return typeof navigator !== "undefined" && /Line\//.test(navigator.userAgent || "");
}

// 読み解いた行き先と自宅の保存と、かんたんモードの有効化。同期で
// 読めた旧形式と、解凍を待った圧縮形式の共通の後処理。
// 保存成功は true、保存失敗は false、本人が取りやめた時は null。
function applyDestLink(dests, home, activateSimpleMode = true) {
  if (!dests && !home) return false;
  const warnings = [];
  if (dests) {
    const remaining = parseSimpleDests(dests).map(dest => JSON.stringify(dest));
    const removesOld = loadSimpleDests().some(dest => {
      const index = remaining.indexOf(JSON.stringify(dest));
      if (index < 0) return true;
      remaining.splice(index, 1);
      return false;
    });
    if (removesOld) warnings.push("今の行き先は、受け取った行き先に置き換わります。");
  }
  if (activateSimpleMode && document.documentElement.dataset.simple !== "on") {
    warnings.push("かんたんモードに切り替わります。");
  }
  if (warnings.length && !confirm(warnings.join("\n") + "\n受け取りますか？")) return null;

  if (dests && !saveSimpleDests(dests)) return false;
  if (home && !saveSimpleHomeStop(home)) return false;
  destImportNotice = dests ? dests.map(destShortName) : null;
  homeImportNotice = home ? home.name : null;
  // LINE の内ブラウザで開いた時は、標準ブラウザへの開き直しを
  // 案内する（保存が内ブラウザ側に残るため）。
  if (isLineInAppBrowser()) lineImportNotice = true;
  if (!activateSimpleMode) return true;
  // かんたんモードの有効化は head のスクリプトが dataset に読み込み
  // 済みなので、そちらも上書きしておく（この後の simple.js の初期化
  // が拾う）。保存キーも揃え、次回起動でも維持されるようにする。
  document.documentElement.dataset.simple = "on";
  try { localStorage.setItem("kumamoto-bus-simple", "on"); } catch {}
  return true;
}

// 圧縮形式の行き先リンクの取り込み。解凍が終わるまで待ってから
// 保存し、取り込めたかどうかを返す（呼び出し側が かんたんモードの
// 描き直しに使う）。
async function resolvePendingDestLink() {
  const encoded = pendingDestLink;
  pendingDestLink = null;
  if (!encoded) return false;
  const decoded = await parseDestLinkDecoded(encoded);
  if (!decoded) return false;
  return applyDestLink(decoded.dests, decoded.home) === true;
}

// リンクを開いた側：#d= があれば検証して保存し、かんたんモードを
// 有効にして、お知らせの材料を残す。
// 設定の取り込み（#s=）がハッシュを消すより前に呼ぶ必要があるため、
// importSettingsFromHash の直前で実行する。
function importDestsFromHash() {
  const match = /(?:^#|&)d=([A-Za-z0-9_-]+)/.exec(location.hash);
  if (!match) return;
  try { history.replaceState(null, "", location.pathname + location.search); } catch {}
  // 圧縮形式は解凍が非同期なので、材料だけ控えて初期化の後に回す。
  if (match[1].startsWith(destLinkCompressedPrefix)) {
    pendingDestLink = match[1];
    return;
  }
  applyDestLink(parseDestLinkPayload(match[1]), parseDestLinkHome(match[1]));
}
importDestsFromHash();
importSettingsFromHash();
// 音声認識を確実に止めるための見張りタイマー。結果が確定しても、
// 端末によっては（iOS Safari 等）認識が止まらず end イベントも返ら
// ないことがあるため、開始時に仕掛けて制限時間を超えたら強制的に
// 止め、表示を戻す（reset）。戻り値は見張りの解除関数で、通常の
// 終了時（end・結果確定・再タップ）に呼ぶ。
function voiceStopGuard(recognition, reset, limitMs = 10000) {
  const timer = setTimeout(() => {
    try { recognition.stop(); } catch { /* 既に止まっていれば何もしない */ }
    reset();
  }, limitMs);
  return () => clearTimeout(timer);
}

// 音声認識の所有権は3つの入口（バス停検索・行き先検索・声で行き方）で
// 共有する（監査ラウンド7・A2）。別の入口で聞き取りを始めたら前の
// 認識を止め、かんたんモードへの切替でも止める。所有権を持つ側は
// 自分の終了時に releaseVoiceSession で手放す。
let voiceSessionOwner = null;
function claimVoiceSession(stop) {
  if (voiceSessionOwner) {
    const previous = voiceSessionOwner;
    voiceSessionOwner = null;
    try { previous.stop(); } catch { /* 止められなくても所有権は移す */ }
  }
  const owner = { stop };
  voiceSessionOwner = owner;
  return owner;
}
function releaseVoiceSession(owner) {
  if (voiceSessionOwner === owner) voiceSessionOwner = null;
}
function stopVoiceSession() {
  if (!voiceSessionOwner) return;
  const owner = voiceSessionOwner;
  voiceSessionOwner = null;
  try { owner.stop(); } catch { /* 表示の復帰は所有者側の終了処理に任せる */ }
}

// 描画の世代管理（共通部品）。描画を始める側が next() で番号を取り、
// 非同期の待ち・then・再入しうる呼び出しを跨いだ後ろで DOM に足す前には、
// isCurrent(番号) で「まだ自分の描画が最新か」を確かめる。古い世代が
// 新しい世代の画面へ後付けすると、同じ部品が二重に出る（2026-12-06 の
// 発車案内の二重表示が実例）。約束ごとの全体は ARCHITECTURE.md の
// 「描画の所有権と世代管理」に書く。
function makeGenerationGuard() {
  let current = 0;
  return {
    next: () => ++current,
    isCurrent: token => token === current,
    invalidate: () => { current += 1; },
  };
}

const jst = 9 * 3600;
const daySeconds = 86400;
// 濁点・半濁点の有無違い（はし/ばし、たさき/たざき）を吸収するため、
// 濁音・半濁音を基本のかなに寄せる。クエリ側と検索文字列側の両方に
// normalize が掛かるので、表記ゆれがあっても照合できる。
const dakutenFold = {
  "が": "か", "ぎ": "き", "ぐ": "く", "げ": "け", "ご": "こ",
  "ざ": "さ", "じ": "し", "ず": "す", "ぜ": "せ", "ぞ": "そ",
  "だ": "た", "ぢ": "ち", "づ": "つ", "で": "て", "ど": "と",
  "ば": "は", "び": "ひ", "ぶ": "ふ", "べ": "へ", "ぼ": "ほ",
  "ぱ": "は", "ぴ": "ひ", "ぷ": "ふ", "ぺ": "へ", "ぽ": "ほ",
  "ゔ": "う",
};
const normalize = value => value.normalize("NFKC").trim().toLowerCase()
  .replace(/[ァ-ヶ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60))
  .replace(/[がぎぐげござじずぜぞだぢづでどばびぶべぼぱぴぷぺぽゔ]/g, ch => dakutenFold[ch]);

function groupKey(stop) {
  return [stop.name, stop.pf ?? "", stop.agency].join("\n");
}

const clock = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const timeText = seconds => clock.format(seconds * 1000);
let data, tripMap = [], routeMap = [], fares = {}, stopsById, stopsByName, stopsByLabel, stopSearch;
// 時刻表（lite・本体・復旧用のいずれか）が読み込まれたか。
let fullLoaded = false;
let fullLoadFailed = false;
// 遅延読み込みの状態。trip-map / route-map は発車案内が使えるように
// なってから、fares は運賃を表示する詳細画面を開いてから読む。
// 初回表示用の lite と帯域を取り合わないための分割で、
// 読み手は ensureTripMap / ensureRouteMap / ensureFareIndex。
let tripMapPromise = null, routeMapPromise = null, faresPromise = null;
// 路線情報（stops-routes.json）と緯度経度（stops-geo.json）の遅延
// 読み込み状態。lite 採用時のみ未完了で始まり、時刻表本体（全部
// 入り）を採用した場合は最初から完了扱いにする。
let routeInfoPromise = null, geoPromise = null;
let routeInfoReady = false, geoReady = false;
let faresState = "idle"; // idle | loading | ready | failed
let stopIndexById, stopRoutes = [];
let routeCodeIndex = new Map();
let selection, activeBus;
// 降車アラームの状態。{ key, target, fired, arrived }。key は対象の便を
// 特定する文字列で、別の便・別のバス停を開いたら解除する。
let alightAlarm = null;
let speechBuses = [];
let speechSpeaking = false;
let expressOnly = false;
let headFilter = null;
let fulldayMode = false;
let platformFilter = null;
let headChipsExpanded = false;
let platformChipsExpanded = false;
// 折りたたみ式の絞り込み（A案・採用）: 絞り込みチップ群を開いているか。
let filtersOpen = false;
let realtime = { trips: {}, alerts: [] };
const tripSeenAt = new Map();

// サーバー側の運行データは便がちらついて欠けることがある。いま表示に
// 使っている便が今回の応答から消えていても、最後に見てから150秒以内
// なら前回のデータで表示を続ける（サーバー側の補完は接続先ごとの
// キャッシュ頼みで効かないことがあるため、こちらでも補う）。
function smoothRealtime(fresh, tripIds) {
  const generatedAt = fresh.generatedAt ?? Math.floor(Date.now() / 1000);
  for (const tripId of Object.keys(fresh.trips)) tripSeenAt.set(tripId, generatedAt);
  for (const tripId of tripIds) {
    if (tripId in fresh.trips) continue;
    const lastSeenAt = tripSeenAt.get(tripId);
    if (lastSeenAt !== undefined && generatedAt - lastSeenAt <= 150 && realtime.trips[tripId]) {
      fresh.trips[tripId] = realtime.trips[tripId];
    }
  }
  for (const [tripId, lastSeenAt] of tripSeenAt) {
    if (generatedAt - lastSeenAt > 150) tripSeenAt.delete(tripId);
  }
}
// 運行情報の鮮度表示。状態（live/stale/offline）と表示中データの
// 時点（realtime.feedAt、無ければ generatedAt）から文面を組み立てる。
// 時刻表だけの表示に落ちている時は、その旨を正直に出す。
let rtState = "loading";
// 予測を使い続ける上限（秒）。予測の時点からこの秒数を過ぎたら、
// 古い予測は捨てて時刻表の時刻で表示する（古い遅れ予測を頼りに
// バスを逃さないため）。定期更新は30秒周期なので、180秒は約6回分の
// 更新にあたる。
// 受信した時刻では測らない。配信元が止まってサーバーが同じ古い情報を
// 返し続けた場合、受信のたびに期限が延びて古い予測が生き続け、
// 発車表示・現在位置・降車アラームが古い遅れで判定し続けてしまう。
// 鮮度は便ごとに、その予測自体の更新時刻で判断する。
// 全体の feedAt は他社やお知らせの新しさで進むため、それで全便を
// 判定すると一社の古い予測が延命されてしまう（レビュー第4弾・高2）。
// 遅れ予測の鮮度は、予測自体の時刻（trip.delayAt、配信側が TripUpdate
// の時刻か便フィードのヘッダー時刻を付けたもの）だけで測る。車両位置
// の時刻で埋まった feedAt では測らない：時刻の無い古い遅れが車両位置
// の新しさで新鮮に見えてしまう（レビュー第5弾・高1）。予測を持つのに
// delayAt が無い便は、時刻を確かめられないので予測を使わない。
// 予測を持たない便（車両位置だけ）は従来どおり feedAt で判断する。
// trip を渡さない呼び出し（状態表示用）は全体の時点で判定する。
// 発車表示・現在位置・降車アラームはすべて currentTrip の判定を
// 通るので、便ごとの鮮度の物差しはここに一本化する。
const RT_PREDICTION_TTL = 180;
function predictionsLive(trip) {
  let at;
  if (trip) {
    const hasPrediction = trip.delay != null
      || (trip.stops && Object.keys(trip.stops).length)
      || (trip.sequence && Object.keys(trip.sequence).length);
    at = hasPrediction ? trip.delayAt
      : (trip.feedAt ?? realtime.feedAt ?? realtime.generatedAt);
  } else {
    at = realtime.feedAt ?? realtime.generatedAt;
  }
  return at > 0 && Date.now() / 1000 - at <= RT_PREDICTION_TTL;
}
function ageText(at) {
  const age = Math.max(0, Math.floor(Date.now() / 1000) - at);
  if (age < 60) return `${age}秒前`;
  if (age < 3600) return `${Math.floor(age / 60)}分前`;
  return `${Math.floor(age / 3600)}時間前`;
}
function rtStatusText() {
  // 表示する時刻は、サーバーが組み立てた時刻（generatedAt）ではなく
  // フィード自体の時点（feedAt）。上流が古いデータを返し続けても、
  // その古さがそのまま見えるようにする。feedAt が無い応答では
  // generatedAt に落とす。
  const at = realtime.feedAt ?? realtime.generatedAt;
  if (rtState === "live") {
    return at ? `運行情報 ${timeText(at)} 更新（${ageText(at)}）` : "運行情報を表示しています。";
  }
  if (rtState === "stale") {
    // 予測の鮮度が切れていたら、時刻は時刻表で表示しているので文面も合わせる。
    if (at && !predictionsLive()) {
      return `運行情報を更新できないため、時刻表で表示しています（最後の更新 ${timeText(at)}・${ageText(at)}）`;
    }
    return at ? `運行情報を更新できないため、${timeText(at)}時点の情報を表示しています（${ageText(at)}）`
      : "運行情報を更新できていません。";
  }
  if (rtState === "offline") {
    if (at && !predictionsLive()) {
      return `運行情報に接続できないため、時刻表で表示しています（最後の情報 ${timeText(at)}・${ageText(at)}）`;
    }
    return at ? `運行情報に接続できないため、${timeText(at)}時点の情報を表示しています（${ageText(at)}）`
      : "運行情報が取れていないため、時刻表で表示しています。";
  }
  return "運行情報を読み込んでいます…";
}
let rtPainted = "";
let rtFreshPainted = null;
function paintRtStatus(force = false) {
  // 裏画面では描き直しても見えず電池の無駄になるため何もしない。
  // 表に戻れば1秒周期の呼び出しがその場で描き直す（鮮度フラグも
  // その時に進むため、裏で止まっていた間の切り替わりも拾える）。
  if (document.hidden) return;
  const el = $("bus-status");
  if (!el) return;
  // 予測の鮮度が切れた（または戻った）ら、状態文だけでなく発車表示も
  // その場で描き直す（文面と時刻表示が食い違わないように）。
  // 鮮度フラグは描き直しより先に更新する。renderDepartures は末尾で
  // paintRtStatus を呼び戻すため、フラグが古いままだと切り替わりを
  // 再検知し続けて相互再帰（RangeError）になる。
  const fresh = predictionsLive();
  const flipped = rtFreshPainted !== null && fresh !== rtFreshPainted;
  rtFreshPainted = fresh;
  if (flipped && fullLoaded) {
    renderDepartures();
    updateDetails();
    renderUsual();
  }
  // 終バス後は運行情報の鮮度文を消す（時刻表だけの画面で、更新が
  // 生きているように見せない）。自分が描いた文だけを消し、共有
  // リンクのコピー完了など別の文面が表示されている間は触らない。
  if (rtQuietHours()) {
    if (rtPainted && el.textContent === rtPainted) el.textContent = "";
    rtPainted = "";
    el.classList.remove("rt-old");
    return;
  }
  // 共有リンクのコピー完了など、別の文面が表示されている間は触らない。
  if (!force && rtPainted && el.textContent !== rtPainted) return;
  rtPainted = rtStatusText();
  el.textContent = rtPainted;
  el.classList.toggle("rt-old", rtState === "stale" || rtState === "offline");
}
let map, routeLine, routeCasing, routePassedLine, routeLatLngs, routeStopsLayer, vehicleLayer, myLocationLayer, routeRequest;
let placeRequest;
let placeLastRequest = -Infinity;
const placeCache = new Map();

// 地名検索の「現在の世代」を開始する。前の検索（フォーム送信・カテゴリ
// 検索・声で行き方）がまだ待機中なら中断し、新しい世代を返す。待機から
// 戻った処理は、自分の世代が中断されていないかを確認してから画面を
// 触る（監査ラウンド7・A3：声で行き方だけがこの世代管理の外にあり、
// 古い行き先が後から選ばれることがあった）。
function beginPlaceSearch() {
  placeRequest?.abort();
  const request = new AbortController();
  placeRequest = request;
  return request;
}

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

// 失敗の状態文の出し方（利用者の声への改善 2026-12-08）。失敗は
// 小さな薄い文字だと気づかれないため、帯状の見た目（.status-error）
// で出す。成功・案内の文は従来どおりで、この関数を通さない。
// scroll=true の時（検索ボタンを押した直後の失敗）は、文の位置へ
// 画面を寄せて「押した結果がここに出た」と分かるようにする。
function showStatusError(el, text, scroll = false) {
  el.textContent = text;
  el.hidden = false;
  el.classList.add("status-error");
  if (scroll) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

// 帯状の見た目を落とす（同じ要素に案内文を出す前に呼ぶ）。
function clearStatusError(el) {
  el.classList.remove("status-error");
}

// 読み込み中の骨組み（スケルトン）。発車行（時刻・行き先・カウントダウン）
// の形をしたグレーのブロックで、実データに置き換わるまでの形を保つ。
function skeletonRow() {
  const row = element("div", undefined, "skel-row");
  row.append(
    element("span", undefined, "skel-bar skel-time"),
    element("span", undefined, "skel-bar skel-dest"),
    element("span", undefined, "skel-bar skel-cd"),
  );
  return row;
}

function skeletonRows(count) {
  const box = element("div", undefined, "skel");
  box.setAttribute("aria-hidden", "true");
  for (let i = 0; i < count; i++) box.append(skeletonRow());
  return box;
}

// 発車カード1枚分のスケルトン（見出し行＋行き先の行）。
function skeletonCard() {
  const card = element("article", undefined, "bus skel");
  card.setAttribute("aria-hidden", "true");
  card.append(skeletonRow(), element("span", undefined, "skel-bar skel-line"));
  return card;
}

function button(label, action, pressed) {
  const node = element("button", label);
  node.type = "button";
  if (pressed !== undefined) node.setAttribute("aria-pressed", pressed);
  node.addEventListener("click", action);
  return node;
}

function listItem(parent, ...contents) {
  const node = element("li");
  node.append(...contents);
  parent.append(node);
  return node;
}

function initKeyboardTabBar() {
  const inputTypes = ["text", "search", "tel", "number", "email", "url", "password"];
  function updateBar() {
    const el = document.activeElement;
    const editing = el && !el.readOnly && el.inputMode !== "none" &&
      (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && inputTypes.includes(el.type)));
    document.body.classList.toggle("text-input-focused", Boolean(editing));
  }
  document.addEventListener("focusin", updateBar);
  // 入力欄同士の移動では、次のフォーカスが決まってから判定する。
  document.addEventListener("focusout", () => setTimeout(updateBar, 0));
  updateBar();
}
initKeyboardTabBar();

// 配色は熊本城ブラック固定（:root の変数がその配色）。切り替えは持たない。
const fontKey = "kumamoto-bus-font";
let fontToggles = [];
function applyFont(size) {
  document.documentElement.dataset.font = size;
  for (const fontToggle of fontToggles) {
    const large = size === "large";
    fontToggle.setAttribute("aria-pressed", String(large));
    const state = fontToggle.querySelector(".display-state");
    if (state) state.textContent = large ? "大きい" : "標準";
  }
  try { localStorage.setItem(fontKey, size); } catch { /* 保存できない環境では切り替えだけ行う */ }
}
try {
  fontToggles = document.querySelectorAll("[data-font-toggle]");
  for (const fontToggle of fontToggles) {
    fontToggle.addEventListener("click", () => applyFont(document.documentElement.dataset.font === "large" ? "normal" : "large"));
  }
  applyFont(document.documentElement.dataset.font || "normal");
} catch (error) { console.warn("font", error); }

function initAdsToggle() {
  const toggle = $("ads-toggle");
  if (!toggle) return;
  const key = "kumamoto-bus-ads-off";
  const state = toggle.querySelector(".display-state");
  let adsOff = false;
  try { adsOff = localStorage.getItem(key) === "1"; } catch { /* 未保存扱い */ }
  function render() {
    toggle.setAttribute("aria-pressed", String(adsOff));
    if (state) state.textContent = adsOff ? "オン" : "オフ";
  }
  toggle.addEventListener("click", () => {
    adsOff = !adsOff;
    try { localStorage.setItem(key, adsOff ? "1" : "0"); } catch { /* 表示だけ切り替える */ }
    render();
  });
  render();
}
try {
  initAdsToggle();
} catch (error) { console.warn("ads-toggle", error); }

// のぞき見防止カバー。画面の描画や更新には触れず、上に重ねるだけ。
function initPrivacyVeil() {
  const veil = $("privacy-veil");
  if (!veil) return;
  const toggle = $("veil-toggle");
  const time = $("veil-time");
  const qr = $("simple-qr");
  if (!toggle || !time || !qr) return;
  const key = "kumamoto-bus-veil";
  let on = false;
  let sec = 60;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    on = saved?.on === true;
    if ([10, 30, 60, 120, 300].includes(saved?.sec)) sec = saved.sec;
  } catch { /* 保存内容が壊れていたら既定値を使う */ }

  // カバーの絵は出るたびにランダム（棒立ちは少し多め）。動きを減らす設定ではアニメーション版を除く。
  const veilImg = typeof veil.querySelector === "function" ? veil.querySelector("img") : null;
  const veilVariants = [
    { src: "/cover-blue.webp", cls: "" },
    { src: "/cover-blue.webp", cls: "" },
    { src: "/cover-wave.webp", cls: "v-wave" },
    { src: "/cover-bus.webp", cls: "v-bus" },
  ];
  function pickVeilVariant() {
    if (!veilImg) return;
    let candidates = veilVariants;
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      candidates = veilVariants.filter(variant => variant.cls !== "v-wave");
    }
    const variant = candidates[Math.floor(Math.random() * candidates.length)];
    veilImg.src = variant.src;
    veilImg.className = variant.cls;
  }

  let timer;
  function isVeilBlocked() {
    const activeElement = document.activeElement;
    return document.hidden || !qr.hidden || activeElement?.matches("input, textarea") || activeElement?.isContentEditable;
  }
  function restartVeilTimer() {
    clearTimeout(timer);
    if (!on || !veil.hidden || isVeilBlocked()) return;
    timer = setTimeout(showVeilIfAllowed, sec * 1000);
  }
  function showVeilIfAllowed() {
    if (isVeilBlocked()) return;
    pickVeilVariant();
    veil.hidden = false;
  }
  function renderVeilSettings() {
    toggle.setAttribute("aria-pressed", String(on));
    const state = toggle.querySelector(".display-state");
    if (state) state.textContent = on ? "オン" : "オフ";
    time.value = String(sec);
    restartVeilTimer();
  }
  function saveVeilSettings() {
    try { localStorage.setItem(key, JSON.stringify({ on, sec })); } catch { /* 今回だけ反映 */ }
    renderVeilSettings();
  }
  toggle.addEventListener("click", () => {
    on = !on;
    saveVeilSettings();
  });
  time.addEventListener("change", () => {
    sec = Number(time.value);
    saveVeilSettings();
  });

  // タッチから生成されるクリックも止め、下のボタンを押さない。
  function dismiss(event) {
    event.preventDefault();
    event.stopPropagation();
    veil.hidden = true;
    restartVeilTimer();
  }
  veil.addEventListener("touchstart", dismiss, { passive: false });
  veil.addEventListener("mousedown", event => event.preventDefault());
  veil.addEventListener("click", dismiss);
  veil.addEventListener("wheel", dismiss, { passive: false });
  document.addEventListener("keydown", event => {
    if (!veil.hidden) dismiss(event);
    else restartVeilTimer();
  }, true);
  for (const type of ["pointerdown", "click", "scroll", "focusin", "focusout"]) {
    document.addEventListener(type, restartVeilTimer, true);
  }
  document.addEventListener("visibilitychange", () => {
    veil.hidden = true;
    restartVeilTimer();
  });
  // QR画面を閉じた時点から数え直す。再描画で同じ値を書いた場合は無視する。
  new MutationObserver(records => {
    if (records.some(record => (record.oldValue !== null) !== qr.hidden)) restartVeilTimer();
  }).observe(qr, { attributeFilter: ["hidden"], attributeOldValue: true });
  renderVeilSettings();
}
try {
  initPrivacyVeil();
} catch (error) { console.warn("privacy-veil", error); }

const romajiKey = "kumamoto-bus-romaji";
let romajiToggles = [];
let romajiOn = false;
function applyRomaji(on) {
  romajiOn = on;
  document.documentElement.dataset.romaji = on ? "on" : "off";
  for (const romajiToggle of romajiToggles) {
    romajiToggle.setAttribute("aria-pressed", String(on));
    const state = romajiToggle.querySelector(".display-state");
    if (state) state.textContent = on ? "オン" : "オフ";
  }
  try { localStorage.setItem(romajiKey, on ? "on" : "off"); } catch { /* 保存できない環境では切り替えだけ行う */ }
}
try {
  romajiToggles = document.querySelectorAll("[data-romaji-toggle]");
  for (const romajiToggle of romajiToggles) {
    romajiToggle.addEventListener("click", () => {
      applyRomaji(!romajiOn);
      // 表示中の各欄を描き直して、その場でローマ字の有無を切り替える。
      renderUsual();
      if (lastStopSearch) renderStopResults(lastStopSearch.query, lastStopSearch.limit);
      if (selection) renderDepartures();
      if (activeBus) updateDetails();
    });
  }
  applyRomaji(document.documentElement.dataset.romaji === "on");
} catch (error) { console.warn("romaji", error); }

function selectBottomTab(tab) {
  for (const current of $("bottom-bar").querySelectorAll("[aria-current]")) {
    current.removeAttribute("aria-current");
  }
  tab.setAttribute("aria-current", "true");
}

let homeScrollTop = 0;

let restoreBeforeReturn = null;

function leaveReturnView() {
  $("home-view")?.classList.remove("gohome");
  if (!restoreBeforeReturn) return;
  const restore = restoreBeforeReturn;
  restoreBeforeReturn = null;
  restore();
}

function openBottomView(viewId, tabId, focusId) {
  const viewIds = ["settings-view", "my-route-view", "favorites-view", "duty-view", "create-view", "delay-record-view"];
  if ($("pickup-view")) viewIds.push("pickup-view");
  if (!viewIds.includes(viewId) || !$("home-view") || !viewIds.every(id => $(id)) || !$("bottom-bar") || !$(tabId) || !$(focusId)) return;
  leaveReturnView();
  if (!$("home-view").hidden) homeScrollTop = window.scrollY;
  $("home-view").hidden = true;
  $("settings-view").hidden = viewId !== "settings-view";
  if (viewId !== "my-route-view" && !$("my-route-view").hidden) resetMyRouteForm();
  $("my-route-view").hidden = viewId !== "my-route-view";
  $("favorites-view").hidden = viewId !== "favorites-view";
  $("duty-view").hidden = viewId !== "duty-view";
  $("create-view").hidden = viewId !== "create-view";
  $("delay-record-view").hidden = viewId !== "delay-record-view";
  if ($("pickup-view")) $("pickup-view").hidden = viewId !== "pickup-view";
  if (viewId !== "pickup-view" && typeof closePickup === "function") closePickup();
  selectBottomTab($(tabId));
  window.scrollTo({ top: 0 });
  $(focusId).focus();
}

function openSettingsView(focusId = "settings-title") {
  if (simpleMode) return applySimpleMode(true, false, "settings");
  openBottomView("settings-view", "bottom-settings-button", focusId);
  void paintHomeSettings();
}

function openDutyView() {
  openBottomView("duty-view", "bottom-home", "duty-title");
}

function showHomeView({ keepNearby = false } = {}) {
  // 別タブから検索や旅程を開く場合も、付近の一覧を残さない。
  if (!keepNearby && selection?.distances) closeStopView();
  // 通常のホーム表示に戻る時は「帰る画面」状態を落とす。早期 return の
  // 前に落とすのは、表示中のホームでホームボタンが押された時も通常表示に
  // 戻すため（returnHome はこの後に gohome を付け直す）。
  leaveReturnView();
  if (!$("home-view") || !$("settings-view") || !$("my-route-view") || !$("favorites-view") || !$("duty-view") || !$("create-view") || !$("home-view").hidden) return false;
  const favorites = $("place-favs");
  if (favorites && favorites.parentNode === $("favorites-view") && !$("home-place-favs")) return false;
  if ($("pickup-view")) $("pickup-view").hidden = true;
  if (typeof closePickup === "function") closePickup();
  $("duty-view").hidden = true;
  $("settings-view").hidden = true;
  if (!$("my-route-view").hidden) resetMyRouteForm();
  $("my-route-view").hidden = true;
  $("favorites-view").hidden = true;
  $("create-view").hidden = true;
  $("delay-record-view").hidden = true;
  if (favorites && favorites.parentNode === $("favorites-view")) $("home-place-favs").append(favorites);
  $("home-view").hidden = false;
  return true;
}

// 各ボタンの処理より先に止め、破棄が選ばれた時だけ元の操作を再開する。
let pendingMyRouteExit = null;
function guardMyRouteExit(event) {
  if (!$("my-route-view") || $("my-route-view").hidden || !myRouteFrom) return;
  event.stopImmediatePropagation();
  if (pendingMyRouteExit) return;
  pendingMyRouteExit = event.currentTarget;
  $("my-route-confirm").hidden = false;
  lockBodyScroll();
  $("my-route-continue").focus();
}

function closeMyRouteConfirm(discard) {
  const target = pendingMyRouteExit;
  if (!target) return;
  pendingMyRouteExit = null;
  $("my-route-confirm").hidden = true;
  unlockBodyScroll();
  if (discard) {
    resetMyRouteForm();
    target.click();
  } else {
    target.focus();
  }
}

try {
  for (const id of ["my-route-cancel", "bottom-home", "bottom-favorites", "bottom-create",
    "bottom-return", "bottom-qr", "bottom-settings-button"]) {
    $(id)?.addEventListener("click", guardMyRouteExit, true);
  }
  $("my-route-continue")?.addEventListener("click", () => closeMyRouteConfirm(false));
  $("my-route-discard")?.addEventListener("click", () => closeMyRouteConfirm(true));

  $("bottom-home")?.addEventListener("click", () => {
    if (simpleMode) return applySimpleMode(true, false);
    selectBottomTab($("bottom-home"));
    if (showHomeView()) {
      window.scrollTo({ top: homeScrollTop });
      return;
    }
    const itinerary = $("itinerary");
    const detail = $("itin-detail");
    if ((itinerary && !itinerary.hidden) || (detail && !detail.hidden)) {
      if (currentItinerary?.item.fromMyRoute) {
        if (itinerary) itinerary.hidden = true;
        if (detail) detail.hidden = true;
        window.scrollTo({ top: 0 });
      } else {
        $("itinerary-back")?.click();
      }
    } else {
      window.scrollTo({ top: 0 });
    }
  });
} catch (error) { console.warn("bottom-bar", error); }

function openFavoritesView() {
  $("favorites-view").append($("place-favs"));
  openBottomView("favorites-view", "bottom-favorites", "favorites-title");
  if ($("my-route-cards")) {
    for (const [name, entry] of myRouteTimetables) {
      if (entry.status === "failed") myRouteTimetables.delete(name);
    }
    renderFavoritesView();
    void refreshRealtime();
  }
}

try {
  $("pickup-entry")?.addEventListener("click", () => openPickup());
  $("bottom-favorites")?.addEventListener("click", openFavoritesView);

  $("bottom-settings-button")?.addEventListener("click", () => openSettingsView());
} catch (error) { console.warn("bottom-bar", error); }

function clickableCard(card, action, label) {
  card.classList.add("clickable");
  card.setAttribute("role", "button");
  card.setAttribute("tabindex", "0");
  card.setAttribute("aria-label", label);
  card.addEventListener("click", action);
  card.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); action(); }
  });
  return card;
}
