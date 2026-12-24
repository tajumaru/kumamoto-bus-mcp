"use strict";
// 「家族に送る」：詳細画面のバスの今の状態を文章にして、共有シート
// （navigator.share）で送る。使えない環境では文章をクリップボードに
// コピーし、その旨を知らせる（黙って失敗しない）。運行情報が無い便は
// 時刻表ベースの文章にし、そのことを正直に書く。
const SHARE_URL = "https://norukuma.com";

// そのバスの詳細を開く共有リンク。素のホームURLだと開いた側が
// バス停の発車一覧にすら行けず、文面のバスをたどれなかった（実機
// 報告 2026-12-06）。バス停（stop）・発車時刻（time）・路線と行き先
// （route/head）・サービス日（day）・便番号（bus）を持たせ、開いた
// 側は sharedBusFromLink で同じバスを復元する。route/head はバス停
// リンクと同じ絞り込みの意味も兼ねる（復元できなかった時の落とし
// 先の発車一覧が、そのバスの条件で絞られる）。
function busShareUrl(bus) {
  const calls = data.trips[bus.index];
  const minutes = calls?.[bus.position]?.[1];
  if (!bus.stopId || !Number.isFinite(minutes)) return SHARE_URL;
  const params = new URLSearchParams({
    stop: bus.stopId,
    bus: String(bus.index),
    day: bus.day.key,
    time: String(minutes),
    route: String(bus.route),
    head: String(bus.head),
  });
  return `${SHARE_URL}/?${params}`;
}

function pickupShareUrl(bus, position) {
  const url = new URL(busShareUrl(bus));
  const [stopIndex, minutes] = data.trips[bus.index][position];
  url.searchParams.set("pickup", "1");
  url.searchParams.set("alight", data.stops[stopIndex].id);
  url.searchParams.set("alightTime", String(minutes));
  return url.href;
}

function sharedPickupFromLink(link, params, now) {
  if (!serviceDayFromKey(link.dayKey) || !link.route || !link.head ||
      !params.get("time") || !params.get("bus") || !params.get("alightTime")) return null;
  const bus = sharedBusFromLink(link, now);
  if (!bus) return null;
  const stopId = params.get("alight");
  const minutes = Number(params.get("alightTime"));
  const position = data.trips[bus.index].findIndex((call, i) =>
    i > bus.position && callAllowsDrop(call) && call[1] === minutes && data.stops[call[0]].id === stopId);
  if (position < 0) return null;
  return { ...bus, position, stopId, minutes, scheduled: bus.day.start + minutes * 60 };
}

// 共有文章の組み立て（材料は shareInfoFor が用意する。ここは文章化だけ）。
function buildShareText(info) {
  const lines = [`${info.route ? `${info.route} ` : ""}${info.head}行きのバス`];
  if (!info.live) {
    lines.push("運行情報は届いていません。時刻表の情報です。");
    if (info.alightName) {
      lines.push(`「${info.alightName}」には${info.alightTime}着の予定です。`);
    } else if (info.departName) {
      lines.push(`「${info.departName}」を${info.departTime}に出発予定です。`);
    }
  } else {
    if (info.nowName) {
      let line = `今、「${info.nowName}」にいます`;
      if (info.stopsToAlight != null && info.stopsToAlight > 0) {
        line += `（降りるバス停まであと${info.stopsToAlight}停留所）`;
      } else if (info.stopsToBoarding != null && info.stopsToBoarding > 0) {
        line += `（乗るバス停まであと${info.stopsToBoarding}停留所）`;
      }
      lines.push(`${line}。`);
    }
    // 降りるバス停を通り過ぎている時（stopsToAlight < 0）は、
    // 到着見込みも遅れも出さない。
    const alightPassed = info.stopsToAlight != null && info.stopsToAlight < 0;
    if (info.alightName && info.stopsToAlight === 0) {
      lines.push(`「${info.alightName}」に着きました。`);
    } else if (info.alightName && !alightPassed) {
      const note = info.delayMin ? `（${info.delayMin}分遅れ）`
        : info.earlyMin ? `（${info.earlyMin}分早い）` : "";
      lines.push(`「${info.alightName}」に${info.alightTime}ごろ着きます${note}。`);
    } else if (!info.alightName && info.delayMin) {
      lines.push(`${info.delayMin}分ほど遅れています。`);
    } else if (!info.alightName && info.earlyMin) {
      lines.push(`定刻より${info.earlyMin}分早いです。`);
    }
    if (lines.length === 1) {
      lines.push(info.onTime ? "定刻通りです。" : "運行情報が届いています。");
    }
  }
  lines.push(`Kumamoto BusDoko ${info.url ?? SHARE_URL}`);
  return lines.join("\n");
}

// 表示中の便から、共有文章の材料を集める。位置・到着見込み・遅れは
// 画面表示と同じ currentTrip / eventPosition / estimate で出す。
function shareInfoFor(bus, sharePosition) {
  const calls = data.trips[bus.index];
  if (!calls?.length) return;
  const live = currentTrip(bus);
  const target = sharePosition ?? alightTargetOf(bus);
  const [routeName] = String(data.routes[bus.route]).split("：");
  const info = {
    route: routeName || "",
    head: data.heads[bus.head],
    url: busShareUrl(bus),
    live: Boolean(live.trip),
    nowName: null, stopsToAlight: null, stopsToBoarding: null,
    alightName: null, alightTime: null, delayMin: null, earlyMin: null, onTime: false,
    departName: null, departTime: null,
  };
  if (!info.live) {
    info.departName = data.stops[calls[bus.position][0]].name;
    info.departTime = timeText(estimate(bus, bus.position, true, live).scheduled);
    if (target >= 0) {
      info.alightName = data.stops[calls[target][0]].name;
      info.alightTime = timeText(estimate(bus, target, false, live).scheduled);
    }
    return info;
  }
  const at = eventPosition(bus, live);
  if (at >= 0) {
    info.nowName = data.stops[calls[at][0]].name;
    info.stopsToBoarding = bus.position - at;
    if (target >= 0) info.stopsToAlight = target - at;
  }
  const { delay } = estimate(bus, target >= 0 ? target : bus.position, false, live);
  if (Number.isFinite(delay)) {
    if (delay >= 60) info.delayMin = Math.round(delay / 60);
    else if (delay <= -60) info.earlyMin = Math.round(-delay / 60);
    else info.onTime = true;
  }
  if (target >= 0) {
    info.alightName = data.stops[calls[target][0]].name;
    info.alightTime = timeText(estimate(bus, target, false, live).predicted);
  }
  return info;
}

