"use strict";
// install 直後にオフラインで開き、任意の JS がまだ無くても通常検索を起動する。
if (typeof simpleMode === "undefined") {
  globalThis.simpleMode = false;
  document.documentElement.dataset.simple = "off";
}
if (typeof renderSimpleViews === "undefined") globalThis.renderSimpleViews = () => {};
if (typeof itineraryLiveTripIndex === "undefined") globalThis.itineraryLiveTripIndex = null;
if (typeof renderRouteResults === "undefined") globalThis.renderRouteResults = () => {};
if (typeof refreshItineraryLive === "undefined") globalThis.refreshItineraryLive = () => {};

// ホーム画面への追加の案内。プッシュ通知は standalone（ホーム画面に
// 追加したアプリ）でないと使えないため、ブラウザで開いている人にだけ
// 追加の手順をカードで出す。「閉じる」で localStorage に記録して
// 二度と出さない。localStorage が使えない環境では毎回出るのを避けて
// カード自体を出さない（その場合は通知ボタンの近くの小さな注記が残る）。
const installGuideKey = "kumamoto-bus-install-guide-dismissed";
function isGuideDismissed(storageKey) {
  try {
    return localStorage.getItem(storageKey) === "1";
  } catch {
    return true;
  }
}

function dismissGuide(cardId, storageKey) {
  $(cardId).hidden = true;
  try { localStorage.setItem(storageKey, "1"); } catch {}
}

function installGuideDismissed() {
  return isGuideDismissed(installGuideKey);
}

function isIosInstallDevice(userAgent) {
  // iPad はデスクトップ表示で Macintosh を名乗ることがある。
  return /iPhone|iPad|iPod/.test(userAgent)
    || (/Macintosh/.test(userAgent) && navigator.maxTouchPoints > 1);
}

function showInstallGuide() {
  if (isStandalone() || installGuideDismissed()) return;
  const guide = $("install-guide");
  if (!guide) return;
  guide.hidden = false;
}

$("home-install")?.addEventListener("click", () => {
  const note = $("home-install-note");
  note.querySelector("p").textContent = installInstructions(navigator.userAgent ?? "");
  note.hidden = !note.hidden;
  $("home-install").setAttribute("aria-expanded", String(!note.hidden));
});

$("install-guide-close")?.addEventListener("click", () => {
  dismissGuide("install-guide", installGuideKey);
  // カードを閉じた後は、通知ボタンの近くに小さな注記で理由を残す。
  if (selection) renderDepartures();
});

showInstallGuide();

// 設定画面の「ホーム画面に追加する」ボタン。追加済み（アプリとして
// 開いている）時は項目ごと出さない。Android の Chrome ではブラウザが
// 用意する追加の確認（beforeinstallprompt）をそのまま出し、それ以外
// では環境に合った手順をボタンの下に1行で出す。アプリ内ブラウザでは
// 追加できないので、先に通常のブラウザで開くよう案内する。
let deferredInstallPrompt = null;
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
});
const installSection = $("settings-install-section");
if (installSection && isStandalone()) installSection.hidden = true;
window.addEventListener("appinstalled", () => {
  if (installSection) installSection.hidden = true;
});
function installInstructions(userAgent) {
  if (/LINE|Instagram|FBAN|FBAV|Twitter/.test(userAgent)) {
    return "アプリの中のブラウザでは追加できません。Safari（iPhone）か Chrome（Android）で開いてから追加してください。";
  } else if (isIosInstallDevice(userAgent)) {
    return "下の共有ボタン（四角から上向き矢印が出たマーク）を押して、「ホーム画面に追加」を選んでください。";
  } else {
    return "右上のメニュー（点が縦に3つのボタン）を開いて、「ホーム画面に追加」または「アプリをインストール」を選んでください。";
  }
}

const installButton = $("settings-install");
if (installButton) {
  installButton.addEventListener("click", async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      if (choice && choice.outcome === "accepted" && installSection) installSection.hidden = true;
      return;
    }
    const message = installInstructions(navigator.userAgent ?? "");
    const note = $("settings-install-note");
    if (note) {
      note.textContent = message;
      note.hidden = false;
    }
  });
}

// 使い方カード。初回だけホーム画面の上部（インストール案内の上）に出し、
// 「わかった」で localStorage に記録して二度と出さない。フッターの
// 「使い方」リンクからは、閉じた後でもいつでも再表示できる。
// localStorage が使えない環境では毎回出るのを避けてカード自体を
// 出さない（インストール案内と同じ方針）。
const guideSeenKey = "kumamoto-bus-guide-seen";
function guideSeen() {
  return isGuideDismissed(guideSeenKey);
}

$("guide-close")?.addEventListener("click", () => {
  dismissGuide("guide-card", guideSeenKey);
});

