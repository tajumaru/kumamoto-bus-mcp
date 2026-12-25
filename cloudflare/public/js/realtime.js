"use strict";
// 定刻を過ぎても「行った証拠」が無い便は、猶予の間は取得対象に残す
// （判定は departures.js の unconfirmedDeparture）。予測が後から
// 届けば一覧に戻り、証拠が出れば外れる。
// 予測がある便は、予測の時刻を過ぎた直後だけ確定まで少し追う
// （発車の実績や記録の終了が次の取得で届くため）。
const RT_PASSED_SETTLE_SEC = 5 * 60;
function recentRtDeparture(bus, now) {
  if (bus.live) return bus.predicted > now - RT_PASSED_SETTLE_SEC;
  return unconfirmedDeparture(bus, now);
}

function currentRtKeys(routeTripIds = []) {
  const tripIds = new Set();
  const unconfirmedIds = new Set();
  const recentIds = new Set();
  const now = Date.now() / 1000;

  function addTripIds(destination, tripIndex) {
    for (const [tripId] of tripMap[tripIndex] ?? []) destination.add(tripId);
  }
  function addBusTripIds(destination, buses) {
    for (const bus of buses) addTripIds(destination, bus.index);
  }

  // 詳細を開いている便は、乗車バス停を発車した後も取得対象に残す。
  // 通常の収集では発車してしばらくすると対象から外れ、詳細の
  // 「今ここ」と降車アラームの判定が
  // 止まってしまう。先に入れておくことで、上限（300件）で切り捨て
  // られる側にも回らない。smoothRealtime の補完も取得対象の便だけを
  // 残すため、ここに入れば応答から一時的に消えても表示が続く。
  if (activeBus) {
    addTripIds(tripIds, activeBus.index);
  }
  // 行き方案内を開いている間は、案内の最初のバスも取得対象に残す
  // （案内の「今ここ」を定期更新するため。監査第6弾・A3）。
  if (itineraryLiveTripIndex !== null && !$("itinerary").hidden) {
    addTripIds(tripIds, itineraryLiveTripIndex);
  }
  const collectTargetTrips = (target, limit, filter = () => true, includeAllUnconfirmed = false) => {
    // キー収集は次の数便だけを見るので、先行分で足りる。全便分まで
    // 即読みすると、バス停を開いた直後（自動で「いつものバス停」に
    // 記録される）に裏読み込みが一斉に走る（軽量化その2）。残りは
    // ホームのカード側が後追いで読み、届けば次の収集から反映される。
    if (ensureStopDeparturesFirst(targetStopIds(target) ?? [])) return;
    const { matches } = matchingBuses(target, now);
    const unconfirmed = matches.filter(bus => unconfirmedDeparture(bus, now) && filter(bus))
      .sort((a, b) => a.scheduled - b.scheduled);
    addBusTripIds(unconfirmedIds, includeAllUnconfirmed ? unconfirmed : unconfirmed.slice(0, limit));
    const upcoming = matches.filter(bus => bus.predicted >= now && filter(bus))
      .sort((a, b) => a.predicted - b.predicted || a.scheduled - b.scheduled).slice(0, limit);
    addBusTripIds(tripIds, upcoming);
    const recent = matches.filter(bus => bus.live && bus.predicted < now && recentRtDeparture(bus, now) && filter(bus))
      .sort((a, b) => b.scheduled - a.scheduled).slice(0, limit);
    addBusTripIds(recentIds, recent);
  };

  if (typeof pickup !== "undefined" && pickup) {
    addBusTripIds(tripIds, pickup.buses ? pickup.buses.slice(0, 3) : pickup.bus ? [pickup.bus] : []);
  }
  const pinnedIds = [...tripIds];
  // かんたんモードの発車一覧は高速・特急・空港の絞り込みを使わない。
  if (selection) {
    const matchesExpressFilter = bus => !expressOnly || simpleMode || routeBadge(bus);
    collectTargetTrips(selection, 16, matchesExpressFilter, true);
  }
  const requiredIds = new Set([...pinnedIds, ...unconfirmedIds]);
  addBusTripIds(requiredIds, myRouteRealtimeBuses(now));
  // トップの「いつものバス停」のカウントダウンにも実データを渡す。
  if (data) for (const name of usualNames()) collectTargetTrips({ stopName: name }, 4);
  if (data) for (const favorite of lineFavorites()) collectTargetTrips(favorite, 4);
  for (const id of recentIds) tripIds.add(id);
  // 選択中の未確認便が300 IDを超えた場合は複数のリクエストで取得する。
  return [...new Set([...requiredIds, ...unconfirmedIds, ...routeTripIds, ...tripIds])]
    .slice(0, Math.max(300, requiredIds.size));
}