async function shareBusStatus() {
  if (!activeBus) return;
  const status = $(simpleMode ? "simple-share-status" : "share-status");
  const info = shareInfoFor(activeBus);
  if (!info) return;
  await shareTextOrCopy(buildShareText(info), status);
}

// --- バス詳細の共有リンク（?bus=…）を開いた側の復元 ---
// サービス日のキー（YYYYMMDD）から serviceDay を作り直す。キーの
// 形が崩れていたり、日付として実在しないものは null。
function serviceDayFromKey(key) {
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec(key ?? "");
  if (!match) return null;
  const day = serviceDay(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 1000 - jst);
  return day.key === key ? day : null;
}

// リンクの材料（バス停・発車時刻・路線・行き先・便番号・サービス日）
// からバスを復元する。照合はバス停の発車行（data.times）で行い、
// 便番号は「候補が複数ある時の優先」と「データ更新で番号がずれた
// 時の保険」を兼ねる（時刻と路線・行き先が合う候補が1つだけなら、
// 番号が違ってもその候補を採る）。運行が終わった便（終点到着から
// 1時間を超えたもの）・その日に運行しない便・停車位置が特定でき
// ないものは null（落とし先は呼び出し側が用意する）。
function sharedBusFromLink(link, now) {
  if (!link.stopId || !stopsById.has(link.stopId)) return null;
  if (!Number.isFinite(link.minutes)) return null;
  let day = serviceDayFromKey(link.dayKey);
  if (!day) {
    const midnight = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
    day = serviceDay(midnight);
  }
  const rows = [];
  for (const [group, groupRows] of Object.entries(data.times[link.stopId] ?? {})) {
    if (!runsOn(data.groups[group], day)) continue;
    for (const [minutes, route, head, index] of groupRows) {
      if (minutes !== link.minutes) continue;
      if (link.route != null && String(route) !== String(link.route)) continue;
      if (link.head != null && String(head) !== String(link.head)) continue;
      rows.push({ route, head, index });
    }
  }
  if (!rows.length) return null;
  const indices = [...new Set(rows.map(row => row.index))];
  const index = indices.includes(link.index) ? link.index
    : indices.length === 1 ? indices[0] : null;
  if (index == null) return null;
  const row = rows.find(candidate => candidate.index === index);
  const calls = data.trips[index];
  if (!calls?.length) return null;
  const position = calls.findIndex(([stopIndex, time]) =>
    data.stops[stopIndex].id === link.stopId && time === link.minutes);
  if (position < 0) return null;
  const lastMinutes = calls[calls.length - 1][1];
  if (now > day.start + lastMinutes * 60 + 3600) return null;
  const bus = { route: row.route, head: row.head, index, day, position, stopId: link.stopId };
  return { ...bus, ...estimate(bus, position, true) };
}

// 待つココのリンクは発車一覧を経由せずに復元する。
// 通常の詳細リンクでは、バス停の
// 選択（selectStop）は呼び出し側で済んでいる前提で、復元できない
// 時はそのバス停の発車一覧が落とし先になる（行き止まりにしない
// よう、一言添える）。読み込みの間に別のバス停へ移っていたら
// 復元はしない。
async function restoreSharedBus(params) {
  if (!params.has("pickup") && !params.has("bus") && !params.has("time")) return;
  const link = {
    stopId: params.get("stop") || undefined,
    index: Number(params.get("bus")),
    minutes: Number(params.get("time")),
    dayKey: params.get("day") || undefined,
    route: params.get("route") || undefined,
    head: params.get("head") || undefined,
  };
  if (params.get("pickup") === "1") {
    if (simpleMode) applySimpleMode(false, false);
    await restorePickup(link, params);
    return;
  }
  if (!link.stopId || !stopsById.has(link.stopId) || !selection) return;
  const target = selection;
  await ensureStopDepartures([link.stopId]);
  if (selection !== target) return;
  const bus = sharedBusFromLink(link, Date.now() / 1000);
  if (bus) {
    await showBus(bus);
    return;
  }
  const status = $("status");
  status.hidden = false;
  status.textContent = `リンクのバスは見つかりませんでした（運行が終わったか、日付が変わった可能性があります）。バス停「${stopsById.get(link.stopId).name}」のバスを表示しています。`;
}

// 文章を共有シートで送る共通の流れ（詳細画面の「家族に送る」と
// 行き方案内の「旅程を送る」で共用）。使えない環境では文章を
// クリップボードにコピーし、その旨を知らせる（黙って失敗しない）。
async function shareTextOrCopy(text, status) {
  const showStatus = message => {
    if (!status) return;
    status.hidden = false;
    status.textContent = message;
  };
  if (navigator.share) {
    try {
      await navigator.share({ title: "Kumamoto BusDoko", text });
      return;
    } catch (error) {
      // 利用者が自分で閉じた（キャンセル）時だけ静かに終わる。それ
      // 以外の失敗（端末側の拒否など）で黙って無反応にならないよう、
      // コピーの手段へ進む（監査第6弾・A5）。
      if (error?.name === "AbortError") return;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    showStatus("共有文をコピーしました。LINEなどに貼り付けて送ってください。");
    return;
  } catch { /* 次の手段へ */ }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    const copied = document.execCommand("copy");
    area.remove();
    if (copied) {
      showStatus("共有文をコピーしました。LINEなどに貼り付けて送ってください。");
      return;
    }
  } catch { /* 表示して手でコピーしてもらう */ }
  showStatus(`コピーできませんでした。この文をコピーして送ってください：${text}`);
}

// 定刻の上では「もう走っているはず」の便かどうか。始発バス停の
// 定刻出発を過ぎ、終点の定刻到着までの間だけ true。運行情報が無い
// ことへの注記はこの間の便にだけ出す: 出発前や終着後の便は運行情報
// が無くて当たり前で、注記を出すと利用者を不安にさせる。
function tripEnRouteBySchedule(bus, now = Date.now() / 1000) {
  const calls = data.trips[bus.index];
  if (!calls?.length) return false;
  const firstDeparture = bus.day.start + calls[0][1] * 60;
  const lastArrival = bus.day.start + calls[calls.length - 1][1] * 60;
  return now >= firstDeparture && now <= lastArrival;
}

// 乗車バス停からその停までの「乗ってから約○分」の文言。予測時刻
// 同士で引くので、運行情報の遅れは両方に同じだけ乗り、差は「乗って
// いる時間」のままになる。60分以上は durationText の形（約1時間／
// 約1時間○分）に寄せる。
function rideTimeLabel(boardingPredicted, predicted) {
  return `乗ってから${durationText((predicted - boardingPredicted) / 60)}`;
}

