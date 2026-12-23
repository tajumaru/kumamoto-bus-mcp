"use strict";
// お気に入り専用の一覧（旧 #favorite-results）は廃止し、ホームの表示は
// 「いつものバス停」の1リストに統合した（renderUsual が ☆ のバス停を
// 先頭に固定して出す）。☆ の付け外しは toggleFavorite のまま。

function sharePath(target) {
  const params = new URLSearchParams(target.stopId ? { stop: target.stopId } : { name: target.stopName });
  // 指定なし（undefined・null・空文字）の項目はリンクに載せない。
  // 空の値が載ると、開いた側で「空の絞り込み条件」になりかねない。
  if (target.route !== undefined && target.route !== null && target.route !== "") params.set("route", target.route);
  if (target.head !== undefined && target.head !== null && target.head !== "") params.set("head", target.head);
  return "?" + params;
}

async function shareStop() {
  if (!selection) return;
  const url = new URL(sharePath(selection), location.href).href;
  if (navigator.share) {
    try {
      await navigator.share({ title: document.title, url });
      return;
    } catch (error) {
      if (error?.name === "AbortError") return;
    }
  }
  const status = $("bus-status");
  try {
    await navigator.clipboard.writeText(url);
    status.textContent = "リンクをコピーしました。";
    setTimeout(() => {
      if (status.textContent === "リンクをコピーしました。") paintRtStatus(true);
    }, 3000);
  } catch {
    status.textContent = `共有リンク: ${url}`;
  }
}

function busKey(bus) {
  return `${bus.index}:${bus.day.key}:${bus.position}:${bus.scheduled}`;
}

function clearAlightAlarm() {
  alightAlarm = null;
}

let stopReturn = null;

function closeStopView() {
  stopReturn = null;
  stopSpeech();
  selection = null;
  activeBus = undefined;
  $("details").hidden = true;
  $("departures").hidden = true;
}

$("stop-back")?.addEventListener("click", () => {
  const previous = stopReturn;
  closeStopView();
  history.replaceState(null, "", previous ? previous.url : location.pathname);
  if (!previous) {
    $("bottom-home").click();
    return;
  }
  if (previous.favorites) openFavoritesView();
  for (const section of previous.sections) section.hidden = false;
  window.scrollTo({ top: previous.top });
});

function selectStop(target, updateUrl = true, { shared = false } = {}) {
  if (!target.ids?.length && !stopsById.has(target.stopId) && !stopsByName.has(target.stopName)) return;
  // お気に入りは別の main。ホーム内の検索・行き方・旅程は同時に表示される。
  const favorites = $("favorites-view");
  const fromFavorites = favorites && !favorites.hidden;
  if (shared) {
    stopReturn = null;
  } else if (fromFavorites || $("departures").hidden) {
    const sections = ["stop-search-section", "route-panel", "itinerary", "itin-detail"]
      .map(id => $(id)).filter(section => section && !section.hidden);
    stopReturn = fromFavorites || sections.length
      ? { favorites: fromFavorites, sections, top: window.scrollY, url: location.href }
      : null;
  }
  if (fromFavorites) {
    showHomeView();
    selectBottomTab($("bottom-home"));
  }
  stopSpeech();
  recordUsual(target);
  recordRecent(target);
  headFilter = null;
  fulldayMode = false;
  platformFilter = null;
  headChipsExpanded = false;
  platformChipsExpanded = false;
  $("departures").classList.toggle("nearby", !!target.distances);
  $("nearby-refresh-status").hidden = true;
  selection = target;
  activeBus = undefined;
  clearAlightAlarm();
  $("details").hidden = true;
  $("itinerary").hidden = true;
  const itinDetailSection = $("itin-detail");
  if (itinDetailSection) itinDetailSection.hidden = true;
  routeRequest?.abort();
  if (updateUrl) {
    history.replaceState(null, "", sharePath(target));
    // 候補から選んだら、検索欄にも選んだバス停名を入れて候補を
    // 閉じる（打った読みのまま残ると、選べていないように見える）。
    const selectedStop = stopsById.get(target.stopId) ?? stopsById.get(stopsByName.get(target.stopName)?.[0]);
    $("stop-query").value = selectedStop ? selectedStop.name : (target.stopName ?? $("stop-query").value);
    $("stop-results").replaceChildren();
    lastStopSearch = null;
  }
  renderDepartures();
  refreshRealtime();
  if (updateUrl) {
    $("stop-title").focus();
    $("departures").scrollIntoView({ block: "start" });
  }
}