function routesAtStops(ids) {
  if (!stopRoutes.length) return null;
  const routes = new Set();
  for (const id of ids) {
    for (const route of stopRoutes[stopIndexById.get(id)] ?? []) routes.add(route);
  }
  return routes;
}

// 選択中のバス停に関係するアラートを返す。アラート側の対象バス停が
// 一致するか、そのバス停を通る路線（route-map.json で GTFS の route_id に
// 対応づけたもの）が対象に含まれていれば関係ありとする。対応づけが
// 取れないアラートは対象外のまま（従来表示）。
function relatedAlerts(alerts) {
  const related = new Set();
  if (!selection || !data) return related;
  const anchor = selection.stopId ? stopsById.get(selection.stopId) : undefined;
  const ids = selection.ids ?? (anchor ? stopsByLabel.get(groupKey(anchor)) ?? [selection.stopId]
    : stopsByName.get(selection.stopName)) ?? [];
  const idSet = new Set(ids);
  const routeIds = new Set();
  for (const route of routesAtStops(ids) ?? []) {
    for (const routeId of routeMap[route] ?? []) routeIds.add(routeId);
  }
  for (const alert of alerts) {
    if ((alert.stops ?? []).some(id => idSet.has(id))
      || (alert.routes ?? []).some(id => routeIds.has(id))) related.add(alert);
  }
  return related;
}