// 経由リストの「通過済みを畳む」状態。バスがもう過ぎた区間（今ここ
// より前。今ここが無い便では乗る停留所より前）を「通過済み ○停留所」
// の1行に畳み、タップで広げられるようにする。広げた／畳んだは、その
// 便を見ている間だけ覚える（別の便を開いたら畳んだ状態に戻す）。
// RT更新で updateDetails が再描画しても状態は保たれ、再描画では
// スクロール位置に触らない。
let routeFoldKey = null;
let routeFoldExpanded = false;

// 畳む区間の終端（この位置より前を畳む）。今ここがあればその位置、
// 無ければ乗る停留所の位置。
function routeFoldBoundary(at, boardingPosition) {
  return at >= 0 ? at : boardingPosition;
}

// 畳む対象の件数と、畳み行を出すかどうか。対象が0〜1停しかない時は
// 畳まず、従来どおり全部出す。
function routeFoldPlan(callCount, boundary) {
  const count = Math.max(0, Math.min(boundary, callCount));
  return { count, fold: count >= 2 };
}

function toggleRouteFold() {
  routeFoldExpanded = !routeFoldExpanded;
  updateDetails();
}

function updateDetailDelayMap(delay) {
  $("detail-delay-map").hidden = simpleMode || !Number.isFinite(delay) || delay < 180;
}

function boardingStatus(departure, now, passed) {
  if (departure.predicted >= now) return countdownText(departure.predicted, now);
  return departure.live || passed ? "発車済み" : "定刻経過・現在位置不明";
}

function updateDetails() {
  if (!activeBus) return;
  const calls = data.trips[activeBus.index];
  if (!calls?.length) return;
  renderDetailTrend(activeBus);
  const list = $("route-list");
  list.replaceChildren();
  const live = currentTrip(activeBus);
  // 「乗ってから約○分」の起点は、乗車バス停の予測時刻（遅れ込み）。
  const boardingCall = estimate(activeBus, activeBus.position, false, live);
  updateDetailDelayMap(boardingCall.delay);
  const at = eventPosition(activeBus, live);
  const alightTarget = alightTargetOf(activeBus);
  // 畳みの状態は便ごとに持つ。便が替わったら畳んだ状態から始める。
  const foldKey = busKey(activeBus);
  if (routeFoldKey !== foldKey) {
    routeFoldKey = foldKey;
    routeFoldExpanded = false;
  }
  const foldPlan = routeFoldPlan(calls.length, routeFoldBoundary(at, activeBus.position));
  if (foldPlan.fold) {
    const foldItem = element("li", undefined, "fold-row");
    // aria-pressed は付けない（全体の button[aria-pressed=true] の濃色が
    // 畳み行に効いてしまうため）。開閉状態は aria-expanded で伝える。
    const foldButton = button(`通過済み ${foldPlan.count}停留所`, toggleRouteFold);
    foldButton.setAttribute("aria-expanded", String(routeFoldExpanded));
    foldButton.classList.add("route-fold");
    foldButton.append(element("span", routeFoldExpanded ? "‹" : "›", "fold-chev"));
    foldItem.append(foldButton);
    list.append(foldItem);
  }
  renderCurrentStopSummary();
  for (const [position, [stopIndex]] of calls.entries()) {
    // 畳んでいる間は、畳んだ区間の行自体を出さない（畳み行が代表する）。
    if (foldPlan.fold && !routeFoldExpanded && position < foldPlan.count) continue;
    appendRouteStop(position, stopIndex);
  }
  if (map) {
    vehicleLayer?.remove();
    vehicleLayer = undefined;
    // 車両位置が予測イベントの現在位置と大きくずれている時は、
    // 古い位置なので地図にも出さない。
    const gpsAt = vehicleCallPosition(activeBus, live);
    const { lat, lon } = live.trip?.vehicle ?? {};
    if (Number.isFinite(lat) && Number.isFinite(lon) && gpsAt >= 0
        && (at < 0 || Math.abs(gpsAt - at) <= 3)) {
      vehicleLayer = L.circleMarker([lat, lon], {
        radius: 9, color: "#fff", weight: 2, fillColor: "#b7481d", fillOpacity: 1,
      }).addTo(map).bindTooltip("バス", { permanent: true, direction: "top", offset: [0, -9], className: "stop-label" });
    } else if (at >= 0) {
      // GPS 座標がない時や古い時は、運行イベントから割り出した
      // 現在の停留所の位置に推定として印を出す。
      const stop = data.stops[calls[at][0]];
      if (stop && Number.isFinite(stop.lat) && Number.isFinite(stop.lon)) {
        vehicleLayer = L.circleMarker([stop.lat, stop.lon], {
          radius: 9, color: "#fff", weight: 2, fillColor: "#b7481d", fillOpacity: 0.55,
        }).addTo(map).bindTooltip("バス（推定）", { permanent: true, direction: "top", offset: [0, -9], className: "stop-label" });
      }
    }
    applyRouteSplit(at, calls);
    drawStopMarkers(calls, at, live);
  }
  renderAlightAlarm(live, at);

  function renderCurrentStopSummary() {
    const summary = $("now-summary");
    summary.classList.remove("no-live");
    if (at >= 0 && at < activeBus.position) {
      // 知りたいのは「今どこ」と「あと何停留所」だけ。距離は出さない
      // （あっても行動は変わらない。本人判断 2026-12-21）。
      summary.textContent = `バスは今「${data.stops[calls[at][0]].name}」（あと${activeBus.position - at}停留所）`;
      summary.hidden = false;
    } else if (at === activeBus.position && at >= 0) {
      summary.textContent = "バスは今、乗るバス停にいます";
      summary.hidden = false;
    } else if (at > activeBus.position) {
      summary.textContent = "バスは乗るバス停を通り過ぎました";
      summary.hidden = false;
    } else if (!live.trip && tripEnRouteBySchedule(activeBus)) {
      // この便の運行情報自体が届いていない。黙って時刻表表示にすると
      // 不具合に見えるので、理由を明示する。ただし定刻ではまだ走って
      // いるはずの便だけが対象（出発前・終着後は無言で時刻表表示）。
      summary.textContent = "このバスの運行情報は届いていません。時刻表で表示しています。";
      summary.classList.add("no-live");
      summary.hidden = false;
    } else {
      summary.hidden = true;
    }
  }

  function appendRouteStop(position, stopIndex) {
    const call = estimate(activeBus, position, false, live);
    const boarding = position === activeBus.position;
    const terminus = position === calls.length - 1;
    // 広げた区間の行は、乗車位置より後ろでも「通過済み」として薄く出す。
    const passed = position < activeBus.position || (foldPlan.fold && position < foldPlan.count);
    const classes = [boarding && "boarding", !boarding && passed && "passed",
      position === at && "now"].filter(Boolean).join(" ");
    const item = element("li", undefined, classes || undefined);
    const stopName = data.stops[stopIndex].name;
    // 経由リストの停名はリンクにしない。スクロール中の誤タップで
    // バス停画面へ飛んでしまうのを防ぎ、この画面は「このバスを追う」
    // ことに絞る。停名＋ローマ字をただの文字として出す。
    const nameNode = element("span", undefined, "tl-name");
    nameNode.append(document.createTextNode(stopName));
    const romaji = romajiNode(data.stops[stopIndex]);
    if (romaji) nameNode.append(romaji);
    // 停名とチップは .tl-main にまとめ、チップが多い行ではチップが
    // 停名の下に回り込むようにする（停名だけが潰れないように）。
    const main = element("span", undefined, "tl-main");
    main.append(nameNode);
    item.append(element("time", timeText(call.predicted)), element("span", undefined, "tl-dot"),
      main);
    if (position === at) main.append(element("span", "今ここ", "tl-chip now"));
    if (boarding) {
      main.append(element("span", "ここから乗車", "tl-chip"));
      const departure = estimate(activeBus, position, true, live);
      const status = boardingStatus(departure, Date.now() / 1000, at > position);
      main.append(element("span", status, "tl-chip"));
      if ((call.delay ?? 0) >= 300) main.append(element("span", delayText(call.delay), "tl-chip delay-late"));
    }
    if (terminus) main.append(element("span", "終点", "tl-chip end"));
    // 運賃チップは、降車予定を設定した停留所の行にだけ出す（未設定の
    // 間は出さない）。均一運賃の路線は従来どおりここでは出さない。
    if (position === alightTarget && !fares.flat?.[activeBus.route]) {
      const price = fareTo(activeBus.route, calls[activeBus.position][0], stopIndex);
      if (price) main.append(element("span", `${price}円`, "tl-chip fare"));
    }
    appendAlightControl(item, main, position);
    // 「乗ってから約○分」は降車予定の停留所の行にだけ小さく添える
    // （知りたいのは最終的な到着の目安、という本人判断 2026-12-08）。
    // ほかの行には出さない。降車予定が未設定の間はどの行にも出ない。
    if (position === alightTarget) {
      main.append(element("span", rideTimeLabel(boardingCall.predicted, call.predicted), "tl-ride"));
    }
    list.append(item);
  }

  function appendAlightControl(item, main, position) {
    // 「ここで降りる」と降車予定チップは運行情報が無くても出す
    // （設定は時刻表だけで可能）。通過済みの停留所には出さない。
    // 降車できない停車（乗車専用区間）にはボタンの代わりに注記を出す。
    if (alightSettable(activeBus, position, at) && callAllowsDrop(calls[position])) {
      if (position === alightTarget) {
        item.classList.add("alight-target");
        main.append(element("span", "降車予定", "tl-chip alight"));
      } else {
        const alightButton = element("button", "ここで降りる", "tl-alight");
        alightButton.type = "button";
        alightButton.addEventListener("click", () => setAlightAlarm(position));
        main.append(alightButton);
      }
    } else if (position > activeBus.position && (at < 0 || position > at)
        && !callAllowsDrop(calls[position])) {
      main.append(element("span", "降車できません", "tl-chip nodrop"));
    }
  }
}

