"use strict";
// 「バスが近づいたら知らせる」（Web Push）の登録まわり。送信は worker の
// Cron が毎分チェックして行う。購読はワンショットで、登録時にこの画面が
// 「次のバス」（発車予定・行き先ラベル・RT 照合キー・通知タイミング）を
// 一緒に送り、サーバーはそのバスの予測発車の◯分前（5／10／15分から
// 選択、既定10分）に1通だけ送る。
// 「毎日」を選ぶと、同じ便の今後7日分の発車エポックも一緒に送り、
// サーバーは先頭から消費して毎日知らせる。リストが尽きるとサーバー側は
// 休眠し、この画面は起動のたびに7日分を再計算して、変わっていれば
// silent で送り直す（再充填）。再充填に必要な便の特定情報（乗るバス停・
// 便・発車分・行き先ラベル・RT 照合キー）は端末側の購読一覧に持つ。
// 使える条件: サーバーに VAPID 鍵がある（/api/push/key が enabled）、
// PushManager が使える（iOS はホーム画面に追加したアプリでのみ有効）、
// Service Worker の登録がある（pushManager は SW 経由で使うため。
// sw.js 本体は別 PR で追加される）。
const pushStopsKey = "kumamoto-bus-push-stops";
let pushPublicKey = null;
let pushRegistration = null;
let pushStops = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(pushStopsKey));
    return Array.isArray(saved) ? saved.filter(entry => entry && (entry.name || entry.id)) : [];
  } catch { return []; }
})();
let pushNote = null;
let pushKindChoice = "once"; // 登録時の「今日だけ／毎日」の選択（再描画をまたいで保持）
let pushOptionsFor = null; // 通知の選択肢を展開中のバス停（未展開なら null、バス停ごとに覚える）

// 通知タイミング（何分前に知らせるか）の選択。端末ごとに覚える。
const pushLeadKey = "kumamoto-bus-push-lead";
const pushLeadOptions = [5, 10, 15];
let pushLeadMinutes = (() => {
  try {
    const saved = Number(localStorage.getItem(pushLeadKey));
    return pushLeadOptions.includes(saved) ? saved : 10;
  } catch { return 10; }
})();

function savePushLead() {
  try { localStorage.setItem(pushLeadKey, String(pushLeadMinutes)); } catch {}
}

// 購読中レコードに記録されたタイミング（旧レコードは未記録＝10分）。
function leadMinutesOf(entry) {
  return pushLeadOptions.includes(entry?.leadMinutes) ? entry.leadMinutes : 10;
}

function pushStopOf(target) {
  const stop = target.stopId ? stopsById?.get(target.stopId) : undefined;
  return { name: target.stopName ?? stop?.name, id: target.stopId ?? undefined };
}

function samePushStop(a, b) {
  return (a.name ?? null) === (b.name ?? null) && (a.id ?? null) === (b.id ?? null);
}

function reconcilePushStops(localStops, retainedStops, canRemove = () => true) {
  if (!Array.isArray(retainedStops)) return localStops;
  return localStops.filter(entry => !canRemove(entry) || retainedStops.some(stop => samePushStop(entry, stop)));
}

function savePushStops() {
  try { localStorage.setItem(pushStopsKey, JSON.stringify(pushStops)); } catch {}
}

// 「今日だけ」の通知は対象便の発車時刻（departAt）を端末側にも持ち、
// 過ぎたら登録表示を自動で落とす。サーバー側も発車後に予約を掃除
// するが、端末の表示だけが残り続けないための二重化。発車時刻を
// 持たない旧レコードと「毎日」の登録は対象にしない。
function pruneExpiredPushStops() {
  const now = Date.now();
  const kept = pushStops.filter(entry => entry.kind === "daily"
    || !Number.isFinite(entry.departAt) || entry.departAt > now);
  if (kept.length !== pushStops.length) {
    pushStops = kept;
    savePushStops();
  }
}