// 前回 /api/rt 応答の ETag。次回は If-None-Match で送り、スナップ
// ショットが変わっていなければ 304（本文なし）で済ませて通信量を抑える。
// 絞り条件（?trips=）が変わればサーバー側の ETag も変わるので、古い
// ETag を送っても誤って 304 にはならない。
let rtEtag = null;
// 取得の世代番号。バス停の切り替えや詳細表示で取得が重なると、応答の
// 到着順が開始順と入れ替わることがある。開始が最新の世代だけが状態と
// 描画を進め、古い世代の応答（成功・失敗とも）は画面に反映しない。
let rtGeneration = 0;
// 取得に失敗した直後だけ、定期更新（30秒周期）を待たず短い間隔でもう
// 1回だけ取り直すための状態。成功したら再び使えるように戻し、連続
// 失敗では再設定しない（叩き続けない）。新しい取得が始まれば予約は
// 取り消す（その取得自体が取り直しになるため）。
let rtRetryTimer = null;
let rtRetryArmed = true;
// 直近の取得の記録。起動直後はバス停の選択・trip-map・route-map の
// 読み込み完了が相次いで refreshRealtime を呼ぶため、同じ絞り条件の
// 取得が1回の表示で二重に飛んでいた。同じ条件で取得中、または取得
// 開始から間もない呼び出しは通信を省き、描画だけやり直す（照合
// データの到着で変わる「関係あり」判定などは描画側で拾える）。
let rtFetchMark = { query: "", at: 0, inFlight: false };
async function refreshRealtime(routeTripIds = []) {
  if (!fullLoaded || fullLoadFailed) return;
  if (document.hidden) return;
  const keys = currentRtKeys(routeTripIds);
  const queries = buildQueries(keys);
  const query = queries.join("&");
  if (rtFetchMark.query === query && (rtFetchMark.inFlight || Date.now() - rtFetchMark.at < 2000)) {
    renderRealtime();
    return;
  }
  if (rtRetryTimer !== null) {
    clearTimeout(rtRetryTimer);
    rtRetryTimer = null;
  }
  const generation = ++rtGeneration;
  const mark = { query, at: Date.now(), inFlight: true };
  rtFetchMark = mark;
  try {
    const responses = await Promise.all(queries.map(part => fetch(`/api/rt${part}`, {
      signal: timeoutSignal(12000),
      headers: queries.length === 1 && rtEtag ? { "If-None-Match": rtEtag } : {},
    })));
    if (generation !== rtGeneration) return;
    const [response] = responses;
    if (response.status !== 304) {
      if (responses.some(part => !part.ok)) throw new Error();
      const [fresh, ...rest] = await Promise.all(responses.map(part => part.json()));
      if (generation !== rtGeneration) return;
      mergeBatches(fresh, rest);
      if (keys.length) smoothRealtime(fresh, keys);
      realtime = fresh;
      if (!keys.length) saveAlertsCache(fresh.alerts);
      rtEtag = queries.length === 1 ? response.headers.get("ETag") : null;
    }
    rtState = responses.some(part => part.headers.has("X-RT-Stale")) ? "stale" : "live";
    rtRetryArmed = true;
  } catch {
    if (generation !== rtGeneration) return;
    rtState = "offline";
    if (rtRetryArmed) {
      rtRetryArmed = false;
      rtRetryTimer = setTimeout(() => {
        rtRetryTimer = null;
        void refreshRealtime(routeTripIds);
      }, 5000);
    }
  } finally {
    if (rtFetchMark === mark) mark.inFlight = false;
  }
  if (generation !== rtGeneration) return;
  renderRealtime();

  function buildQueries(keys) {
    if (!keys.length) return ["?alerts=1"];
    const batches = [];
    // src/worker.js の filterData と遅れ傾向の取得上限に合わせる。
    const batchSize = 300;
    for (let offset = 0; offset < keys.length; offset += batchSize) {
      const batch = keys.slice(offset, offset + batchSize);
      batches.push(`?trips=${batch.map(encodeURIComponent).join(",")}`);
    }
    return batches;
  }

  function mergeBatches(firstBatch, remainingBatches) {
    for (const batch of remainingBatches) {
      Object.assign(firstBatch.trips, batch.trips);
      for (const field of ["trends", "trendProgress"]) {
        if (batch[field]) firstBatch[field] = Object.assign(firstBatch[field] || {}, batch[field]);
      }
    }
  }
}