// 運賃（全区間均一）は、均一が確認できた路線だけ fares-index.json の flat に入っている。
// 区間制の路線は乗降停留所で金額が変わるため、路線単位では出さない。
function renderDetailFare(bus) {
  const detailFare = $("detail-fare");
  // 運賃データの遅延読み込み中・失敗時は、その旨だけを短く出す。
  if (faresState === "loading") {
    detailFare.hidden = false;
    detailFare.textContent = "運賃を読み込んでいます…";
    return;
  }
  if (faresState === "failed") {
    detailFare.hidden = false;
    detailFare.textContent = "運賃を取得できませんでした。";
    return;
  }
  detailFare.hidden = !fares.flat?.[bus.route];
  if (fares.flat?.[bus.route]) detailFare.textContent = `運賃 ${fares.flat[bus.route]}円（全区間均一）`;
}

// 区間運賃：乗車バス停から降車バス停までの金額を 乗車ゾーン別の表から引く。
// 路線固有の上書き（over）があれば優先し、無ければ全路線共通の base を使う。
// over の 0 は「この路線では金額が確定できない」マスク。確定しない時は
// undefined を返し、画面には何も出さない（推測で出さない）。
function fareTo(route, originStop, destStop) {
  if (!fares.zones) return undefined;
  const originZone = fares.zones[originStop];
  const destinationZone = fares.zones[destStop];
  if (originZone === undefined || destinationZone === undefined || originZone < 0 || destinationZone < 0) return undefined;
  const bucket = fares.buckets.get(originZone % fares.bucketCount);
  if (!bucket) {
    void ensureFareBucketForStop(originStop);
    return undefined;
  }
  const routeOverrides = bucket.over?.[route]?.[originZone];
  if (routeOverrides && destinationZone in routeOverrides) {
    return routeOverrides[destinationZone] > 0 ? routeOverrides[destinationZone] : undefined;
  }
  return bucket.base[originZone]?.[destinationZone];
}

// 降車アラーム。降りるバス停を設定すると、バスがその2つ手前に来た
// 時点で一度だけ、バナー表示＋振動＋（許可があれば）通知で知らせる。
// 現在位置の判定は予測イベント由来の eventPosition を使い、GPS は
// 使わない。RT更新のたびに updateDetails から renderAlightAlarm が
// 呼ばれて判定する。詳細画面を離れる（別のバス停・別の便を開く）と
// selectStop / showBus で解除される。
function setAlightAlarm(target) {
  if (!activeBus) return;
  alightAlarm = { key: busKey(activeBus), target, fired: false, arrived: false };
  if ("Notification" in window && Notification.permission === "default") {
    try { Notification.requestPermission(); } catch {}
  }
  updateDetails();
}

function fireAlightAlarm(title, body) {
  navigator.vibrate?.([300, 100, 300]);
  if ("Notification" in window && Notification.permission === "granted") {
    try { new Notification(title, { body }); } catch {}
  }
}