// 路線番号（系統記号）から路線を引けるようにする。
// data.routes の文字列は "C9-4：経由…" の形で、"：" より前が番号。
// "C7-1/C7-7" のような複合表記は "/" で割って、どちらの番号でも引けるようにする。
// 番号でないもの（経由の "→" 連結や日本語ラベル）は対象外。
function buildRouteCodeIndex() {
  routeCodeIndex = new Map();
  data.routes.forEach((routeLabel, routeIndex) => {
    const codePart = String(routeLabel).split("：")[0];
    if (codePart.includes("→")) return;
    for (const label of codePart.split("/")) {
      const code = label.trim();
      if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(code)) continue;
      const key = code.toLowerCase().replace(/-/g, "");
      if (!routeCodeIndex.has(key)) routeCodeIndex.set(key, { label: code, routes: new Set() });
      routeCodeIndex.get(key).routes.add(routeIndex);
    }
  });
}

// 検索語が路線番号らしい（英字で始まる英数字とハイフン）時だけ照合する。
// ハイフンの有無は吸収し（"K1" でも "K-1" に当たる）、完全一致を前方一致より前に出す。
// バス停名・よみの検索文字列は日本語なので、英数字の検索語が名前検索と競合することはない。
function matchRouteCodes(query) {
  if (!/^[a-z][a-z0-9-]*$/.test(query)) return [];
  const key = query.replace(/-/g, "");
  if (key.length < 2) return [];
  const exact = [];
  const prefix = [];
  for (const [codeKey, entry] of routeCodeIndex) {
    if (codeKey === key) exact.push(entry);
    else if (codeKey.startsWith(key)) prefix.push(entry);
  }
  prefix.sort((a, b) => a.label.localeCompare(b.label));
  return [...exact, ...prefix];
}

// 分割読込・全件読込で stopRoutes が差し替わるたびに初回だけ逆引きを作る。
let indexedStopRoutes;
let stopIndicesByRoute;
function stopsForRoutes(routes) {
  if (indexedStopRoutes !== stopRoutes) {
    stopIndicesByRoute = new Map();
    stopRoutes.forEach((entries, index) => {
      for (const route of entries ?? []) {
        if (!stopIndicesByRoute.has(route)) stopIndicesByRoute.set(route, []);
        stopIndicesByRoute.get(route).push(index);
      }
    });
    indexedStopRoutes = stopRoutes;
  }
  const indices = new Set();
  for (const route of routes) {
    for (const index of stopIndicesByRoute.get(route) ?? []) indices.add(index);
  }
  // 路線の順によらず、同名なら元の停留所順で最初のものを採用する。
  const seenNames = new Set();
  const stops = [];
  for (const index of [...indices].sort((a, b) => a - b)) {
    const stop = data.stops[index];
    if (!stop || seenNames.has(stop.name)) continue;
    seenNames.add(stop.name);
    stops.push(stop);
  }
  return stops;
}

let lastStopSearch = null;

// 検索の段付け：名前・読みのどちらかで 完全一致=0、前方一致=1、
// 部分一致=2。部分一致として当たっている前提で呼ばれる。
function stopMatchTier(entry, query) {
  if (entry.nameKey === query || entry.yomiKey === query) return 0;
  if (entry.nameKey.startsWith(query) || entry.yomiKey.startsWith(query)) return 1;
  return 2;
}