// 終バス後の「静かな時間帯」かどうか。監視対象（選択中のバス停・
// いつものバス停・お気に入り路線）に今日まだ出ていない便が1本も
// 無く、定刻直後で予測を待っている便も無く、次に出る便（翌日の
// 始発）まで30分以上ある間だけ true。
// 時刻表だけの画面で運行情報の取得を続けると、更新が生きている
// ように見えてしまうため止める（2026-12-08 本人の決め）。次の便の
// 30分前からは通常の取得に戻し、開きっぱなしの画面でも朝には
// 通常の状態へ戻る。判定材料がそろわない時（時刻表の読み込み中・
// 監視対象なし・次の便が不明）は、止めない側に倒す。詳細や案内で
// 走行中の便を追っている間も止めない（降車アラームと「今ここ」が
// 要るため）。
const RT_QUIET_RESUME_LEAD_SEC = 30 * 60;
// 判定は1秒周期の呼び出し（syncRtPolling / paintRtStatus）から来る
// ため、監視対象の顔ぶれが変わらない間は15秒キャッシュする
// （matchingBuses の走査を毎秒は回さない）。
let rtQuietCache = { key: "", at: -Infinity, value: false };
function rtQuietHours(now = Date.now() / 1000) {
  if (typeof pickup !== "undefined" && pickup && !pickup.done) return false;
  if (!data || !fullLoaded || fullLoadFailed) return false;
  const targets = [];
  if (selection) targets.push(selection);
  for (const name of usualNames()) targets.push({ stopName: name });
  for (const favorite of lineFavorites()) targets.push(favorite);
  if (!targets.length) return false;
  const key = targets.map(target => [target.stopId ?? "", target.stopName ?? "",
    target.route ?? "", target.head ?? ""].join("/")).join("|");
  if (rtQuietCache.key === key && now - rtQuietCache.at >= 0 && now - rtQuietCache.at < 15) {
    return rtQuietCache.value;
  }
  const value = computeRtQuietHours(targets, now);
  rtQuietCache = { key, at: now, value };
  return value;
}
function computeRtQuietHours(targets, now) {
  let nextDeparture = Infinity;
  for (const target of targets) {
    // 時刻表の先行分がまだ読み込めていない対象があると、その対象の
    // 便を見落として誤って止めてしまう。判定できない時は止めない
    // （currentRtKeys の収集と同じ約束）。
    if (ensureStopDeparturesFirst(targetStopIds(target) ?? [])) return false;
    const { matches, midnight } = matchingBuses(target, now);
    for (const bus of matches) {
      if (bus.predicted < now) {
        // 終バスの予測がまだ無ければ、猶予の間は更新を続ける。
        if (unconfirmedDeparture(bus, now) && tripMap[bus.index]?.length) return false;
        continue;
      }
      if (bus.scheduled < midnight + daySeconds) return false; // 今日の便が残っている
      if (bus.predicted < nextDeparture) nextDeparture = bus.predicted;
    }
  }
  if (nextDeparture === Infinity) return false; // 次の便が分からない時は止めない
  if (activeBus && tripEnRouteBySchedule(activeBus, now)) return false;
  if (itineraryLiveTripIndex !== null && itineraryLive && !$("itinerary").hidden) {
    const bus = itineraryLegBus(itineraryLive.leg);
    if (bus && tripEnRouteBySchedule(bus, now)) return false;
  }
  return now < nextDeparture - RT_QUIET_RESUME_LEAD_SEC;
}

// 定期取得の周期。バス詳細（通常・かんたん両方）を開いている間は
// 従来どおり30秒（詳細の「今ここ」と降車アラームは鮮度が要るため）。
// それ以外の画面では60秒に落とし、電池と通信を節約する。詳細の開閉
// への追従は startup.js の1秒周期タイマーから syncRtPolling を呼び、
// 望ましい周期と違っている時だけタイマーを張り替える。
// お気に入り画面にカードがある間は終バス後も60秒周期で取得する。
// それ以外では終バス後（rtQuietHours）は望ましい周期を 0 にし、取得タイマーを
// 止める。その間も「あと○分」のカウントダウンは端末の時計で進める
// 必要があるため、通信を伴わないローカル再描画タイマーに切り替える
// （取得と描画の切り離し）。
const RT_POLL_DETAIL_MS = 30000;
const RT_POLL_IDLE_MS = 60000;
let rtPollTimer = null;
let rtPollMs = 0;
let rtRenderTimer = null;
function rtDetailOpen() {
  if (typeof pickup !== "undefined" && pickup) return true;
  if (simpleMode) return simpleView === "details";
  return Boolean(activeBus) && !$("details")?.hidden;
}
function desiredRtPollMs() {
  if ($("favorites-view")?.hidden === false && $("my-route-cards")?.firstElementChild) return RT_POLL_IDLE_MS;
  if (rtQuietHours()) return 0;
  return rtDetailOpen() ? RT_POLL_DETAIL_MS : RT_POLL_IDLE_MS;
}
function syncRtPolling() {
  const ms = desiredRtPollMs();
  if (ms === 0) {
    if (rtPollTimer !== null) {
      clearInterval(rtPollTimer);
      rtPollTimer = null;
      rtPollMs = 0;
    }
    if (rtRenderTimer === null) rtRenderTimer = setInterval(rtLocalTick, RT_POLL_IDLE_MS);
    return;
  }
  if (rtRenderTimer !== null) {
    clearInterval(rtRenderTimer);
    rtRenderTimer = null;
  }
  if (rtPollTimer !== null && ms === rtPollMs) return;
  if (rtPollTimer !== null) clearInterval(rtPollTimer);
  rtPollMs = ms;
  rtPollTimer = setInterval(refreshRealtime, ms);
}
// 取得停止中のローカル再描画。裏画面では描いても見えないので何も
// しない（表に戻れば1秒周期の paintRtStatus とこのタイマーで追いつく）。
function rtLocalTick() {
  if (document.hidden) return;
  renderRealtime();
}