function renderAlightAlarm(live, at) {
  const row = $("alight-row");
  const banner = $("alight-banner");
  row.replaceChildren();
  banner.hidden = true;
  $("alight-set-icon")?.remove();
  if (!activeBus) {
    row.hidden = true;
    hideTomarimasu();
    return;
  }
  const calls = data.trips[activeBus.index];
  const alarm = alightAlarm && alightAlarm.key === busKey(activeBus) ? alightAlarm : null;
  if (!alarm) {
    hideTomarimasu();
    row.hidden = false;
    // 設定は時刻表だけでできるので、運行情報が取れていない便でも
    // 設定ボタンは出す（知らせる判定は位置が分かった時にだけ行う）。
    // 設定の入口は見出し横の旗アイコン（☆・共有と同じアイコンの流儀。
    // 発車画面の接近通知ベルとは別機能で、入口はここ1つだけ）。
    // 押した時の動きは従来の文字ボタンと完全に同じ。
    // 終点は通常降車できるが、データ上で降車不可なら入口自体を出さない。
    if (callAllowsDrop(calls[calls.length - 1])) {
      const setButton = element("button", "");
      setButton.type = "button";
      setButton.id = "alight-set-icon";
      setButton.classList.add("icon-btn", "alight-icon");
      setButton.setAttribute("aria-label", "降りるバス停で知らせる（終点）");
      setButton.innerHTML = '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 21V4"/><path d="M5 4h13l-2.6 4L18 12H5"/></svg>';
      setButton.addEventListener("click", () => setAlightAlarm(calls.length - 1));
      $("detail-icons")?.append(setButton);
    }
    return;
  }
  const targetName = data.stops[calls[alarm.target][0]].name;
  const remaining = at >= 0 ? alarm.target - at : null;
  if (remaining !== null && remaining <= 0 && !alarm.arrived) {
    alarm.arrived = true;
    if (!alarm.fired) {
      alarm.fired = true;
      fireAlightAlarm("降りるバス停に着きました", `「${targetName}」です`);
    }
  } else if (remaining !== null && remaining <= 2 && !alarm.fired) {
    alarm.fired = true;
    fireAlightAlarm("まもなく降りるバス停です", `あと${remaining}停留所で「${targetName}」に着きます`);
  }
  const cancelButton = element("button", "解除する");
  cancelButton.type = "button";
  cancelButton.addEventListener("click", () => {
    clearAlightAlarm();
    updateDetails();
  });
  row.hidden = false;
  if (alarm.arrived) {
    banner.textContent = `「${targetName}」に着きました`;
    banner.hidden = false;
    row.append(element("span", `「${targetName}」で降りる設定でした。`), cancelButton);
  } else if (alarm.fired) {
    banner.textContent = remaining === null
      ? `まもなく「${targetName}」です`
      : `まもなく「${targetName}」です（あと${remaining}停留所）`;
    banner.hidden = false;
    row.append(element("span", `「${targetName}」で降ります。`), cancelButton);
  } else {
    // 設定中の文言に「あと○停留所」は付けない（経由リストと到着時刻で
    // 分かり、重なるため。本人判断 2026-12-08）。
    row.append(element("span", remaining === null
      ? `「${targetName}」で降りる設定中です。バスの位置が分かり次第、2つ手前で知らせます。`
      : `「${targetName}」で降りる設定中です。`), cancelButton);
  }
  renderTomarimasu(remaining);
}

// とまりますボタン。降車アラームで目標を設定した時だけ、アラーム
// 表示の下に通常の小さいボタンを出す（以前は実物の降車ボタン風の
// 大きなパネルだったが、本人の「大きなボタンが邪魔」で置き換えた。
// 2026-12-08）。役割は「光る・鳴る・震える」だけに絞り、上の降車
// アラーム本体の判定・バナー・通知には一切触らない。
// 点灯条件は2つ：(a) バスが目標のあと1停留所まで来た時（renderAlightAlarm
// が算出した remaining が 1 以下）、(b) ユーザーがボタンをタップした時
// （気分だけ。約2.6秒で待機に戻る）。
let tomarimasuCtx = null;         // WebAudio の AudioContext（操作起点でのみ作る）
let tomarimasuLit = false;        // いま点灯しているか（点灯した瞬間だけ音と振動を出す）
let tomarimasuRemaining;          // 直近の残り停留所数（undefined = 目標未設定）
let tomarimasuManualUntil = 0;    // タップ点灯が有効な期限（epoch ms）
let tomarimasuTimer = null;

// AudioContext はユーザー操作の流れでないと作れない／再開できない
// ブラウザがあるので、画面のどこかを触ったタイミングで用意しておく。
// これにより「ここで降りる」を押した時点で context が用意され、
// あと1停留所での自動点灯でも鳴らせる可能性が上がる。失敗しても
// 例外にせず、音なしで光と振動だけにする。
function ensureTomarimasuAudio() {
  try {
    if (!tomarimasuCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) tomarimasuCtx = new AC();
    }
    if (tomarimasuCtx?.state === "suspended") void tomarimasuCtx.resume();
  } catch {}
}
document.addEventListener("pointerdown", ensureTomarimasuAudio, { passive: true });

// ピンポーンの2音を WebAudio で合成する（音声ファイル不要）。
// context が無い・再開できていない環境では黙って何もしない。
function playTomarimasuChime() {
  if (!tomarimasuCtx || tomarimasuCtx.state !== "running") return;
  try {
    const ctx = tomarimasuCtx;
    const t0 = ctx.currentTime;
    [[1318.5, 0], [1046.5, 0.22]].forEach(([freq, offset]) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, t0 + offset);
      gain.gain.linearRampToValueAtTime(0.22, t0 + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + offset + 0.5);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0 + offset);
      osc.stop(t0 + offset + 0.55);
    });
  } catch {}
}

function buildTomarimasuButton() {
  const button = element("button", undefined, "tomarimasu");
  button.type = "button";
  button.setAttribute("aria-label", "とまりますボタン（押すと光って鳴ります）");
  button.append(element("span", "とまります", "tomarimasu-window"));
  button.addEventListener("click", () => {
    ensureTomarimasuAudio();
    tomarimasuManualUntil = Date.now() + 2600;
    syncTomarimasu();
    clearTimeout(tomarimasuTimer);
    tomarimasuTimer = setTimeout(syncTomarimasu, 2700);
  });
  return button;
}