async function initPush() {
  try {
    const response = await fetch("/api/push/key");
    if (!response.ok) return;
    const info = await response.json();
    if (!info.enabled || !info.publicKey) return;
    pushPublicKey = info.publicKey;
  } catch { return; }
  // Push が実際に使える環境（iOS はホーム画面に追加したアプリ内だけ）では
  // Service Worker の登録も拾う。使えない環境でも、サーバーが有効なら
  // ボタンと「ホーム画面への追加が必要」の案内を出すため再描画はする。
  if (("PushManager" in window) && ("Notification" in window) && ("serviceWorker" in navigator)) {
    try {
      pushRegistration = (await navigator.serviceWorker.getRegistration()) ?? null;
    } catch { pushRegistration = null; }
  }
  if (selection) renderDepartures();
  await refillDailyPush();
}

// 毎日購読の対象便について、今後7日分の発車エポック（ミリ秒）を
// 時刻表から計算する。便（trip）は運行日ごとに同じ発車分で走るので、
// 乗るバス停の発車行がある運行グループが、その日に走るかを7日分
// （深夜便の前日サービス分も拾うため前日から）見て並べる。
function dailyUpcoming(anchor, nowMs = Date.now()) {
  const groups = new Set();
  for (const [group, rows] of Object.entries(data.times[anchor.id] ?? {})) {
    if (rows.some(([minutes, , , index]) => index === anchor.trip && minutes === anchor.minutes)) {
      groups.add(group);
    }
  }
  if (!groups.size) return [];
  const epochs = [];
  const midnight = Math.floor((nowMs / 1000 + jst) / daySeconds) * daySeconds - jst;
  for (let offset = -1; offset < 7 && epochs.length < 7; offset++) {
    const day = serviceDay(midnight + offset * daySeconds);
    for (const group of groups) {
      if (!runsOn(data.groups[group], day)) continue;
      const at = (day.start + anchor.minutes * 60) * 1000;
      if (at > nowMs) epochs.push(at);
    }
  }
  return [...new Set(epochs)].sort((a, b) => a - b).slice(0, 7);
}

// 同じ版では便番号と発車分を優先する。改正後や版のない旧登録は
// 発車分・路線名・行き先名から便番号を一つに絞れる場合だけ使う。
function resolveDailyAnchor(entry) {
  const rows = Object.values(data.times[entry.anchorId] ?? {}).flat();
  if (entry.timetableVersion === data.version
      && rows.some(([minutes, , , index]) => index === entry.trip && minutes === entry.minutes)) {
    return entry.trip;
  }
  if (entry.routeName == null || entry.headName == null) return null;
  let found = null;
  for (const [minutes, route, head, index] of rows) {
    if (minutes !== entry.minutes || data.routes[route] !== entry.routeName
        || data.heads[head] !== entry.headName) continue;
    if (found !== null && found !== index) return null;
    found = index;
  }
  return found;
}