// 取得済みのリアルタイム情報でバナーと各画面を描き直す。通信を伴わ
// ないため、取得の合流（重複回避）時にもそのまま使える。
// 運行情報バナーの描画。前回と同じ内容なら作り直さない（作り直す
// たびに開いていた項目が閉じて画面がちらつく。2026-12-10 本人報告）。
// 内容が変わった時は、開いていた項目（見出しと本文で照合）を開いた
// まま差し替える。
let alertsBannerSignature = null;

// 注意事項などの追記がある場合は表示を残す。
function isTouchPaymentNotice(text) {
  return typeof text === "string" && /^【タッチ決済対応】熊本のバスでは、クレジットカード等のタッチ決済で運賃がお支払いいただけます。小銭不要でスムーズに移動が可能です。ぜひご利用ください。?$/.test(text);
}

function shortenAlertDescription(text) {
  if (typeof text !== "string" || /[\r\n\u2028\u2029]|運休|再開|迂回/.test(text)) return text;
  if (isTouchPaymentNotice(text)) {
    return "クレジットカードをタッチするだけで運賃が払えます。小銭はいりません。";
  }

  // 実例の「始発より」と「遅れて出発致します」は別便の発時刻に数えない。
  const trip = text.replace(/始発より(?=約?\d+分程?遅れ)/, "").replace(/遅れて出発致します(?=。|$)/, "");
  if (trip.indexOf("発") !== trip.lastIndexOf("発")) return text;

  // 系統・停留所・時刻は空白も含めて保存する。
  const head = text.match(/^((?:\[[A-Za-z0-9-]+\] *)?[^\s\[\]、。，,：:0-9０-９]+[ 　]*(?:[01]?\d|2[0-3])[:：][0-5]\d)発[ 　]*(?:([^\s、。]+経由)[ 　]*)?([^\s、。]+?)行きは/);
  if (!head) return text;
  const [, departure, via, destination] = head;
  if (/経由|^の/.test(destination) || (via && /経由.*経由|^の/.test(via))) return text;

  const body = text.slice(head[0].length);
  const delays = body.match(/約?\d+分程?遅れ/g);
  if (!delays || delays.length !== 1) return text;
  const delay = body.match(/(?:^|[^\d０-９約～〜.．時間])(?:約(\d+)分|(\d+)分程|(\d+)分)遅れ/);
  if (!delay) return text;
  const minutes = delay[3] || "約" + (delay[1] || delay[2]);
  return departure + "発の" + (via ? via + " " : "") + destination + "行きは、" + minutes + "分遅れます。";
}

function normalizeAlertText(text) {
  if (typeof text !== "string") return text;
  return text.replace(/\s{2,}|[\r\n\u2028\u2029]/g, " ").trim();
}

let stopNotices = [];