// 使い方カードから かんたんモードへの分岐（利用者の声への改善
// 2026-12-08）。大きな文字を望む人は、入口カードを探さず初回の
// 案内から直接入れる。押したらカードは閉じ、初回扱いも終える。
$("guide-simple")?.addEventListener("click", () => {
  dismissGuide("guide-card", guideSeenKey);
  applySimpleMode(true);
});

$("guide-open")?.addEventListener("click", () => {
  $("guide-card").hidden = false;
  $("guide-card").scrollIntoView({ behavior: "smooth", block: "start" });
});

if (!guideSeen()) {
  const card = $("guide-card");
  if (card) card.hidden = false;
}

async function finishStartupSplash() {
  // 出した記録を残し、同じ利用中の再読み込み（遅れマップ等の別ページ
  // から戻った時）ではスプラッシュを出さないようにする。
  try { sessionStorage.setItem("kumamoto-bus-splash-seen", "1"); } catch {}
  const splash = document.querySelector(".startup-splash");
  if (!splash) return;
  const [splashAnimation] = splash.getAnimations();
  if (!splashAnimation) return;
  await splashAnimation.ready;
  setTimeout(() => {
    // CSS と同じ時計を使い、上限直前は CSS のフェードに任せる。
    if (splashAnimation.currentTime < 910) splash.classList.add("is-ready");
  }, Math.max(0, 650 - splashAnimation.currentTime));
}

// どの取得先からも時刻表が取れなかった時の表示。再読み込み任せに
// せず、画面内のボタンから読み込みをやり直せるようにする（通信が
// 戻れば、復旧口からの取り直しで回復できる）。
function showStartFailure() {
  const status = $("status");
  status.hidden = false;
  status.textContent = "時刻表を読み込めませんでした。";
  status.append(button("もう一度試す", () => {
    status.hidden = true;
    void start();
  }));
}

async function start() {
  // 時刻表と並行して当番医を先読みし、失敗時は表示側で再取得する。
  if (typeof loadDutyData === "function") {
    try { void loadDutyData().catch(() => {}); } catch {}
  }

  let failed = false;
  let realtimeStatusTimer;
  function handleStartupFailure() {
    if (failed) return;
    failed = true;
    if (realtimeStatusTimer !== undefined) clearInterval(realtimeStatusTimer);
    showStartFailure();
  }

  function initializeLiteTimetable(liteData) {
    data = liteData;
    timetableChunks = { arrivals: new Map(), times: new Map(), trips: new Map() };
    data.times = {};
    data.arrivals = {};
    data.trips = [];
    data.routes = [];
    data.heads = [];
    data.groups = [];
    stopRoutes = [];
    routeInfoReady = false;
    geoReady = false;
    routeInfoPromise = null;
    geoPromise = null;
  }

  function prepareTimetableIndexes() {
    buildStopIndexes();
    buildRouteCodeIndex();
    // lite で起動した時は、路線情報と緯度経度を裏で読み始める
    // （検索は lite だけで使える。発車表示は ensureStopDepartures
    // 側でも到着を待つ）。
    if (!routeInfoReady) void ensureRouteInfo();
    if (!geoReady) void ensureGeo();
  }

  function enableSearchControls() {
    // 要素の有効化は、画面側にその要素がある時だけ行う。更新の途中で
    // 画面が古い版のままだと、新しい版で足した要素（place-voice-button
    // 等）が無く、ここで例外が出て起動が fullLoaded の手前で止まって
    // しまう（行き方検索が「読み込んでいます…」のまま固まった実例）。
    for (const id of ["simple-stop-voice-button", "stop-query", "voice-button", "place-query", "place-voice-button", "route-voice-button", "geo-button"]) {
      const input = $(id);
      if (input) input.disabled = false;
    }
  }

  function renderStartupViews() {
    renderRecentStops();
    showDataPeriod();
    paintServiceType();
    renderPlaceFavorites();
    void finishStartupSplash();
    fullLoaded = true;
    renderRouteResults();
    checkDataUpdate();
    $("status").hidden = true;
    renderUsual();
    renderSimpleViews();
    if (selection) renderDepartures();
    void initPush();
  }

  function restoreStartupSelection() {
    const params = new URLSearchParams(location.search);
    // 共有リンクの読み取り：無い項目・空の項目は「指定なし（undefined）」
    // にそろえる。null や空文字が残ると、絞り込み条件として働いて
    // 全便が外れてしまうため。
    const linkParam = key => params.get(key) || undefined;
    if (params.get("pickup") === "1") {
      void restoreSharedBus(params);
      return;
    }
    selectStop({ stopId: linkParam("stop"), stopName: linkParam("name"), route: linkParam("route"),
      head: linkParam("head") }, false, { shared: true });
    // バス詳細の共有リンク（?bus=…）なら、そのバスの詳細を復元して
    // 開く。復元できない時は、選択済みのバス停の発車一覧が落とし先
    // になる（restoreSharedBus 側で一言添える）。
    if (selection) void restoreSharedBus(params);
  }

  try {
    let liteData = null;
    try {
      liteData = await getJson("./stops-lite.json");
    } catch { liteData = null; }
    if (!validLiteData(liteData)) liteData = await fetchRecoveryLite();
    if (!validLiteData(liteData)) {
      handleStartupFailure();
      return;
    }
    initializeLiteTimetable(liteData);
    prepareTimetableIndexes();
    enableSearchControls();
    renderStartupViews();
    restoreStartupSelection();
    if (!selection) void refreshRealtime();
    syncRtPolling();
    // 1秒周期で状態文を描き直しつつ、取得周期（詳細30秒／それ以外60秒）
    // の切り替えもここで追従させる。裏画面では取得自体が止まる
    // （refreshRealtime の document.hidden 判定）ため、張り替えだけが
    // 回っていても電池への影響はない。
    realtimeStatusTimer = setInterval(() => {
      paintRtStatus();
      syncRtPolling();
    }, 1000);
    // route-map（アラートと路線の対応づけ）は小さいので、この時点で
    // 読み始める。trip-map は発車表示を初めて開く時まで読み始めない
    // （kickTripMap）。fares はここでも読まない（詳細画面で読む）。
    const refreshWithMappings = results => {
      if (results) void refreshRealtime();
      return results;
    };
    const routeResults = await ensureRouteMap().then(refreshWithMappings);
    if (!failed && !routeResults) {
      $("status").hidden = false;
      $("status").textContent = "路線の対応データを取得できませんでした。";
    }
  } catch {
    handleStartupFailure();
  }
}