function hideTomarimasu() {
  tomarimasuRemaining = undefined;
  tomarimasuLit = false;
  const slot = $("tomarimasu-slot");
  slot.hidden = true;
  slot.firstChild?.classList.remove("lit");
}

// renderAlightAlarm から、目標設定中だけ呼ばれる。remaining は
// あと何停留所か（位置が分からない時は null）。
function renderTomarimasu(remaining) {
  tomarimasuRemaining = remaining;
  const slot = $("tomarimasu-slot");
  if (!slot.firstChild) slot.append(buildTomarimasuButton());
  slot.hidden = false;
  syncTomarimasu();
}

function syncTomarimasu() {
  const button = $("tomarimasu-slot").firstChild;
  if (!button) return;
  const auto = typeof tomarimasuRemaining === "number" && tomarimasuRemaining <= 1;
  const lit = auto || Date.now() < tomarimasuManualUntil;
  if (lit === tomarimasuLit) return;
  tomarimasuLit = lit;
  button.classList.toggle("lit", lit);
  if (lit) {
    playTomarimasuChime();
    try { navigator.vibrate?.(200); } catch {}
  }
}

// 詳細を開いた時だけ、経由リストを「今ここ」の行（無ければ
// 「ここから乗車」の行）まで寄せる。停留所の多い便では対象が画面の
// ずっと下にあるため。updateDetails の再描画（RT更新・降車設定など）
// からは呼ばない：読んでいる途中でスクロールを引っ張らないため。
// 寄せ位置は CSS 側の scroll-margin-top（#route-list li）が決める
// （追従する帯の下に、対象の少し上も見える位置）。
function scrollRouteListToCurrent() {
  const list = $("route-list");
  const target = list.querySelector("li.now") ?? list.querySelector("li.boarding");
  target?.scrollIntoView({ block: "start" });
}

const showBusGuard = makeGenerationGuard();

async function showBus(bus) {
  const gen = showBusGuard.next();
  const target = selection;
  const pending = ensureTripsFor([bus.index]);
  if (pending && !await pending) return;
  if (!showBusGuard.isCurrent(gen) || selection !== target) return;
  activeBus = bus;
  clearAlightAlarm();
  renderDepartures();
  routeRequest?.abort();
  const request = new AbortController();
  routeRequest = request;
  const details = $("details");
  details.hidden = false;
  // 行き方案内から開いた詳細だけ「行き方に戻る」を出す。通常の導線
  // （発車一覧・かんたんモード）では従来どおり出さない。戻り先の
  // 状態は route.js 側で持つ。
  itineraryReturn = takeItineraryReturn();
  const backRow = $("detail-back-row");
  if (backRow) backRow.hidden = !itineraryReturn;
  const [detailRouteName, ...detailVia] = String(data.routes[bus.route]).split("：");
  $("detail-title").textContent = `${detailVia.length ? `${detailRouteName} ／ ` : ""}${data.heads[bus.head]}行きの経由バス停`;
  $("detail-title").focus();
  // 運賃データは詳細画面を開いたこの時点で初めて読み始める。
  void ensureFareIndex();
  const recordButton = $("detail-record");
  recordButton.hidden = simpleMode;
  recordButton.onclick = () => openDelayRecord(null, bus);
  renderDetailFare(bus);
  renderDetailTrend(bus);
  $("detail-status").hidden = true;
  mapBusIndex = null;
  $("map").hidden = true;
  // 雨雲レーダーも一緒に片付ける（前の便の重ねを残さない）。
  clearDetailRainRadar();
  $("map-toggle").setAttribute("aria-label", "地図を見る");
  $("map-toggle").setAttribute("aria-expanded", "false");
  removeRoute();
  vehicleLayer?.remove();
  vehicleLayer = undefined;
  updateDetails();
  // 開いた時だけ経由リストを現在位置まで寄せる（再描画では寄せない）。
  scrollRouteListToCurrent();
  refreshRealtime();
}


// 乗車位置を時刻でも照合し、循環路線で乗る前の停車を含めない。
function recordDepartures(schedule, ids, day, runs) {
  const departures = [];
  for (const id of ids) {
    for (const [group, rows] of Object.entries(schedule.times[id] ?? {})) {
      if (!runs(schedule.groups[group], day)) continue;
      for (const [minutes, , , index] of rows) {
        const calls = schedule.trips[index];
        const start = calls.findIndex(([stop, time]) => schedule.stops[stop].id === id && time === minutes);
        if (start >= 0 && start < calls.length - 1) {
          departures.push({ minutes, index, stops: calls.slice(start).map(([stop]) => schedule.stops[stop]) });
        }
      }
    }
  }
  return departures;
}

// 乗車位置と同名の停留所も、乗車後に再び通る場合は降車候補になる。
function recordDestinationIndex(departure, destination) {
  return departure.stops.findIndex((stop, position) => position > 0 && stop.name === destination);
}

function recordSegments(departures, destination, minutes, tripKeys) {
  const segments = new Map();
  for (const departure of departures) {
    if (Math.abs(departure.minutes - minutes) > 30) continue;
    const destinationIndex = recordDestinationIndex(departure, destination);
    if (destinationIndex < 0) continue;
    for (const [tripId] of tripKeys[departure.index] ?? []) {
      const stopIds = segments.get(tripId) ?? new Set();
      for (const stop of departure.stops.slice(0, destinationIndex + 1)) stopIds.add(stop.id);
      segments.set(tripId, stopIds);
    }
  }
  return segments;
}

function recordMaximum(segments, rows) {
  let max = null;
  for (const row of rows) {
    if (segments.get(row.tripId)?.has(row.stopId)) {
      max = Math.max(max ?? 0, row.maxDelaySec);
    }
  }
  return max;
}

function recordMinutes(seconds) {
  return Math.round(seconds / 60);
}

async function fetchRecordMaximum(date, segments) {
  const ids = [...segments.keys()];
  let max = null;
  for (let i = 0; i < ids.length; i += 50) {
    const query = new URLSearchParams({ date, trips: ids.slice(i, i + 50).join(",") });
    const response = await fetch("/api/delay-record?" + query);
    if (!response.ok) throw new Error("記録の取得に失敗");
    const result = await response.json();
    if (result.date !== date || !Array.isArray(result.rows)) throw new Error("記録の形式が不正");
    const value = recordMaximum(segments, result.rows);
    if (value !== null) max = Math.max(max ?? 0, value);
  }
  return max;
}

let lastRecordImage = null;
let recordImageFont;