// 同じ段の中で先に出すバス停名の集合：バス停単位のお気に入りと
// 「いつものバス停」（自動で覚えた分）。検索の段付けは表示ではない
// 内部参照なので、表示用に2回以上へ絞った usualNames() ではなく
// 記録全体（usualStops そのもの）から拾い、件数の上限は付けない。
function priorityStopNames() {
  const names = new Set(usualStops.map(entry => entry.name));
  for (const entry of favorites) {
    const favorite = favoriteSelection(entry);
    if (favorite.route !== undefined || favorite.head !== undefined) continue;
    const name = favorite.stopName ?? (favorite.stopId ? stopsById.get(favorite.stopId)?.name : undefined);
    if (name) names.add(name);
  }
  return names;
}

function stopNameQuery(query) {
  // ローマ字だけの入力（2文字以上）は、かなに直して名前・読み検索に当てる。
  // 路線番号検索は元の文字列で照合する。変換できない語（JASM など名前側に
  // 英字を含むもの）は元の文字列のまま検索する。
  const kanaQuery = /^[a-z][a-z\s-]*$/.test(query) && query.replace(/[\s-]/g, "").length >= 2
    ? romajiToKana(query) : null;
  return kanaQuery ? normalize(kanaQuery) : query;
}

function appendStopResult(list, stop) {
  listItem(list, stopNameButton(stop, stop.name, () => selectStop({ stopName: stop.name })));
}

function appendRouteStopResults(list, query, limit) {
  let shown = 0;
  let total = 0;
  const routeStopNames = new Set();
  const codeMatches = matchRouteCodes(query);
  // 番号が複数当たった時は、1つの番号が枠を使い切らないよう番号ごとに上限を分ける。
  const limitPerCode = codeMatches.length > 1 ? Math.max(3, Math.floor(limit / codeMatches.length)) : limit;
  for (const entry of codeMatches) {
    const stops = stopsForRoutes(entry.routes);
    if (!stops.length) continue;
    total += stops.length;
    if (shown < limit) listItem(list, element("span", `${entry.label} のバス停`, "route-heading"));
    let groupShown = 0;
    for (const stop of stops) {
      // 表示上限を超えた候補も名前検索との重複から除く。
      routeStopNames.add(stop.name);
      if (shown >= limit || groupShown >= limitPerCode) continue;
      appendStopResult(list, stop);
      shown++;
      groupShown++;
    }
  }
  return { shown, total, routeStopNames };
}

function matchingStopsByName(nameQuery, routeStopNames) {
  const priority = priorityStopNames();
  const results = stopSearch.filter(({ search }) => search.includes(nameQuery))
    .map(entry => ({ entry, tier: stopMatchTier(entry, nameQuery) }))
    .sort((a, b) => (a.tier - b.tier) ||
      (Number(priority.has(b.entry.stop.name)) - Number(priority.has(a.entry.stop.name))));
  return [...new Map(results.map(({ entry }) => [entry.stop.name, entry.stop])).values()]
    .filter(stop => !routeStopNames.has(stop.name));
}

function renderStopResults(query, limit) {
  lastStopSearch = { query, limit };
  const nameQuery = stopNameQuery(query);
  const list = $("stop-results");
  list.replaceChildren();
  const routeResults = appendRouteStopResults(list, query, limit);
  const nameMatches = matchingStopsByName(nameQuery, routeResults.routeStopNames);
  let shown = routeResults.shown;
  for (const stop of nameMatches) {
    if (shown >= limit) break;
    appendStopResult(list, stop);
    shown++;
  }
  return routeResults.total + nameMatches.length;
}

$("stop-form").addEventListener("submit", event => {
  event.preventDefault();
  if (!data) return;
  const query = normalize($("stop-query").value);
  if (!query) return;
  const count = renderStopResults(query, 40);
  const list = $("stop-results");
  if (!count) {
    // 0件は失敗として帯状に目立たせる（小さい文字だと気づかれない）。
    listItem(list, "該当するバス停が見つかりませんでした。").classList.add("status-error");
    listItem(list, element("span", "バス停名の一部や、読み（ひらがな）でも探せます。言葉を変えて試してみてください。", "muted"));
  }
  if (count > 40) listItem(list, "先頭40件を表示しています。バス停名を絞り込んでください。");
});