// 毎日購読の再充填: 起動時に端末側の購読一覧にある「毎日」について
// 7日分を再計算し、購読先か発車リストが変わっていれば送り直す。
// サーバー側で休眠した購読はこれで目覚める。確認通知は silent で抑止。
async function refillDailyPush() {
  if (!pushRegistration || !fullLoaded) return;
  const dailyEntries = pushStops.filter(entry => entry.kind === "daily"
    && entry.anchorId && Number.isFinite(entry.trip) && Number.isFinite(entry.minutes));
  if (!dailyEntries.length) return;

  function buildRefillWatch(entry, upcoming) {
    const watch = {
      name: entry.name, id: entry.id, kind: "daily",
      departAt: upcoming[0], upcoming,
      leadMinutes: leadMinutesOf(entry),
    };
    if (entry.label) watch.label = entry.label;
    if (entry.rtTrip) {
      watch.rtTrip = entry.rtTrip;
      watch.rtDate = serviceDay(upcoming[0] / 1000 - entry.minutes * 60).key;
    }
    if (entry.rtStopId) watch.rtStopId = entry.rtStopId;
    if (entry.rtSeq != null) watch.rtSeq = entry.rtSeq;
    return watch;
  }

  let changed = false;
  const synced = new Set();
  let retainedStops;
  try {
    const [timesReady] = await Promise.all([
      ensureTimesForStops(dailyEntries.map(entry => entry.anchorId)),
      ensureRouteInfo(),
    ]);
    if (timesReady === false || !routeInfoReady) return;
    let subscription = await pushRegistration.pushManager.getSubscription();
    if (!subscription) {
      // 許可済みなら聞き直さずに購読だけ作り直せる。未許可なら諦める
      // （再登録は利用者がボタンから行う）。
      if (Notification.permission !== "granted") return;
      subscription = await pushRegistration.pushManager.subscribe({
        userVisibleOnly: true, applicationServerKey: pushKeyBytes(pushPublicKey),
      });
    }
    for (const entry of dailyEntries) {
      // ダイヤ改正で便番号がずれていれば、まず現在の時刻表で便を
      // 特定し直す。特定できなければ通知は休眠したままになるので、
      // 止まっていることを画面で伝えられるよう印を付けて保存する
      // （運行が無い期間だけの空振りとは区別する）。
      const resolvedTrip = resolveDailyAnchor(entry);
      if (resolvedTrip === null) {
        if (!entry.stale) { entry.stale = true; changed = true; }
        continue;
      }
      if (entry.stale) { delete entry.stale; changed = true; }
      const tripChanged = resolvedTrip !== entry.trip || entry.timetableVersion !== data.version;
      if (tripChanged) {
        entry.trip = resolvedTrip;
        entry.timetableVersion = data.version;
        // RT 照合キーは旧便のものなので外す（次に送る分から付けない）。
        delete entry.rtTrip;
        delete entry.rtStopId;
        delete entry.rtSeq;
        changed = true;
        delete entry.syncedEndpoint;
      }
      const upcoming = dailyUpcoming({ id: entry.anchorId, trip: entry.trip, minutes: entry.minutes });
      if (!upcoming.length) continue; // 運行が無い期間は休眠のまま置く
      // 旧レコードや便の変更後は同期先が未記録なので、同じ予定でも送る。
      if (!tripChanged && entry.syncedEndpoint === subscription.endpoint
        && JSON.stringify(upcoming) === JSON.stringify(entry.upcoming ?? [])) continue;
      const watch = buildRefillWatch(entry, upcoming);
      try {
        const response = await fetch("/api/push/subscribe", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ subscription: subscription.toJSON(), stop: watch, silent: true }),
        });
        if (!response.ok) continue;
        retainedStops = (await response.json()).retainedStops;
        entry.upcoming = upcoming;
        entry.syncedEndpoint = subscription.endpoint;
        synced.add(entry);
        changed = true;
      } catch { /* この停留所は次回再試行し、残りの登録を続ける */ }
    }
  } catch { /* 再充填できなくても通常動作は続ける。次回起動で再試行する */ }
  // 新しい購読先の一覧は不完全な場合がある。今回登録できた分だけ照合する。
  const reconciled = reconcilePushStops(pushStops, retainedStops, entry => synced.has(entry));
  const removed = reconciled.length !== pushStops.length;
  pushStops = reconciled;
  if (changed || removed) savePushStops();
  if (removed && selection) renderDepartures();
}

// ホーム画面に追加したアプリとして開いているかどうか。
function isStandalone() {
  return window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
}

function pushKeyBytes(value) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")),
    ch => ch.charCodeAt(0));
}

// ベルは組み立てて呼び出し側へ返す（見出しアイコン列へ置くのは所有者
// の発車案内側。描画の所有権。ARCHITECTURE.md 参照）。注記と設定パネルは
// 引数で受け取った操作行（actions）へ従来どおり足す。ベルを出さない時は
// undefined を返す。
function renderPushAction(actions, timetableReady) {
  if (!pushPublicKey) return; // サーバー未設定なら機能自体を出さない
  pruneExpiredPushStops(); // 過ぎた「今日だけ」の登録表示はここで落とす
  const stop = pushStopOf(selection);
  if (!stop.name && !stop.id) return;
  const entry = pushStops.find(other => samePushStop(other, stop));
  const subscribed = !!entry;
  // 入口はバス停名の横のベルアイコンの切り替え（利用者の案：☆・共有と
  // 同じ並びに置き、操作行の文字ボタンを無くしてすっきりさせる）。
  // 登録済みはベルの塗り＋金色で見分けがつく。押した時の動きは従来の
  // 文字ボタンと同じで、未登録なら設定をその場に開き（開いた状態では
  // いつ／タイミングの選択と「設定する」を小さいパネル1つに集約する）、
  // 登録済みなら解除する。パネルと登録内容の注記は従来どおり操作行に出す。
  const optionsOpen = !subscribed && pushOptionsFor !== null && samePushStop(pushOptionsFor, stop);
  pushNote = element("span", "", "muted");
  const bell = createPushBell(stop, subscribed, optionsOpen, timetableReady);
  if (subscribed) appendPushStatus(actions, entry);
  else if (optionsOpen) actions.append(createPushPanel(stop, timetableReady));
  actions.append(pushNote);
  // iOS のブラウザ内表示では通知が届かない（ホーム画面に追加した
  // アプリでのみ有効）。standalone でなく通知も使えない状態の時だけ
  // 理由を小さく添える。standalone や通知が使える環境では出さない。
  // 追加の手順はホーム画面上部の案内カード（#install-guide）が出すので、
  // カードが表示中のあいだはここでは重ねて出さず、カードを閉じた後に
  // だけこの小さな注記で理由を残す。
  if (!pushRegistration && !isStandalone() && installGuideDismissed()) {
    actions.append(element("small", "通知を使うにはホーム画面への追加が必要です", "muted"));
  }
  return bell;
}