async function recordImageLoadFont() {
  try {
    const face = new FontFace("YomogiRecord", "url(/fonts/yomogi-subset.woff2)");
    document.fonts.add(await face.load());
  } catch {
    // 読み込めない環境では sans-serif で描く。
  }
}

function recordImagePaper(ctx) {
  ctx.fillStyle = "#f7f4ec";
  ctx.fillRect(0, 0, 1240, 840);
  // 濃淡のあるにじみに、細かな紙の粒を重ねる。
  for (let i = 0; i < 1800; i++) {
    const x = Math.random() * 1240, y = Math.random() * 840;
    const r = 5 + Math.random() * 29;
    const stain = ctx.createRadialGradient(x, y, 0, x, y, r);
    stain.addColorStop(0, "rgba(90,90,90,.025)");
    stain.addColorStop(1, "rgba(90,90,90,0)");
    ctx.fillStyle = stain;
    ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  ctx.fillStyle = "rgba(70,70,70,.08)";
  for (let i = 0; i < 50000; i++) {
    ctx.fillRect(Math.random() * 1240, Math.random() * 840, Math.random() * 1.5, 0.8);
  }
  for (const [margin, width] of [[41, 3], [55, 1.5]]) {
    ctx.lineWidth = width;
    ctx.strokeStyle = "#3f3f3f";
    ctx.strokeRect(margin, margin, 1240 - margin * 2, 840 - margin * 2);
    ctx.strokeStyle = "rgba(63,63,63,.28)";
    ctx.strokeRect(margin + 1, margin - 1, 1240 - margin * 2, 840 - margin * 2);
  }
}

function recordImageCanvas({ date, from, to, time, seconds }, bear) {
  const canvas = document.createElement("canvas");
  canvas.width = 2480;
  canvas.height = 1680;
  const ctx = canvas.getContext("2d");
  ctx.scale(2, 2);
  recordImagePaper(ctx);
  ctx.textBaseline = "middle";
  function font(size, bold) {
    ctx.font = (bold ? "bold " : "") + size + "px YomogiRecord, sans-serif";
  }
  function line(text, x, y, size, width = 800, bold = false) {
    font(size, bold);
    ctx.fillText(text, x, y, width);
  }

  ctx.textAlign = "center";
  ctx.fillStyle = "#333";
  Array.from("遅れの記録").forEach((ch, i) => line(ch, 620 + (i - 2) * 77, 165, 58, 80, true));
  ctx.fillStyle = "#666";
  line("くまもとバスどこ？ の観測にもとづく記録", 620, 220, 21);
  ctx.textAlign = "left";
  ctx.fillStyle = "#333";
  line("日　付", 135, 295, 26);
  line("区　間", 135, 360, 26);
  line("定　刻", 135, 420, 26);
  line("観測された", 135, 485, 26);
  line("最大の遅れ", 135, 530, 26);
  const year = Number(date.slice(0, 4)), month = Number(date.slice(4, 6)), day = Number(date.slice(6));
  const weekday = "日月火水木金土"[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  line(`${year}年${month}月${day}日（${weekday}）`, 350, 295, 27);
  const route = from + " → " + to;
  let size = 32;
  font(size, true);
  while (size > 24 && ctx.measureText(route).width > 530) font(--size, true);
  ctx.fillText(route, 350, 350, 530);
  const [hour, minute] = time.split(":");
  line(`${hour}時${minute}分 発`, 350, 420, 27, 210);
  line("右の印のとおり", 350, 485, 26, 204);

  ctx.fillStyle = "#666";
  line("この記録は、バスの位置情報をもとに観測された遅れを", 135, 590, 17, 425);
  line("まとめたものです。バス会社が発行する遅延証明書ではありません。", 135, 620, 17, 560);
  ctx.fillStyle = "#333";
  line("発行　くまもとバスどこ？", 135, 710, 22);
  line("norukuma.com", 135, 745, 20);
  // 素材の上下の余白を除き、のるくまの足元を発行欄に合わせる。
  if (bear) ctx.drawImage(bear, 90, 220, 340, 570, 945, 415, 185, 310);

  // 長い区間名が印の右上まで延びる場合は、印を少し下げる。
  font(size, true);
  ctx.translate(745, ctx.measureText(route).width > 360 ? 495 : 475);
  ctx.rotate(-8 * Math.PI / 180);
  ctx.beginPath();
  ctx.moveTo(-158, -105);
  ctx.arcTo(170, -105, 170, 105, 12);
  ctx.arcTo(170, 105, -170, 105, 12);
  ctx.arcTo(-170, 105, -170, -105, 12);
  ctx.arcTo(-170, -105, 170, -105, 12);
  ctx.closePath();
  ctx.fillStyle = "#f7f4ec";
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = ctx.fillStyle = "#444";
  ctx.stroke();
  ctx.textAlign = "center";
  line("最大の遅れ", 0, -48, 42);
  line(`約${recordMinutes(seconds)}分`, 0, 34, 76, 310, true);
  return canvas;
}

async function recordImageSave(record) {
  const bear = new Promise(resolve => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = "/record-norukuma.webp";
  });
  const [image] = await Promise.all([bear, recordImageFont]);
  const canvas = recordImageCanvas(record, image);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("PNG の生成に失敗");
  if (record !== lastRecordImage) return;
  const name = "delay-record.png";
  try {
    if (navigator.canShare) {
      const files = [new File([blob], name, { type: blob.type })];
      if (navigator.canShare({ files })) {
        await navigator.share({ files });
        return;
      }
    }
  } catch (error) {
    if (error.name === "AbortError") return;
    // ファイル共有に失敗した場合はダウンロードを試す。
  }
  const link = document.createElement("a");
  if (!("download" in link)) throw new Error("ダウンロード非対応");
  const url = URL.createObjectURL(blob);
  try {
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
}

function renderRecordSheet(date, from, to, time, seconds) {
  const sheet = $("record-sheet");
  const issued = new Date().toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });
  const day = Number(date.slice(4, 6)) + "月" + Number(date.slice(6)) + "日";
  sheet.replaceChildren(
    element("h2", "遅れの記録"),
    element("p", `${day}、${from}（バス停）から${to}（バス停）の区間では、定刻${time}ごろの時間帯に、最大で約${recordMinutes(seconds)}分の遅れが観測されました。`),
    element("p", "観測方法　『くまもとバスどこ？』が公開リアルタイム情報を5分ごとに独自に記録"),
    element("p", "発行日時　" + issued + "（日本時間）"),
    element("p", "バス会社の遅延証明書ではありません。提出先によっては受け付けられません。", "record-note")
  );
  sheet.hidden = false;
  lastRecordImage = { date, from, to, time, seconds };
  if (!recordImageFont) recordImageFont = recordImageLoadFont();
  $("record-print").hidden = $("record-image").hidden = false;
}