$("stop-query").addEventListener("input", () => {
  if (!data) return;
  const query = normalize($("stop-query").value);
  if (!query) {
    renderRecentStops();
    return;
  }
  renderStopResults(query, 10);
});

// 音声でバス停検索：対応環境でのみマイクボタンを出す。認識結果は
// 検索欄に入れて通常の input イベントをそのまま発火させるので、
// ひらがなで聞き取られても読み（yomi）検索でヒットする。
const VoiceRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (VoiceRecognition) {
  const voiceButton = $("voice-button");
  const voiceStatus = $("voice-status");
  voiceButton.hidden = false;
  let voiceRecognition = null;
  let voiceGuard = null;
  let voiceOwner = null;
  const voiceReset = () => {
    voiceGuard?.();
    voiceGuard = null;
    voiceRecognition = null;
    releaseVoiceSession(voiceOwner);
    voiceOwner = null;
    voiceButton.classList.remove("listening");
    voiceButton.setAttribute("aria-pressed", "false");
    voiceButton.textContent = "音声で検索";
  };
  // そのセッションの認識でなければ何もしない終了処理（監査ラウンド7・
  // A2）。古いセッションの遅延イベントが、新しい聞き取りの見張りや
  // 表示まで消してしまわないようにする。
  const endVoice = recognition => {
    if (voiceRecognition !== recognition) return;
    voiceReset();
  };
  voiceButton.addEventListener("click", () => {
    if (voiceRecognition) {
      // 録音中にもう一度押したら止める。end が返らない端末でも表示が
      // 戻るよう、止める操作はこちらでも行う。
      voiceRecognition.stop();
      voiceReset();
      return;
    }
    voiceStatus.hidden = true;
    const recognition = new VoiceRecognition();
    voiceRecognition = recognition;
    // 他の入口で聞き取り中なら、そちらを止めてから始める（A2）。
    voiceOwner = claimVoiceSession(() => {
      try { recognition.stop(); } catch { /* 既に止まっていれば何もしない */ }
      endVoice(recognition);
    });
    recognition.lang = "ja-JP";
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.addEventListener("result", event => {
      // 古いセッションの結果が遅れて届いても検索欄を書き換えない（A2）。
      if (voiceRecognition !== recognition) return;
      const text = event.results[0]?.[0]?.transcript?.trim();
      if (text) {
        const input = $("stop-query");
        input.value = text;
        input.dispatchEvent(new Event("input"));
      }
      // 結果が確定したらその場で止めて表示を戻す（行き先の音声検索と
      // 同じ。iOS Safari は結果の後も聞き取りが続くことがあるため）。
      recognition.stop();
      voiceReset();
    });
    recognition.addEventListener("error", event => {
      // 古いセッションのエラーで状態表示を書き換えない（A2）。
      if (voiceRecognition !== recognition) return;
      // 自分で止めた時（もう一度押した時）はエラー扱いしない。
      if (event.error === "aborted") return;
      // 許可が無い時は「聞き取れなかった」とは言わず、許可か文字
      // 入力へ案内する（行き先の音声検索と同じ。監査第6弾・B2）。
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        voiceStatus.textContent = "音声入力の許可が必要です。端末の設定でマイクを許可するか、文字で入力してください。";
        voiceStatus.hidden = false;
        return;
      }
      voiceStatus.textContent = "聞き取れませんでした。もう一度お試しください。";
      voiceStatus.hidden = false;
    });
    recognition.addEventListener("end", () => endVoice(recognition));
    voiceButton.classList.add("listening");
    voiceButton.setAttribute("aria-pressed", "true");
    voiceButton.textContent = "聞き取り中…";
    try {
      recognition.start();
    } catch {
      voiceReset();
      voiceStatus.textContent = "聞き取れませんでした。もう一度お試しください。";
      voiceStatus.hidden = false;
      return;
    }
    // 長くても10秒で必ず止める見張り（結果も end も返らない端末向け）。
    // 見張りの終了もそのセッションだけに効かせる（A2）。
    voiceGuard = voiceStopGuard(recognition, () => endVoice(recognition));
  });
}