function detectStopNotice(alert, nowMs = Date.now()) {
  const text = alert.description ?? "";
  if (/遅延|遅れ|運休|再開|中止|取消|取り消|解除|通常運行|場合|なら|とき|可能性|予定変更|次第|によっては|に限り|であれば|たら|取りやめ|見合わせ|平常運行/.test((alert.header ?? "") + text)) return null;
  const clause = text.match(/(?:^|[。\n、】])\s*([^。\s、【】]{1,30}?)バス停(?:のみ|は)[、,，]?(工事期間中|工事中|工事のため|迂回運行のため|迂回運行中|期間中)?停車(?:いた)?しません(?=のでご了承ください。?$|。|$)/u);
  if (!clause) return null;

  // 複数の時間帯や、日付の一部だけが読めた場合は対象にしない。
  const normalized = text.replace(/[０-９：～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  const hours = normalized.match(/(?<!\d)([01]?\d|2[0-3]):([0-5]\d)~([01]?\d|2[0-3]):([0-5]\d)(?!\d)/);
  if (!hours || normalized.match(/\d:/g).length !== 2) return null;
  const startMinute = Number(hours[1]) * 60 + Number(hours[2]);
  const endMinute = Number(hours[3]) * 60 + Number(hours[4]);
  if (startMinute >= endMinute) return null;

  let year = new Date(nowMs + jst * 1000).getUTCFullYear();
  const dates = [...normalized.matchAll(/(?<![\d年])(?:令和(\d{1,2})年)?(\d{1,2})月(\d{1,2})日(?:（[月火水木金土日]）)?/g)];
  if (!dates.length || dates.length !== normalized.match(/\d月/g).length ||
      dates.length !== normalized.match(/\d日/g).length) return null;
  const ranges = [];
  let previousEnd;
  let inRange = false;
  for (const match of dates) {
    const [, era, m, d] = match;
    if (era !== undefined) {
      if (!Number(era)) return null;
      year = 2018 + Number(era);
    }
    const month = Number(m), day = Number(d);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    const key = year * 10000 + month * 100 + day;
    const separator = previousEnd === undefined ? "" : normalized.slice(previousEnd, match.index);
    if (!ranges.length || separator === "・") {
      ranges.push({ from: key, to: key });
      inRange = false;
    } else if (separator === "~" && !inRange && key >= ranges[ranges.length - 1].from) {
      ranges[ranges.length - 1].to = key;
      inRange = true;
    } else return null;
    previousEnd = match.index + match[0].length;
  }
  if (/^[~・]/.test(normalized.slice(previousEnd)) || /[~・]$/.test(normalized.slice(0, dates[0].index))) return null;
  const reason = clause[2]?.match(/^(工事|迂回運行)/)?.[1];
  return { name: clause[1], ranges, startMinute, endMinute, reason };
}

function updateStopNotices(alerts) {
  stopNotices = [];
  if (!data || !stopsByName) return;
  for (const alert of alerts) {
    const notice = detectStopNotice(alert);
    if (!notice) continue;
    let ids = [];
    for (const [name, group] of stopsByName) {
      if (name.replace(/（[^（）]*）$|\([^()]*\)$/, "") === notice.name) ids.push(...group);
    }
    if (ids.length > 1) {
      ids = ids.filter(id => [...(routesAtStops([id]) ?? [])].some(route =>
        routeMap[route]?.some(routeId => alert.routes?.includes(routeId))));
    }
    if (ids.length === 1) stopNotices.push({ ...notice, stopId: ids[0] });
  }
}

function activeStopNotice(selection, nowMs) {
  const date = new Date(nowMs + jst * 1000);
  const day = date.getUTCFullYear() * 10000 + (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
  const minute = date.getUTCHours() * 60 + date.getUTCMinutes();
  const nameIds = selection.stopName ? stopsByName.get(selection.stopName) : undefined;
  const notice = stopNotices.find(n =>
    (selection.stopId === n.stopId || selection.ids?.includes(n.stopId) || nameIds?.includes(n.stopId)) &&
    n.startMinute <= minute && minute < n.endMinute &&
    n.ranges.some(({ from, to }) => from <= day && day <= to));
  if (!notice) return "";
  const time = m => Math.floor(m / 60) + ":" + String(m % 60).padStart(2, "0");
  const message = notice.reason ? notice.reason + "のため停車しません" : "運行情報により停車しません";
  return (notice.reason ? "運行情報：" : "") + message + "（" + time(notice.startMinute) + "～" + time(notice.endMinute) + "）";
}


// 戻ってきた時に運行情報の帯が遅れて出て「ちらつく」のを防ぐため、
// 前回取れた運行情報を覚えておき、起動直後にまずそれで描く。
// 30分を超えたものは出さない。新しいデータが届けば描き直される。
const alertsCacheKey = "kumamoto-bus-alerts-cache";
const alertsCacheMaxMs = 30 * 60 * 1000;
function saveAlertsCache(alerts) {
  try {
    localStorage.setItem(alertsCacheKey, JSON.stringify({
      at: Date.now(), alerts: Array.isArray(alerts) ? alerts : [],
    }));
  } catch { /* 保存できなくても表示は続ける */ }
}
function paintCachedAlerts() {
  try {
    const raw = localStorage.getItem(alertsCacheKey);
    if (!raw) return;
    const cached = JSON.parse(raw);
    if (!cached || !Array.isArray(cached.alerts) || !cached.alerts.length) return;
    if (!Number.isFinite(cached.at) || Date.now() - cached.at > alertsCacheMaxMs) return;
    const banner = $("alerts");
    if (banner) renderAlertsBanner(banner, cached.alerts);
  } catch { /* 読めなければ初回表示なしで通常どおり */ }
}
if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener("DOMContentLoaded", paintCachedAlerts);
}

// 2026-12-25 本人指示：ホームでは遅れだけの案内を隠し、運休・迂回などを含む案内は残す。
function isDelayOnlyNotice({ header, description }) {
  const other = /運休|迂回|停車|工事|中止|取りやめ|見合わせ|再開|通常運行|平常運行|予定変更|取消|取り消|解除|ダイヤ改正|臨時/;
  return /遅れ|遅延/.test(header) && !other.test(header) && !other.test(description);
}

function renderAlertsBanner(banner, alerts) {
  updateStopNotices(alerts);
  const visible = alerts.filter(alert =>
    !isTouchPaymentNotice(alert.description) && !isDelayOnlyNotice(alert));
  const related = relatedAlerts(visible);
  const ordered = visible.sort((a, b) => Number(related.has(b)) - Number(related.has(a)));
  const signature = JSON.stringify(ordered.map(alert =>
    [alert.header || "", alert.description || "", related.has(alert) ? 1 : 0]));
  if (signature === alertsBannerSignature) return;
  const openKeys = new Set([...banner.querySelectorAll("details.alert")]
    .filter(box => box.open).map(box => box.dataset.key));
  alertsBannerSignature = signature;
  banner.hidden = !ordered.length;
  updateNoticeShelf();
  banner.replaceChildren(element("h2", "運行情報"));
  // 同じ見出しの項目は1つにまとめる（会社ごとに同じ題で来ることがある。
  // 2026-12-16 本人指示「バスの遅れにつきましては、まとめれるなら」）。
  const byHeader = new Map();
  for (const alert of ordered) {
    const rawHeader = alert.header || "お知らせ";
    const header = /遅れ|遅延/.test(rawHeader) ? "遅れのご案内" : rawHeader;
    if (!byHeader.has(header)) byHeader.set(header, []);
    byHeader.get(header).push(alert);
  }
  for (const [header, group] of byHeader) {
    const box = element("details", undefined, "alert");
    const key = JSON.stringify([header, group.map(alert => alert.description || "").sort()]);
    box.dataset.key = key;
    const summary = element("summary", header);
    if (group.some(alert => related.has(alert))) summary.append(element("span", "このバス停に関係", "rel-badge"));
    box.append(summary);
    for (const alert of group) {
      if (alert.description) box.append(element("p", normalizeAlertText(shortenAlertDescription(alert.description))));
    }
    // まとめる前の単独項目のキーでも開閉状態を引き継ぐ。
    if (openKeys.has(key) || group.some(alert =>
      openKeys.has(JSON.stringify([alert.header || "", alert.description || ""])))) box.open = true;
    banner.append(box);
  }
}

function renderRealtime() {
  if (typeof renderPickup === "function") renderPickup();
  const banner = $("alerts");
  const alerts = realtime.alerts.filter(alert => alert.header || alert.description);
  renderAlertsBanner(banner, alerts);
  renderDepartures();
  updateDetails();
  renderUsual();
  renderSimpleViews();
  refreshItineraryLive();
}