// 画面と JS の版が食い違っていたら、起動せずに一度だけ読み直して
// 版をそろえる。SW の更新が画面の読み込み途中に有効化されると、
// 古い画面＋新しい JS（またはその逆）が混ざることがある。読み直せば
// 新しい SW の管理下で画面も取り直され、版がそろう。読み直しても
// そろわない場合は読み直しを案内し、起動は続ける。
function pageVersionMismatch() {
  const meta = document.querySelector('meta[name="busdoko-app-version"]');
  const pageVersion = meta ? Number(meta.content) : NaN;
  return pageVersion !== APP_VERSION;
}
function showVersionNotice(key) {
  const notice = document.getElementById("version-notice");
  const button = document.getElementById("version-reload");
  if (!notice || !button) return;
  button.addEventListener("click", () => {
    try { sessionStorage.removeItem(key); } catch { /* 削除できなくても読み直す */ }
    location.reload();
  });
  notice.hidden = false;
}
let reloadForVersion = false;
if (pageVersionMismatch()) {
  try {
    const key = "kumamoto-bus-version-reload";
    if (sessionStorage.getItem(key) !== String(APP_VERSION)) {
      sessionStorage.setItem(key, String(APP_VERSION));
      reloadForVersion = true;
      location.reload();
    } else {
      showVersionNotice(key);
    }
  } catch { /* 保存できない環境では読み直さずに起動する */ }
}
if (!reloadForVersion) start();

// iPhone で入力後も表示領域のずれが残る場合に、固定要素を見えている下端に合わせる。
function visualBottomOffset(viewportHeight, viewportOffsetTop, innerHeight) {
  const offset = viewportOffsetTop + viewportHeight - innerHeight;
  return Math.abs(offset) < 1 ? 0 : offset;
}

if (window.visualViewport) {
  const viewport = window.visualViewport;
  const elements = ["bottom-bar", "to-top", "sw-update-bar", "version-notice"].map($).filter(Boolean);
  let pending = false;
  const syncBottom = () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      const offset = visualBottomOffset(viewport.height, viewport.offsetTop, window.innerHeight);
      const transform = offset ? `translateY(${offset}px)` : "";
      for (const element of elements) element.style.transform = transform;
    });
  };
  viewport.addEventListener("resize", syncBottom);
  viewport.addEventListener("scroll", syncBottom);
  syncBottom();
}