const locateNearbyGuard = makeGenerationGuard();

// 現在地から近いバス停を拾って「現在地付近のバス停」の一覧を開く。
// fresh の時はキャッシュ済みの位置を使わず取り直す（一覧側の
// 「現在地を更新」用）。onSettled は成否によらず終わりに1回呼ぶ
// （呼び出し側のボタンの状態を戻すため）。
function locateNearbyStops(fresh, onSettled) {
  function findNearbyStops({ latitude, longitude }) {
    const byDistance = data.stops.filter(stop => Number.isFinite(stop.lat) && Number.isFinite(stop.lon))
      .map(stop => ({ stop, distance: distanceMeters(latitude, longitude, stop) }))
      .sort((a, b) => a.distance - b.distance);
    const seenNames = new Set();
    const closestByName = [];
    for (const item of byDistance) {
      if (seenNames.has(item.stop.name)) continue;
      seenNames.add(item.stop.name);
      closestByName.push(item);
      if (closestByName.length >= 4) break;
    }
    // 最寄り2件は800mを超えていても残す。
    return closestByName.filter((item, index) => item.distance <= 800 || index < 2);
  }

  function nearbyStopSelection(nearbyStops) {
    const idsForStop = stop => stopsByName.get(stop.name) ?? [stop.id];
    const distances = {};
    for (const { stop, distance } of nearbyStops) {
      const rounded = distance >= 100 ? Math.round(distance / 10) * 10 : Math.round(distance);
      for (const id of idsForStop(stop)) distances[id] = rounded;
    }
    return {
      stopName: "現在地付近のバス停",
      ids: nearbyStops.flatMap(({ stop }) => idsForStop(stop)),
      distances,
    };
  }

  const generation = locateNearbyGuard.next();
  const initialSelection = selection;
  const isStale = () => !locateNearbyGuard.isCurrent(generation) || selection !== initialSelection;
  if (!data) { onSettled?.(); return; }
  const status = $(fresh ? "nearby-refresh-status" : "geo-status");
  status.hidden = false;
  clearStatusError(status);
  if (!navigator.geolocation) {
    showStatusError(status, "この端末では現在地を使えません。バス停名から探してください。", true);
    onSettled?.();
    return;
  }
  status.textContent = "現在地を探しています…";
  const pendingGeo = ensureGeo();
  navigator.geolocation.getCurrentPosition(async position => {
    if (pendingGeo) await pendingGeo;
    if (isStale()) {
      onSettled?.();
      return;
    }
    if (!geoReady) {
      showStatusError(status, "バス停の位置情報を利用できません。", true);
      onSettled?.();
      return;
    }
    const nearbyStops = findNearbyStops(position.coords);
    if (!nearbyStops.length) {
      showStatusError(status, "近くにバス停が見つかりませんでした。バス停名からも探せます。", true);
      onSettled?.();
      return;
    }
    status.hidden = true;
    selectStop(nearbyStopSelection(nearbyStops), false);
    $("stop-title").focus({ preventScroll: true });
    $("departures").scrollIntoView({ block: "start" });
    onSettled?.();
  }, error => {
    if (isStale()) {
      onSettled?.();
      return;
    }
    // 「探しています…」の表示はここで必ず置き換える（残さない）。
    showStatusError(status, (error && error.code === error.TIMEOUT
      ? "現在地の取得に時間がかかりすぎました。"
      : "現在地を取得できませんでした。位置情報の許可を確認してください。")
      + "バス停名からも探せます。", true);
    onSettled?.();
  }, { timeout: 10000, maximumAge: fresh ? 0 : 60000 });
}

$("geo-button").addEventListener("click", () => locateNearbyStops(false));