function createPushBell(stop, subscribed, optionsOpen, timetableReady) {
  const bell = button("", () => {
    if (subscribed) void togglePush(bell, stop);
    // 未登録でパネルが開いている時の再タップは、開閉ボタンとして
    // 閉じる動きにする（押しても反応がない状態にしない。監査第6弾・B3）。
    else if (optionsOpen) { pushOptionsFor = null; renderDepartures(); }
    else { pushOptionsFor = stop; renderDepartures(); }
  }, subscribed);
  bell.classList.add("icon-btn", "push-icon");
  bell.setAttribute("aria-label", subscribed ? "通知をやめる" : "近づいたら知らせる");
  bell.setAttribute("aria-expanded", String(optionsOpen));
  bell.innerHTML = `<svg width="21" height="21" viewBox="0 0 24 24" fill="${subscribed ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>`;
  setPushButtonAvailability(bell, subscribed || timetableReady);
  return bell;
}

function setPushButtonAvailability(control, ready) {
  if (!pushRegistration) {
    control.disabled = true;
    control.title = "通知はホーム画面に追加したアプリで使えます";
  }
  if (!ready) control.disabled = true;
}

function appendPushStatus(actions, entry) {
  // 登録済みの種別（今日だけ／毎日）とタイミングを小さく添える
  // （変更は一度やめて登録し直す形）。
  actions.append(element("small",
    entry.kind === "daily" ? "毎日お知らせ中" : "今日のバスだけお知らせ中", "muted"));
  actions.append(element("small", `${leadMinutesOf(entry)}分前に知らせます`, "muted"));
  if (entry.kind === "daily" && entry.stale) {
    // ダイヤ改正で対象の便が特定できず、再充填できていない状態。
    // 「お知らせ中」のまま黙っていると止まっていることに気付け
    // ないので、止まっている旨と直し方をここに出す。
    actions.append(element("small",
      "ダイヤ改正で対象のバスが見つからず、通知は止まっています。一度「通知をやめる」で解除してから、新しい時刻表で登録し直してください。", "muted"));
  }
}

function createPushSelect(label, options, selected) {
  const select = element("select");
  select.setAttribute("aria-label", label);
  for (const [value, text] of options) {
    const option = element("option", text);
    option.value = value;
    select.append(option);
  }
  select.value = selected;
  select.disabled = !pushRegistration;
  return select;
}