// 「トップへ戻る」ボタン：ある程度スクロールした時だけ右下に出し、押すと先頭へ滑らかに戻る。
// 固定ボタンは置きっぱなしだと本文のリンクやボタンに重なって隠してしまうため、
// 出ているのは「スクロールしている間と、その直後だけ」にし、読み終わって
// 止まった画面では自動で消えるようにする。入力欄を使っている間も出さない
// （行き先検索の「検索」ボタンなど、操作中の要素の上に重ならないように）。
{
  const toTop = $("to-top");
  let hideTimer = 0;
  const formFocused = () => {
    const active = document.activeElement;
    return !!active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
  };
  const syncToTop = () => {
    clearTimeout(hideTimer);
    toTop.hidden = window.scrollY < 400 || formFocused();
    if (!toTop.hidden) {
      hideTimer = setTimeout(() => { toTop.hidden = true; }, 2500);
    }
  };
  if (toTop) {
    window.addEventListener("scroll", syncToTop, { passive: true });
    document.addEventListener("focusin", syncToTop);
    document.addEventListener("focusout", syncToTop);
    syncToTop();
    toTop.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
  }
}

// 帯（.led）の追従時の細さ：帯自体は CSS の position: sticky で上端に残る。
// 少しでもスクロールしたら is-stuck を付けて帯を細くし（タイトルは読める
// 大きさのまま、英語の小見出しは隠れ、絵は小さくなる）、先頭に戻ったら
// 元の大きさに戻す。追従するのは帯だけで、日付の注記と設定ピルは流れる。
{
  const band = document.querySelector(".led");
  if (band) {
    const syncBand = () => band.classList.toggle("is-stuck", window.scrollY > 4);
    window.addEventListener("scroll", syncBand, { passive: true });
    syncBand();
  }
}

// Service Worker（画面と時刻表データのキャッシュで起動を速くする）。
// 対応ブラウザでのみ登録し、失敗しても通常動作に影響させない。
// あわせて、新しい版の SW が「待機中」になったら画面内に知らせ
// （#sw-update-bar）を出し、本人のタップで切り替える。以前は新しい
// SW が有効になっても画面は古い版のまま残り、切り替わるのは完全に
// 閉じて開き直した時だった（利用者に「めんどくさい」と言われた）。
// 調べ物の途中で勝手に読み直す形にはしない：必ず本人のタップで、
// 切り替え後の読み直しは1回だけ。
// 版混ざりの自己修復（core.js の meta 照合）とは役割が別。あちらは
// 1回の読み込みの中で画面と JS の版が食い違った時の修復で、こちら
// は新しい版そのものへの切り替え。切り替え後の読み直しでは版が
// そろっているため、自己修復側の読み直しは起きない。
if ("serviceWorker" in navigator) {
  let updateReloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    // 自分が始めた切り替えの時だけ読み直す（初回登録時の claim では
    // 読み直さない）。
    if (!updateReloading) return;
    updateReloading = false;
    location.reload();
  });
  const registerServiceWorker = async () => {
    let registration;
    try {
      registration = await navigator.serviceWorker.register("./sw.js");
    } catch { return; }
    const bar = $("sw-update-bar");
    const showBar = () => { if (bar) bar.hidden = false; };
    const watchWorker = worker => {
      if (!worker) return;
      worker.addEventListener("statechange", () => {
        // 初回のインストール（まだ controller が無い）では出さない。
        if (worker.state === "installed" && navigator.serviceWorker.controller) showBar();
      });
    };
    if (registration.waiting && navigator.serviceWorker.controller) showBar();
    watchWorker(registration.installing);
    registration.addEventListener("updatefound", () => watchWorker(registration.installing));
    $("sw-update-button")?.addEventListener("click", () => {
      const waiting = registration.waiting;
      if (!waiting) { if (bar) bar.hidden = true; return; }
      updateReloading = true;
      waiting.postMessage({ type: "SKIP_WAITING" });
    });
    $("sw-update-close")?.addEventListener("click", () => { if (bar) bar.hidden = true; });
    // アプリに戻ってきた時にも更新が無いか確かめる。PWA は開き
    // っぱなしになりやすく、登録時の一度きりの確認では気づくのが
    // 遅れるため。
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") registration.update().catch(() => {});
    });
  };
  if (document.readyState === "complete") void registerServiceWorker();
  else window.addEventListener("load", () => void registerServiceWorker());
}

// 利用カウントのビーコン。個人は追わない：送るのは流入元（直前の
// ページ）のホスト名だけで、サーバー側も日次集計と流入元の大区分
// しか残さない（IP・UA・Cookie は一切送らないし残らない）。
// 同一セッションで多重に数えないよう sessionStorage に印を付け、
// 送信に失敗しても起動には一切影響させない。
function sendVisitBeacon() {
  try {
    const key = "kumamoto-bus-visit-counted";
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, "1");
    let host = "";
    try { host = document.referrer ? new URL(document.referrer).hostname : ""; } catch { host = ""; }
    fetch("/api/visit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ref: host }),
      keepalive: true,
    }).catch(() => {});
  } catch { /* 数えられなくても通常動作は続ける */ }
}
sendVisitBeacon();