const recordGuard = makeGenerationGuard();

async function openDelayRecord(ids, bus) {
  if (simpleMode) return;
  const date = $("record-day");
  const to = $("record-to");
  const time = $("record-time");
  const run = $("record-run");
  const status = $("record-status");
  let from;
  let departures = [];

  function reset() {
    $("record-sheet").hidden = $("record-print").hidden = $("record-image").hidden = true;
    lastRecordImage = null;
    status.textContent = "";
    run.disabled = !time.value;
    return recordGuard.next();
  }

  const hour = $("record-hour");
  const query = $("record-query");
  const results = $("record-results");
  const readings = new Map();
  const hours = new Map();

  function updateMinutes(initial) {
    time.replaceChildren();
    for (const minute of hours.get(hour.value) || []) {
      time.add(new Option(String(minute % 60).padStart(2, "0") + "分", String(minute)));
    }
    if (initial != null) time.value = String(initial);
    time.disabled = !time.value;
    reset();
  }

  function updateTimes(initial) {
    const minutes = new Set();
    for (const departure of departures) {
      if (recordDestinationIndex(departure, to.value) >= 0) minutes.add(departure.minutes);
    }
    hours.clear();
    hour.replaceChildren();
    for (const minute of [...minutes].sort((a, b) => a - b)) {
      const key = String(Math.floor(minute / 60));
      if (!hours.has(key)) {
        hours.set(key, []);
        hour.add(new Option(key + "時", key));
      }
      hours.get(key).push(minute);
    }
    hour.disabled = !hours.size;
    if (minutes.has(initial)) hour.value = String(Math.floor(initial / 60));
    updateMinutes(minutes.has(initial) ? initial : undefined);
    if (!departures.length) status.textContent = "この日に運行する直通便がありません。";
  }

  function chooseStop(name, minutes) {
    results.replaceChildren();
    query.value = to.value = name;
    updateTimes(minutes);
  }

  function search() {
    to.value = "";
    updateTimes();
    results.replaceChildren();
    if (!query.value.trim()) return;
    const { matches, more } = searchMyRouteStops(query.value, readings);
    for (const { name } of matches) {
      const yomi = readings.get(name);
      listItem(results, button(yomi ? name + "（" + yomi + "）" : name, () => chooseStop(name)));
    }
    if (!matches.length) status.textContent = "バス停が見つかりません。";
    if (more) status.textContent = "さらに文字を入れて絞り込めます。";
  }

  function updateDay(destination, minutes) {
    departures = recordDepartures(data, ids, serviceDayFromKey(date.value), runsOn);
    readings.clear();
    for (const departure of departures) {
      for (const stop of departure.stops.slice(1)) {
        if (!readings.get(stop.name)) readings.set(stop.name, stop.yomi);
      }
    }
    chooseStop(readings.has(destination) ? destination : "", minutes);
  }

  openBottomView("delay-record-view", "bottom-home", "delay-record-title");
  $("record-from").textContent = "";
  $("record-back").onclick = () => {
    showHomeView({ keepNearby: true });
    window.scrollTo({ top: homeScrollTop });
  };
  $("record-print").onclick = () => window.print();
  const imageButton = $("record-image");
  imageButton.onclick = async () => {
    const record = lastRecordImage;
    if (!record) return;
    imageButton.disabled = true;
    status.textContent = "";
    try {
      await recordImageSave(record);
    } catch {
      if (record === lastRecordImage) status.textContent = "画像を保存できませんでした";
    } finally {
      imageButton.disabled = false;
    }
  };
  date.replaceChildren();
  date.disabled = true;
  query.value = to.value = "";
  results.replaceChildren();
  query.disabled = $("record-search").disabled = hour.disabled = time.disabled = true;
  hour.replaceChildren();
  time.replaceChildren();
  const token = reset();
  status.textContent = "時刻表を読み込んでいます…";
  try {
    if (bus) ids = targetStopIds({ stopId: bus.stopId });
    from = stopsById.get(bus ? bus.stopId : ids[0]).name;
    const today = Math.floor((Date.now() / 1000 + jst) / daySeconds) * daySeconds - jst;
    const calls = bus && data.trips[bus.index];
    const target = bus ? alightTargetOf(bus) : -1;
    const preferredDestination = bus && data.stops[calls[target > bus.position ? target : calls.length - 1][0]].name;
    for (let i = 0; i <= 30; i++) {
      const { key } = serviceDay(today - i * daySeconds);
      date.add(new Option(key.slice(0, 4) + "/" + key.slice(4, 6) + "/" + key.slice(6), key));
      if (bus && key === bus.day.key) date.value = key;
    }
    $("record-from").textContent = from;
    const pending = ensureStopDepartures(ids);
    if (pending && !await pending) throw new Error("時刻表の取得に失敗");
    if (!recordGuard.isCurrent(token)) return;
    if (bus && date.value === bus.day.key) {
      updateDay(preferredDestination, calls[bus.position][1]);
    } else {
      updateDay();
      if (bus) status.textContent = "この便の日付は対象外です。日付と区間を選んでください。";
    }
  } catch {
    if (recordGuard.isCurrent(token)) status.textContent = "時刻表を読み込めませんでした。";
    return;
  }
  date.disabled = false;
  date.onchange = () => updateDay(to.value);
  query.disabled = $("record-search").disabled = false;
  query.oninput = $("record-search").onclick = search;
  hour.onchange = () => updateMinutes();
  time.onchange = reset;
  run.onclick = async () => {
    const request = reset();
    run.disabled = true;
    status.textContent = "記録を調べています…";
    try {
      if (!await ensureTripMap()) throw new Error("便の照合に失敗");
      if (!recordGuard.isCurrent(request)) return;
      const segments = recordSegments(departures, to.value, Number(time.value), tripMap);
      const seconds = await fetchRecordMaximum(date.value, segments);
      if (!recordGuard.isCurrent(request)) return;
      status.textContent = seconds === null ? "記録がありません" : "";
      if (seconds !== null) renderRecordSheet(date.value, from, to.value, hour.value + ":" + String(Number(time.value) % 60).padStart(2, "0"), seconds);
    } catch {
      if (recordGuard.isCurrent(request)) status.textContent = "記録を取得できませんでした。再度お試しください。";
    } finally {
      if (recordGuard.isCurrent(request)) run.disabled = false;
    }
  };
}