function createPushPanel(stop, timetableReady) {
  const panel = element("div", undefined, "push-panel");
  const choices = element("div", undefined, "row");
  choices.append(element("span", "いつ", "filter-label"));
  const kindSelect = createPushSelect("通知の対象",
    [["once", "今日だけ"], ["daily", "毎日"]], pushKindChoice);
  const dailyNotice = element("p",
    "「毎日」を選ぶと、登録時とアプリを開いて予約を更新するときに、通知先、バス停名、今後7日分の発車予定、通知のタイミング、便の情報をサーバーに送ります。発車予定は過ぎると消えます。登録情報は通知を解除するまで残ります。", "muted");
  dailyNotice.hidden = kindSelect.value !== "daily";
  kindSelect.addEventListener("change", () => {
    pushKindChoice = kindSelect.value;
    dailyNotice.hidden = kindSelect.value !== "daily";
  });
  choices.append(kindSelect);
  choices.append(element("span", "タイミング", "filter-label"));
  const leadSelect = createPushSelect("通知するタイミング",
    pushLeadOptions.map(minutes => [String(minutes), `${minutes}分前`]), String(pushLeadMinutes));
  leadSelect.addEventListener("change", () => {
    pushLeadMinutes = Number(leadSelect.value);
    savePushLead();
  });
  choices.append(leadSelect);
  panel.append(choices, dailyNotice);
  const confirmRow = element("div", undefined, "row");
  const confirm = button("設定する", () => void togglePush(confirm, stop));
  setPushButtonAvailability(confirm, timetableReady);
  confirmRow.append(confirm);
  confirmRow.append(button("閉じる", () => { pushOptionsFor = null; renderDepartures(); }));
  panel.append(confirmRow);
  return panel;
}

async function togglePush(actionButton, stop) {
  const note = text => { if (pushNote) pushNote.textContent = text; };
  // 「設定する」を押した時点の選択（いつ／何分前）をここで確定させる。
  // 登録の応答を待つ間にパネルで変えられると、配信側へ送った値と
  // 端末に表示用に残す値が食い違っていた（レビュー第5弾・中4）。
  // 登録中はパネルの選択も止め、失敗で戻る時は元に戻す。
  const leadSnapshot = pushLeadMinutes;
  const kindSnapshot = pushKindChoice;
  function setControlsDisabled(disabled) {
    actionButton.disabled = disabled;
    for (const select of document.querySelectorAll(".push-panel select")) select.disabled = disabled;
  }
  setControlsDisabled(true);
  const target = selection;
  const timetableSnapshot = data;
  try {
    const subscription = await pushRegistration.pushManager.getSubscription();
    if (pushStops.some(other => samePushStop(other, stop))) {
      if (subscription && !(await removePushWatch(subscription, stop))) {
        note("通知の解除に失敗しました。");
        setControlsDisabled(false);
        return;
      }
      pushStops = pushStops.filter(other => !samePushStop(other, stop));
      if (!pushStops.length && subscription) await subscription.unsubscribe();
      savePushStops();
      pushOptionsFor = null;
      renderDepartures();
      return;
    }
    // ワンショット購読の対象は「次のバス」。今の表示（路線・行き先の
    // 絞り込み込み）で一番近い便を選び、その発車予定と RT 照合キーを
    // 一緒に送る。対象の便が無ければ、許可を聞く前にここで止める。
    if (!target || target !== selection || timetableSnapshot !== data) {
      setControlsDisabled(false);
      return;
    }
    if (await ensureStopDepartures(targetStopIds(target) ?? []) === false
      || timetableSnapshot !== data || target !== selection) {
      setControlsDisabled(false);
      return;
    }
    const nextBus = nextPushBus(target, kindSnapshot);
    if (!nextBus) {
      note("本日の対象のバスはもうありません。");
      setControlsDisabled(false);
      return;
    }
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      note("通知が許可されませんでした。ブラウザの設定で許可してください。");
      setControlsDisabled(false);
      return;
    }
    const activeSubscription = subscription ?? await pushRegistration.pushManager.subscribe({
      userVisibleOnly: true, applicationServerKey: pushKeyBytes(pushPublicKey),
    });
    const watch = {
      ...stop,
      departAt: nextBus.scheduled * 1000,
      label: `${data.routes[nextBus.route]} ${data.heads[nextBus.head]}行き`,
      leadMinutes: leadSnapshot,
    };
    if (timetableSnapshot !== data) {
      setControlsDisabled(false);
      return;
    }
    addPushRealtimeKeys(watch, nextBus);
    let localEntry = { ...stop, departAt: watch.departAt };
    if (kindSnapshot === "daily") {
      localEntry = prepareDailyPush(stop, nextBus, watch);
      if (!localEntry) {
        note("このバスは今後7日以内に運行がありません。");
        setControlsDisabled(false);
        return;
      }
    }
    const requestId = watch.kind === "daily" ? undefined
      : Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
    const response = await fetch("/api/push/subscribe", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscription: activeSubscription.toJSON(), stop: watch, requestId }),
    });
    if (!response.ok) throw new Error("購読の登録に失敗しました");
    const result = await response.json();
    if (localEntry.kind === "daily") localEntry.syncedEndpoint = activeSubscription.endpoint;
    pushStops.push({ ...localEntry, leadMinutes: leadSnapshot });
    pushStops = reconcilePushStops(pushStops, result.retainedStops,
      entry => entry.kind !== "daily" || entry.syncedEndpoint === activeSubscription.endpoint);
    savePushStops();
    pushOptionsFor = null;
    renderDepartures();
    note(result.testSent ? "登録しました。確認の通知を送りました。"
      : "登録しました。（確認の通知はサーバー設定後に届きます。）");
  } catch {
    note("通知の登録に失敗しました。");
    setControlsDisabled(false);
  }
}

async function removePushWatch(subscription, stop) {
  // サーバー側の解除が成功した時だけ端末の表示を変える。
  // 失敗したのに表示だけ消すと、サーバーに残った予約から
  // 通知が届き続けてしまう。
  try {
    const response = await fetch("/api/push/subscribe", {
      method: "DELETE", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: subscription.endpoint, stop }),
    });
    return response.ok;
  } catch { return false; }
}

function nextPushBus(target, kindSnapshot) {
  const nowSec = Date.now() / 1000;
  let candidates = matchingBuses(target, nowSec).matches
    .filter(bus => bus.predicted >= nowSec);
  if (kindSnapshot !== "daily") {
    // 「今日だけ」は日本時間の当日に発車する便だけを対象にする。
    // 終バス後は一覧に翌日の便が出るが、それを「今日だけ」で登録
    // すると表示（今日のバスだけお知らせ中）と実態が食い違う
    // （レビュー第5弾・中5）。
    const midnight = Math.floor((nowSec + jst) / daySeconds) * daySeconds - jst;
    candidates = candidates.filter(bus =>
      bus.scheduled >= midnight && bus.scheduled < midnight + daySeconds);
  }
  return candidates
    .sort((a, b) => a.predicted - b.predicted || a.scheduled - b.scheduled)[0];
}

function addPushRealtimeKeys(watch, nextBus) {
  const [rtId, rtSequences] = (tripMap[nextBus.index] ?? [])[0] ?? [];
  if (rtId) {
    watch.rtTrip = rtId;
    // 対象便の運行日も記録する。通知側は予測の運行日と照合し、
    // 別日の遅れで発車時刻がずれないようにする（レビュー第5弾・中6）。
    watch.rtDate = nextBus.day.key;
    const stopSequence = rtSequences?.[nextBus.position];
    if (stopSequence != null) watch.rtSeq = stopSequence;
    const callStop = data.stops[data.trips[nextBus.index][nextBus.position][0]];
    watch.rtStopId = callStop.id.slice(callStop.id.indexOf(":") + 1);
  }
}

function prepareDailyPush(stop, nextBus, watch) {
  const anchor = {
    id: nextBus.stopId, trip: nextBus.index,
    minutes: (nextBus.scheduled - nextBus.day.start) / 60,
  };
  const upcoming = dailyUpcoming(anchor);
  if (!upcoming.length) return null;
  watch.kind = "daily";
  watch.upcoming = upcoming;
  watch.departAt = upcoming[0];
  // 先頭発車の運行日（サービス日の開始＋発車分から復元）を記録する。
  if (watch.rtTrip) watch.rtDate = serviceDay(upcoming[0] / 1000 - anchor.minutes * 60).key;
  const localEntry = {
    ...stop, kind: "daily", anchorId: anchor.id, trip: anchor.trip,
    timetableVersion: data.version, minutes: anchor.minutes, label: watch.label, upcoming,
    // ダイヤ改正で便の番号（trip）がずれても同じ便を探せるよう、
    // 時刻表の版をまたいで使える手掛かり（路線名・行き先名）も
    // 一緒に持つ。
    routeName: data.routes[nextBus.route], headName: data.heads[nextBus.head],
  };
  if (watch.rtTrip) localEntry.rtTrip = watch.rtTrip;
  if (watch.rtStopId) localEntry.rtStopId = watch.rtStopId;
  if (watch.rtSeq != null) localEntry.rtSeq = watch.rtSeq;
  return localEntry;
}
