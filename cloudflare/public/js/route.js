"use strict";
// 「行き先から探す」の状態。目的地は地名検索で選んだ場所の最寄り
// バス停群、出発地は現在地（GPS）が初期値で、バス停名でも変更できる。
let routeDestination = null;
let routeOrigin = null;

function setRouteOrigin(origin) {
  routeOrigin = origin;
  $("route-origin-label").textContent = origin.geo
    ? `出発：現在地（${origin.name}から・約${origin.distance}m）`
    : `出発：${origin.name}から${origin.note ? `（${origin.note}）` : ""}`;
  renderRouteResults();
}

function routeOriginFallback(message) {
  $("route-origin-label").textContent = "出発地が決まっていません。";
  const status = $("route-origin-status");
  // 出発地が決まらないのは失敗なので、帯状に目立たせる。
  showStatusError(status, message);
  $("route-origin-form").hidden = false;
}

let routeGeoRequest = 0;

function setRouteOriginFromGeo() {
  const request = ++routeGeoRequest;
  const destination = routeDestination;
  const origin = routeOrigin;
  const isCurrent = () =>
    request === routeGeoRequest && destination === routeDestination && origin === routeOrigin;
  if (!navigator.geolocation) {
    routeOriginFallback("この端末では現在地を使えません。バス停名で出発地を選んでください。");
    return;
  }
  $("route-origin-label").textContent = "現在地から最寄りのバス停を探しています…";
  navigator.geolocation.getCurrentPosition(position => {
    if (!isCurrent()) return;
    const { latitude, longitude, accuracy } = position.coords;
    const nearest = data.stops.filter(stop => Number.isFinite(stop.lat) && Number.isFinite(stop.lon))
      .map(stop => ({ stop, distance: distanceMeters(latitude, longitude, stop) }))
      .sort((a, b) => a.distance - b.distance);
    const first = nearest[0];
    if (!first) {
      routeOriginFallback("近くのバス停が見つかりませんでした。バス停名で出発地を選んでください。");
      return;
    }
    // 最寄り1か所で行き方が見つからない時に使う予備の出発バス停
    // （同名を除いた徒歩圏内の候補、最大3件）。
    const alternates = [];
    const seenNames = new Set([first.stop.name]);
    for (const { stop, distance } of nearest) {
      if (distance > 500 || alternates.length >= 3) break;
      if (seenNames.has(stop.name)) continue;
      seenNames.add(stop.name);
      alternates.push({ name: stop.name, distance });
    }
    $("route-origin-status").hidden = true;
    setRouteOrigin({ name: first.stop.name, geo: true, lat: latitude, lon: longitude, accuracy, distance: Math.round(first.distance), alternates });
  }, () => {
    if (!isCurrent()) return;
    routeOriginFallback("現在地を取得できませんでした。位置情報の許可を確認するか、バス停名で出発地を選んでください。");
  }, { timeout: 10000, maximumAge: 60000 });
}

$("route-geo-button").addEventListener("click", () => setRouteOriginFromGeo());

$("route-origin-change").addEventListener("click", () => {
  const form = $("route-origin-form");
  form.hidden = !form.hidden;
  if (!form.hidden) {
    $("route-origin-query").focus();
    form.querySelector(".bar").scrollIntoView({ block: "nearest" });
  }
});

$("route-origin-form").addEventListener("submit", event => {
  event.preventDefault();
  const results = $("route-origin-results");
  results.replaceChildren();
  const text = normalize($("route-origin-query").value);
  if (!text) return;
  const matches = stopSearch.filter(({ search }) => search.includes(text));
  const unique = [...new Map(matches.map(({ stop }) => [stop.name, stop])).values()];
  for (const stop of unique.slice(0, 10)) {
    listItem(results, button(stop.name, () => {
      results.replaceChildren();
      $("route-origin-form").hidden = true;
      setRouteOrigin({ name: stop.name });
    }));
  }
  if (!unique.length) {
    listItem(results, "該当するバス停が見つかりませんでした。").classList.add("status-error");
    listItem(results, element("span", "バス停名の一部や、読み（ひらがな）でも探せます。", "muted"));
  }
});

function routeLineLabel(route, head) {
  const rawRoute = String(data.routes[route]);
  const [routeName, ...viaParts] = rawRoute.split("：");
  const chainOnly = !viaParts.join("：") && rawRoute.includes("→");
  return chainOnly ? `${data.heads[head]}行き` : `${routeName} ／ ${data.heads[head]}行き`;
}

// 所要時間の文言：60分未満は「約○分」、60分以上は時間に繰り上げる
// （60分ちょうどは「約1時間」、152分は「約2時間32分」）。
function durationText(minutes) {
  const total = Math.max(1, Math.round(minutes));
  if (total < 60) return `約${total}分`;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest === 0 ? `約${hours}時間` : `約${hours}時間${rest}分`;
}

// 旅程カード（直通）：発バス停・時刻・路線 → 着バス停・時刻・所要時間。
function directCard(candidate, now) {
  const card = element("article", undefined, "bus");
  const departureRow = element("div", undefined, "itin-row");
  departureRow.append(
    element("time", `${dayPrefixOf(candidate.dep, now)}${timeText(candidate.dep)}`),
    element("span", `${candidate.originName} 発`, "itin-stop"));
  card.append(departureRow, candidate.hasTram ? tramRouteLine(candidate.ride1)
    : element("p", routeLineLabel(candidate.route, candidate.head), "line"));
  if (candidate.walkOriginMinutes) {
    card.append(element("p",
      `出発の${candidate.originName}は、${candidate.walkOriginName ?? "現在地"}から徒歩 約${candidate.walkOriginMinutes}分です。`, "itin-walk"));
  }
  const arrivalRow = element("div", undefined, "itin-row");
  arrivalRow.append(
    element("time", `${dayPrefixOf(candidate.arr, now)}${timeText(candidate.arr)}`),
    element("span", `${candidate.arrStopName} 着`, "itin-stop"),
    element("span", `所要 ${durationText((candidate.arr - candidate.dep) / 60 + (candidate.walkDestMinutes ?? 0))}`, "itin-total"));
  card.append(arrivalRow);
  if (candidate.walkDestMinutes) {
    card.append(element("p",
      `${candidate.arrStopName}から行き先まで徒歩 約${candidate.walkDestMinutes}分です。`, "itin-walk"));
  }
  if (candidate.hasTram) addTramTags(card);
  return clickableCard(card,
    () => showItinerary("direct", candidate),
    `${candidate.originName} ${timeText(candidate.dep)}発、${candidate.arrStopName} ${timeText(candidate.arr)}着の直通便の行き方`);
}

function transferTimeText({ wait, transferWalkMinutes }) {
  const minutes = Math.floor(wait / 60);
  const walk = transferWalkMinutes ?? 0;
  return `乗換${minutes}分（徒歩${walk}分、余裕${Math.max(0, minutes - walk)}分）`;
}

// 旅程カード（乗り換え1回）：1本目 → 乗り換えバス停と待ち時間 →
// 2本目 → 到着バス停・時刻・所要時間を縦に並べる。
function transferCard(t, now) {
  const card = element("article", undefined, "bus");
  const departureRow = element("div", undefined, "itin-row");
  departureRow.append(
    element("time", `${dayPrefixOf(t.dep1, now)}${timeText(t.dep1)}`),
    element("span", `${t.originName} 発`, "itin-stop"),
    element("span", "乗り換え1回", "itin-tag"));
  card.append(departureRow,
    t.hasTram ? tramRouteLine(t.ride1) : element("p", routeLineLabel(t.route1, t.head1), "line"));
  if (Number.isFinite(t.arrTransfer)) {
    const transferArrivalRow = element("div", undefined, "itin-row");
    transferArrivalRow.append(
      element("time", `${dayPrefixOf(t.arrTransfer, now)}${timeText(t.arrTransfer)}`),
      element("span", `${t.transferName} 着${t.transferPfFrom ? `（${t.transferPfFrom}のりば）` : ""}`, "itin-stop"));
    card.append(transferArrivalRow);
  }
  const transferLabel = t.transferBoardName && t.transferBoardName !== t.transferName
    ? `${t.transferName} → ${t.transferBoardName}` : t.transferName;
  card.append(element("p", `↓ ${transferLabel} ${transferTimeText(t)}`, "itin-change"));
  // 実質の余裕（待ち − のりば間の徒歩）が3分以下なら注意を目立たせる。
  const caution = transferCautionText(t.wait, t.transferWalkMinutes, true);
  if (caution) card.append(element("p", caution, "itin-caution"));
  if (t.walkOriginMinutes) {
    card.append(element("p",
      `出発の${t.originName}は、${t.walkOriginName ?? "現在地"}から徒歩 約${t.walkOriginMinutes}分です。`, "itin-walk"));
  }
  const boardingRow = element("div", undefined, "itin-row");
  boardingRow.append(
    element("time", `${dayPrefixOf(t.dep2, now)}${timeText(t.dep2)}`),
    element("span", `${t.transferBoardName ?? t.transferName} 発${t.transferPfTo ? `（${t.transferPfTo}のりば）` : ""}`, "itin-stop"));
  card.append(boardingRow, t.hasTram ? tramRouteLine(t.ride2)
    : element("p", routeLineLabel(t.route2, t.head2), "line"));
  const arrivalRow = element("div", undefined, "itin-row");
  arrivalRow.append(
    element("time", `${dayPrefixOf(t.destArrival, now)}${timeText(t.destArrival)}`),
    element("span", `${t.arrStopName} 着`, "itin-stop"),
    element("span", `所要 ${durationText((t.destArrival - t.dep1) / 60 + (t.walkDestMinutes ?? 0))}`, "itin-total"));
  card.append(arrivalRow);
  if (t.walkDestMinutes) {
    card.append(element("p",
      `${t.arrStopName}から行き先まで徒歩 約${t.walkDestMinutes}分です。`, "itin-walk"));
  }
  if (t.hasTram) addTramTags(card);
  return clickableCard(card,
    () => showItinerary("transfer", t),
    `${t.originName} ${timeText(t.dep1)}発、${t.transferName}で乗り換え、${t.arrStopName} ${timeText(t.destArrival)}着の行き方`);
}

// 乗り換え地点で降りて目的地まで歩く案。乗り換え地点への到着時刻は
// 2本目の発車から待ち時間を引いて求める。歩く方が「待ち＋乗車＋
// 降車後の徒歩」より早く着き、徒歩が20分以内の時だけ候補にし、
// それ以外は null を返す。徒歩の換算は他の表示と同じ 80m/分。
// 行き先は候補を組み立てる側のもの（collectRouteCards の destination）
// を使う。帰りの候補では行き先が場所ではないため、この案は出ない。
function transferWalkOption(transfer, destination = routeDestination) {
  const place = destination?.place;
  if (!place) return null;
  const placeLat = Number(place.lat);
  const placeLon = Number(place.lon);
  if (!Number.isFinite(placeLat) || !Number.isFinite(placeLon)) return null;
  let stop = null;
  for (const id of transfer.transferIds ?? []) {
    const candidate = stopsById.get(id);
    if (candidate && Number.isFinite(candidate.lat) && Number.isFinite(candidate.lon)) {
      stop = candidate;
      break;
    }
  }
  if (!stop) return null;
  const distance = distanceMeters(stop.lat, stop.lon, { lat: placeLat, lon: placeLon });
  const walkMinutes = Math.max(1, Math.ceil(distance / 80));
  if (walkMinutes > 20) return null;
  const arr1 = transfer.dep2 - transfer.wait;
  return { arr1, total: arr1 + distance / 80 * 60, walkMinutes, distance };
}

// 旅程カード（乗り換え地点で降りて歩く）：1本目 → 降りるバス停と
// 徒歩 → 目的地への到着時刻・所要時間を並べる。
function walkTransferCard(transfer, walk, now) {
  const card = element("article", undefined, "bus");
  const departureRow = element("div", undefined, "itin-row");
  departureRow.append(
    element("time", `${dayPrefixOf(transfer.dep1, now)}${timeText(transfer.dep1)}`),
    element("span", `${transfer.originName} 発`, "itin-stop"),
    element("span", "降りて歩く", "itin-tag"));
  card.append(departureRow,
    element("p", routeLineLabel(transfer.route1, transfer.head1), "line"),
    element("p", `↓ ${transfer.transferName}で降りて、行き先まで徒歩 約${walk.walkMinutes}分（約${Math.round(walk.distance)}m）`, "itin-change"));
  if (transfer.walkOriginMinutes) {
    card.append(element("p",
      `出発の${transfer.originName}は、${transfer.walkOriginName ?? "現在地"}から徒歩 約${transfer.walkOriginMinutes}分です。`, "itin-walk"));
  }
  const arrivalRow = element("div", undefined, "itin-row");
  arrivalRow.append(
    element("time", `${dayPrefixOf(walk.total, now)}${timeText(walk.total)}`),
    element("span", "行き先 着", "itin-stop"),
    element("span", `所要 ${durationText((walk.total - transfer.dep1) / 60)}`, "itin-total"));
  card.append(arrivalRow);
  return clickableCard(card,
    () => showItinerary("walk", transfer, walk),
    `${transfer.originName} ${timeText(transfer.dep1)}発、${transfer.transferName}で降りて歩く行き方`);
}

// 旅程カードの1区間（バス）を、便の停車順と時刻表から復元する。
// カードが持つ「乗るバス停名・発車時刻（絶対秒）・路線・行き先・便番号」
// から、詳細画面（showBus）に渡せる bus の形にする。見つからなければ null。
function itineraryLegBus(leg) {
  if (leg.tram) return null;
  if (leg.bus) return { ...leg.bus, ...estimate(leg.bus, leg.bus.position, true) };
  const calls = data.trips[leg.index];
  if (!calls) return null;
  for (const stopId of stopsByName.get(leg.boardName) ?? []) {
    for (const [group, rows] of Object.entries(data.times[stopId] ?? {})) {
      for (const [minutes, route, head, index] of rows) {
        if (index !== leg.index || route !== leg.route || head !== leg.head) continue;
        // 選んだ発車そのものを指す行だけを採る。発車時刻（絶対秒）から
        // minutes を引いたものがサービス日の開始（JST 0時）ちょうどに
        // ならない行は別の発車（同じ便が同じバス停を2度通る場合の
        // もう一方の停車など）なので採らない。時刻を照合しないと、
        // 先に見つかった停車位置へずれてしまう（監査第6弾・A2）。
        const dayStart = leg.boardTime - minutes * 60;
        if ((dayStart + jst) % daySeconds !== 0) continue;
        const day = serviceDay(dayStart);
        if (!runsOn(data.groups[group], day)) continue;
        const position = calls.findIndex(([stopIndex, time]) =>
          data.stops[stopIndex].id === stopId && time === minutes);
        if (position < 0) continue;
        const bus = { route, head, index, day, position, stopId };
        return { ...bus, ...estimate(bus, position, true) };
      }
    }
  }
  return null;
}

// 旅程が属する行き先。行きの候補は全体の行き先（routeDestination）と
// 同じだが、帰りの候補は帰り側の行き先（場所ではなく、行きで乗った
// バス停）を持つ。案内・共有・地図はこちらを優先して見る。
function itineraryDestinationOf(item) {
  return item?.destination ?? routeDestination;
}

// 選んだ旅程を「手順」の並びに組み立てる。各 step は
// { time（絶対秒・無ければ null）, head, sub, leg（バス区間・無ければ null）,
//   stop（タイムラインの点を打つ行か）, divider（点の無い行の種類:
//   "walk" = 徒歩・"break" = 乗り換え、無ければ null）,
//   walk（徒歩区間を担う行か。点の位置に歩く人のマークを出す）,
//   caution（乗り換えの段だけ：実質の余裕が小さい時の注意文、無ければ null）,
//   link（この step から次の step への区間の種類: "bus" / "walk" / "break"） }。
// 文言と情報は、旅程カードが既に持っているものだけから作る。
function itineraryGuideSteps(kind, item, walk, now) {
  const steps = [];
  const board = (time, name, route, head, leg, pf = "") => steps.push({
    time, head: `${name} 発${pf ? `（${pf}のりば）` : ""}`,
    sub: `${leg.tram ? tramLineLabel(leg) : routeLineLabel(route, head)} に乗ります`, leg,
    stop: true, divider: null, link: "bus",
  });
  const alight = (time, name, sub = "ここで降ります", link = null) =>
    steps.push({ time, head: `${name} 着`, sub, leg: null, stop: true, divider: null, link, alightName: name });
  if (item.walkOriginMinutes) {
    steps.push({ time: null, head: `${item.originName}まで歩く`,
      sub: `${item.walkOriginName ?? "現在地"}から徒歩 約${item.walkOriginMinutes}分`, leg: null,
      stop: false, divider: "walk", walk: true, link: "walk" });
  }
  if (kind === "direct") {
    board(item.dep, item.originName, item.route, item.head,
      { ...item.ride1, index: item.index, boardName: item.originName, boardTime: item.dep, route: item.route, head: item.head });
    alight(item.arr, item.arrStopName, "ここで降ります", item.walkDestMinutes ? "walk" : null);
  } else {
    board(item.dep1, item.originName, item.route1, item.head1,
      { ...item.ride1, index: item.index1, boardName: item.originName, boardTime: item.dep1, route: item.route1, head: item.head1 });
    if (kind === "walk") {
      steps.push({ time: walk.arr1, head: `${item.transferName}で降りる`,
        sub: `行き先まで徒歩 約${walk.walkMinutes}分（約${Math.round(walk.distance)}m）`, leg: null,
        stop: true, divider: null, walk: true, link: "walk", alightName: item.transferName });
      steps.push({ time: walk.total, head: "行き先 着", sub: "到着です", leg: null,
        stop: true, divider: null, link: null });
      return steps;
    }
    alight(item.arrTransfer, item.transferName,
      item.transferPfFrom ? `${item.transferPfFrom}のりばに着きます。ここで降ります` : "ここで降ります", "break");
    const boardName = item.transferBoardName ?? item.transferName;
    const transferLabel = boardName === item.transferName ? item.transferName : `${item.transferName} → ${boardName}`;
    steps.push({ time: null, head: `${transferLabel}で乗り換え`, sub: transferTimeText(item),
      caution: transferCautionText(item.wait, item.transferWalkMinutes, true),
      leg: null, stop: false, divider: "break", link: null });
    board(item.dep2, boardName, item.route2, item.head2,
      { ...item.ride2, index: item.index2, boardName, boardTime: item.dep2, route: item.route2, head: item.head2 },
      item.transferPfTo);
    alight(item.destArrival, item.arrStopName, "ここで降ります", item.walkDestMinutes ? "walk" : null);
  }
  if (item.walkDestMinutes) {
    steps.push({ time: null, head: "行き先まで歩く",
      sub: `${item.arrStopName}から徒歩 約${item.walkDestMinutes}分`, leg: null,
      stop: false, divider: "walk", walk: true, link: "walk" });
    // 案内はバス停で終わらせず、目的地への到着で締める（"walk" 種別と
    // 同じ形）。到着時刻は降車時刻に徒歩分を足したもの。
    steps.push({ time: (kind === "direct" ? item.arr : item.destArrival) + item.walkDestMinutes * 60,
      head: "行き先 着", sub: "到着です", leg: null,
      stop: true, divider: null, link: null });
  }
  return steps;
}

// 案内の1区間の運賃。詳細画面の運賃チップと同じ元データ（fares）から、
// 均一運賃は路線単位で、区間制は乗る停留所→降りる停留所で引く。
// 降りる停留所は、便の停車順の中で乗車位置より後ろにある同名の停留所。
// 分からない時は undefined（推測で出さない）。
function itineraryLegFare(bus, alightName, alightPosition) {
  if (!bus) return undefined;
  if (fares.flat?.[bus.route]) return fares.flat[bus.route];
  const calls = data.trips[bus.index];
  if (!calls) return undefined;
  if (alightPosition !== undefined) return fareTo(bus.route, calls[bus.position][0], calls[alightPosition][0]);
  for (let position = bus.position + 1; position < calls.length; position++) {
    if (data.stops[calls[position][0]].name !== alightName) continue;
    return fareTo(bus.route, calls[bus.position][0], calls[position][0]);
  }
  return undefined;
}

// 表示中の案内の区間と降りる停留所の組。運賃データは遅れて届くので、
// 届いた時点でこの組から目安を出し直す。
let itineraryFareLegs = [];

// 区間の組から運賃の目安の文を作る。全区間が分かる時だけ合計を出し、
// 一部でも分からなければ合計を断定せず、分かる分の金額に「一部の
// 区間は運賃が分かりません」と添える。全く分からなければ null。
// 大人1人分が前提（乗り継ぎ割引などは反映しない目安）。
function itineraryFareText(pairs) {
  let tramCharged = false;
  const prices = pairs.map(({ bus, alightName, alightPosition, tram }) => {
    if (!tram) return itineraryLegFare(bus, alightName, alightPosition);
    if (tramCharged) return 0;
    tramCharged = true;
    return tram.fare;
  });
  const known = prices.filter(price => price !== undefined);
  if (!known.length) return null;
  const total = known.reduce((sum, price) => sum + price, 0);
  return known.length === prices.length
    ? `運賃 目安 ${total}円（大人1人）`
    : `運賃 目安 ${total}円から（大人1人・一部の区間は運賃が分かりません）`;
}

// 運賃の目安を所要時間の下に出す。
function updateItineraryFare() {
  const fareEl = $("itinerary-fare");
  if (!fareEl) return; // 古い画面との混在時は運賃表示だけ休む
  const text = !$("itinerary").hidden && itineraryFareLegs.length
    ? itineraryFareText(itineraryFareLegs) : null;
  if (text === null) {
    fareEl.hidden = true;
    return;
  }
  fareEl.textContent = text;
  fareEl.hidden = false;
}

// 案内から詳細を開いた時の戻り先。pending は「次の showBus が案内から
// のものか」の受け渡し用で、showBus が takeItineraryReturn で受け取り、
// 実際に詳細が開いた時だけ itineraryReturn に残る。
let itineraryReturn = null;
let pendingItineraryReturn = null;

// 表示中の案内の最初のバスの「今ここ」の表示先（span）と、その区間。
// 運行情報の更新（renderRealtime）から refreshItineraryLive が書き換え、
// currentRtKeys が取得対象に残すために便番号も持つ（監査第6弾・A3）。
let itineraryLive = null;
let itineraryLiveTripIndex = null;

function takeItineraryReturn() {
  const back = pendingItineraryReturn;
  pendingItineraryReturn = null;
  return back;
}

// 案内から開いた詳細を閉じて、同じ旅程の案内に戻る。案内の内容は
// DOM に残っているのでそのまま再表示し、スクロール位置も戻す。
function returnToItinerary() {
  const back = itineraryReturn;
  itineraryReturn = null;
  const backRow = $("detail-back-row");
  if (backRow) backRow.hidden = true;
  $("details").hidden = true;
  activeBus = undefined;
  clearAlightAlarm();
  $("itinerary").hidden = false;
  window.scrollTo(0, back?.scrollY ?? 0);
  $("itinerary-title").focus();
}

// 徒歩区間の行で、タイムラインの点の代わりに出す「歩く人」の
// ピクトグラム（インラインSVG）。色は currentColor で、周りの文字と
// 同じ系色に CSS 側（.tl-walk）で寄せる。絵文字は使わない。
const WALK_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="13" cy="4.2" r="1.8"/><path d="M12.7 6.3 11.2 11.8 13.8 15.2 15.2 20.2"/><path d="M11.2 11.8 8.6 14.8 6.9 18.9"/><path d="M12.7 6.8 15.4 10l2.4-.8"/><path d="M12.7 6.8 9.8 9.8 7.4 8.6"/></svg>';

// 市電に乗る行で、タイムラインの点の代わりに出す「市電」の
// ピクトグラム（インラインSVG）。歩く人のマークと同じ流儀・大きさで、
// 正面の車体にパンタグラフと前照灯を描く。色は currentColor で、
// CSS 側（.tl-tram）で歩くマークと同じ muted に寄せる。
const TRAM_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5.4 12 3l3 2.4"/><rect x="5" y="5.4" width="14" height="10.6" rx="2"/><path d="M5 10.6h14"/><circle cx="9" cy="13.4" r=".7" fill="currentColor" stroke="none"/><circle cx="15" cy="13.4" r=".7" fill="currentColor" stroke="none"/><path d="M8.5 16l-1.6 4.2M15.5 16l1.6 4.2"/></svg>';

// タイムラインの点の要素。徒歩区間の行では点でなく歩く人のマークに、
// 市電に乗る行では点でなく市電のマークにする。
function timelineDot(walk, tram = false) {
  const dot = element("span", undefined,
    walk ? "tl-dot tl-walk" : tram ? "tl-dot tl-tram" : "tl-dot");
  if (walk) dot.innerHTML = WALK_ICON_SVG;
  else if (tram) dot.innerHTML = TRAM_ICON_SVG;
  return dot;
}

function shouldShowAlreadyHome(distance, accuracy) {
  return distance <= 100 && Number.isFinite(accuracy) && accuracy >= 0 && accuracy < 100;
}

function myRouteGuideSub(text, route) {
  const number = myRouteNumber(route);
  const sub = element("span", text, "guide-sub");
  // 読み上げ用の元の文には番号を残し、画面では枠内に一度だけ出す。
  const prefix = number + " ／ ";
  if (number && text.startsWith(prefix)) {
    sub.replaceChildren(myRouteBadge(number), " " + text.slice(prefix.length));
  }
  return sub;
}

function isAlreadyHome(destination, origin) {
  return destination?.privateHome === true && destination.place && origin?.geo
    && shouldShowAlreadyHome(distanceMeters(origin.lat, origin.lon, destination.place), origin.accuracy);
}

// 旅程カードを選んだ時に開く案内画面。選んだ旅程そのものを、詳細画面の
// 経由タイムラインと同じ見た目（時刻・点・縦線）で示し、各バスの区間
// からは既存の詳細画面へ進める。最初のバスは、今の運行状況（今ここ）が
// 分かればその場に添える。乗り換えの行では縦線を切り、徒歩の区間は
// 点線にする（区間の種類は step.link が持つ）。
function showItinerary(kind, item, walk = null) {
  const now = Date.now() / 1000;
  closeWalkDiagram();
  currentItinerary?.homeWalkDiagramButton?.remove();
  currentItinerary = { kind, item, walk };
  // 帰り検索の候補を開いた時は、その便を「今日の帰り」に残す
  // （検索時点の先頭便より、実際に選んだ便を優先する）。
  if (item?.returnKeep && !item.hasTram) {
    saveReturnKeepPlan(kind, item, walk, item.returnKeep.startAt);
  }
  // 別の旅程の案内を開いたら、前に開いた帰りの表示は初期状態に戻す。
  resetItineraryReturn();
  // 別の旅程の案内を開いたら、前に開いた全体の時刻表は閉じる。
  const detailSection = $("itin-detail");
  if (detailSection) detailSection.hidden = true;
  const steps = itineraryGuideSteps(kind, item, walk, now);
  const depFirst = kind === "direct" ? item.dep : item.dep1;
  // 所要は目的地への到着まで（降車後の徒歩込み）。"walk" 種別の
  // walk.total はもともと目的地への到着時刻。
  const arrLast = (kind === "direct" ? item.arr : kind === "walk" ? walk.total : item.destArrival)
    + (kind === "walk" ? 0 : (item.walkDestMinutes ?? 0) * 60);
  // 行き先が場所の時は、タイトルもバス停名でなく場所名にする
  // （案内が目的地で終わる形と揃える）。
  const destination = itineraryDestinationOf(item);
  const destPlace = kind === "walk" ? null : destination?.place;
  const destName = destPlace ? placeShortLabel(destPlace).main : null;
  $("itinerary-title").textContent =
    `${item.originName} → ${kind === "walk" ? "行き先" : destName || item.arrStopName} の行き方`;
  $("itinerary-sub").textContent =
    `所要 ${durationText((arrLast - depFirst) / 60)}${kind === "transfer" ? "・乗り換え1回" : ""}${item.hasTram ? "・市電は時刻表のみ" : ""}`;
  const list = $("itinerary-steps");
  list.replaceChildren();
  const fareEl = $("itinerary-fare");
  if (fareEl) {
    fareEl.hidden = true;
    fareEl.textContent = "";
  }
  let legSeen = false;
  let prevLi = null;
  let prevStep = null;
  let lineStartPending = false;
  const farePairs = [];
  let pendingFare = null;
  let destinationWalkRow = null;
  let transferRow = null;
  let firstRide = null;
  let lastRide = null;
  itineraryLive = null;
  itineraryLiveTripIndex = null;
  // 日付の印は日が変わる行にだけ付ける（毎行は付けない）。
  const nextDayPrefixOf = dayPrefixSequence(now);
  for (const step of steps) {
    const li = element("li");
    if (step.leg) li.classList.add("boarding");
    if (!step.stop) {
      li.classList.add("itin-divider", step.divider === "walk" ? "itin-walk" : "itin-break");
    }
    if (lineStartPending && step.stop) {
      li.classList.add("line-start");
      lineStartPending = false;
    }
    if (prevStep?.link === "walk") {
      prevLi.classList.add("seg-walk-out");
      if (step.divider !== "walk") li.classList.add("seg-walk-in");
    }
    if (prevStep?.link === "break") {
      prevLi.classList.add("line-end");
      lineStartPending = true;
    }
    const prefix = step.time !== null ? nextDayPrefixOf(step.time) : "";
    li.append(element("time", step.time !== null ? timeText(step.time) : ""));
    li.append(timelineDot(step.walk, !!step.leg?.tram));
    const main = element("span", undefined, "tl-main");
    main.append(element("span", `${prefix}${step.head}`, "tl-name"));
    let subEl = null;
    if (step.sub) {
      subEl = item.fromMyRoute && step.leg
        ? myRouteGuideSub(step.sub, step.leg.route)
        : element("span", step.sub, "guide-sub");
      main.append(subEl);
    }
    if (step.caution) main.append(element("span", step.caution, "guide-caution"));
    if (step.divider === "walk") destinationWalkRow = main;
    if (step.divider === "break") transferRow = main;
    if (step.leg) {
      const bus = itineraryLegBus(step.leg);
      lastRide = { leg: step.leg, bus };
      if (!firstRide) firstRide = lastRide;
      if (!legSeen && !step.leg.tram) {
        // 最初のバスの「今ここ」。開いた時点の表示で固定せず、span を
        // 常に置いて運行情報の更新に合わせて書き換える（A3）。根拠が
        // 無い間は隠す（空の行で余白だけ残さない）。
        const liveEl = element("span", "", "guide-live");
        const posText = bus ? simplePositionText(bus) : null;
        liveEl.textContent = posText ?? "";
        liveEl.hidden = !posText;
        main.append(liveEl);
        itineraryLive = { leg: step.leg, el: liveEl };
        itineraryLiveTripIndex = bus?.index ?? step.leg.index;
      }
      if (bus || step.leg.tram || item.hasTram) {
        pendingFare = { bus, tram: step.leg.tram, alightPosition: step.leg.alightPosition };
        // 区間の行そのものをタップで詳細へ（独立ボタンは線の流れを
        // 切るので置かない）。キーボードでも開けるようにする。
        main.classList.add("guide-leg-link");
        main.setAttribute("role", "button");
        main.setAttribute("tabindex", "0");
        main.setAttribute("aria-label", `${step.head} ${step.sub ?? ""}の詳細を見る`);
        // 区間の「詳細」は、その区間だけの詳細ではなく、乗り換えを
        // 含めた行き方全体の時刻表を開く。
        const open = () => showItineraryDetail();
        main.addEventListener("click", open);
        main.addEventListener("keydown", event => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            open();
          }
        });
        if (subEl) subEl.append(element("span", "詳細 ›", "guide-more"));
      }
      if (!step.leg.tram) legSeen = true;
    }
    if (step.alightName && pendingFare) {
      farePairs.push({ ...pendingFare, alightName: step.alightName });
      pendingFare = null;
    }
    li.append(main);
    list.append(li);
    prevLi = li;
    prevStep = step;
  }
  itineraryFareLegs = farePairs;
  const section = $("itinerary");
  section.hidden = false;
  if (kind === "transfer" && transferRow) {
    addTransferWalkDiagramButton(currentItinerary, transferRow, firstRide, lastRide);
  }
  void addWalkDiagramButton(currentItinerary, destinationWalkRow, lastRide);
  updateItineraryFare();
  // 冠水の一言（雨系の警報時だけ。道順は変えない）。home.js 側が
  // 条件とデータを持ち、ここでは開いた行き方で描き直すだけ。
  if (typeof paintItineraryKansuiNote === "function") paintItineraryKansuiNote();
  // 運賃データは遅延読み込み。届いたら目安を出し直す（詳細画面と
  // 同じく、運賃のためだけに先読みはしない）。
  void ensureFareIndex().then(() => updateItineraryFare());
  $("itinerary-title").focus();
  section.scrollIntoView({ block: "start" });
}

// 表示中の案内（行き方）そのもの。区間から「全体の時刻表」を開く時に、
// どの旅程の案内かを取り直すために showItinerary が控えておく。
let currentItinerary = null;

// 旅程の共有文章の末尾に付けるアプリのリンク。
const ITINERARY_SHARE_URL = "https://norukuma.com";

// 案内の手順（itineraryGuideSteps）から、家族や迎えに来る人へ送る
// 文章を組み立てる。材料は画面に出ている手順そのものなので、送った
// 文章と画面が食い違わない。最後の行が目的地への到着（時刻つき）に
// なる形で、受け取った人が「何時にどこに着くか」を読めるようにする。
function buildItineraryShareText(kind, item, walk, now) {
  const place = itineraryDestinationOf(item)?.place;
  const destName = kind === "walk" ? "行き先"
    : place ? placeShortLabel(place).main : item.arrStopName ?? "行き先";
  const steps = itineraryGuideSteps(kind, item, walk, now);
  const lines = [`${item.originName} → ${destName} の行き方`];
  // 画面のタイムラインと揃え、日付の印は日が変わる行にだけ付ける。
  const nextDayPrefixOf = dayPrefixSequence(now);
  for (const step of steps) {
    const prefix = step.time !== null ? `${nextDayPrefixOf(step.time)}${timeText(step.time)} ` : "";
    if (step.leg) {
      // 乗る行：路線と行き先を括弧で添える（「に乗ります」は落とす）。
      lines.push(`${prefix}${step.head}（${step.sub.replace(/ に乗ります$/, "")}）`);
    } else if (step.divider === "break") {
      lines.push(`${step.head} ${step.sub}`);
    } else if (step.divider === "walk") {
      // 徒歩の区切り行は、本文（「○○から徒歩 約○分」）だけで足りる。
      lines.push(step.sub);
    } else if (step.head === "行き先 着") {
      lines.push(`${prefix}${destName} 着`);
    } else if (kind === "walk" && step.alightName) {
      // 「降りて歩く」形の降車行：徒歩の内訳を次の行に分ける。
      lines.push(`${prefix}${step.head}`);
      lines.push(step.sub);
    } else {
      lines.push(`${prefix}${step.head}`);
    }
  }
  // 所要は案内画面の見出しと同じ計算（目的地への到着まで）。
  const depFirst = kind === "direct" ? item.dep : item.dep1;
  const arrLast = (kind === "direct" ? item.arr : kind === "walk" ? walk.total : item.destArrival)
    + (kind === "walk" ? 0 : (item.walkDestMinutes ?? 0) * 60);
  lines.push(`所要 ${durationText((arrLast - depFirst) / 60)}${kind === "transfer" ? "・乗り換え1回" : ""}`);
  if (item.hasTram) lines.push(tramScheduleNote);
  lines.push(`Kumamoto BusDoko ${ITINERARY_SHARE_URL}`);
  return lines.join("\n");
}

// 表示中の旅程を送る。全体の時刻表を開いている時も、同じ旅程を
// 同じ文章で送れる（状態表示だけ開いている側のものを使う）。
async function shareItinerary() {
  if (!currentItinerary) return;
  const { kind, item, walk } = currentItinerary;
  const text = buildItineraryShareText(kind, item, walk, Date.now() / 1000);
  const onDetail = $("itin-detail") ? !$("itin-detail").hidden : false;
  await shareTextOrCopy(text, $(onDetail ? "itin-detail-share-status" : "itinerary-share-status"));
}

// --- 案内の「帰りを見る」（時刻指定つき） ---
// 行き方案内の一番下に置く、帰りの唯一の入口。帰りは「いま出る」
// ではなく、予定が何時に終わるかを聞いて、その時刻からの便を探す。
// 帰りの区間は、行きで実際に降りたバス停 → 行きで乗ったバス停。
// 結果は行きと同じ候補カードで出し、「行きを見る」で行きの案内を
// 作り直さずに戻る（案内の DOM は隠すだけで残しておく。かんたん
// モードの「帰る／行きを見る」と同じ考え方）。

// 帰りの区間（降りたバス停 → 乗ったバス停）。「降りて歩く」形では
// 降りたバス停は乗り換えバス停になる。同じバス停で乗り降りする
// 旅程など、区間を組めない時は null。
function itineraryReturnLegs(itinerary = currentItinerary) {
  if (!itinerary) return null;
  const { kind, item } = itinerary;
  const fromName = kind === "walk" ? item.transferName : item.arrStopName;
  const toName = item.originName;
  if (!fromName || !toName || fromName === toName) return null;
  return { fromName, toName };
}

// 帰りの到着側の組み立て。行きで乗ったバス停そのものの ID 群と、
// その周辺（500m以内）まで広げた ID 群の二段構え（行き先から探すの
// ids → wideIds と同じ）。通常は place を持たず、降車後の徒歩も付かない。
// ただし行きの最初の乗車が市電なら、searchItineraryReturn が乗車電停を
// place に設定するため、帰りに降車後の徒歩が付くことがある。
function itineraryReturnDestination(toName) {
  const ids = new Set(stopsByName.get(toName) ?? []);
  const wideIds = simpleVoiceStopDestinationIds(toName);
  return { place: null, ids, wideIds, walkByName: new Map(), stops: [] };
}

// 帰りの探索の起点時刻。時刻入力が未来ならその時刻、過ぎていたら
// いまから（「出発する時間」の解釈 departStartAt と同じ）。
function itineraryReturnStartAt(now, value) {
  return departStartAt(now, value) ?? now;
}

// 帰りの表示を開いている間の控え（行きのタイトルと、運賃・共有状態の
// 出し分け）。「行きを見る」でこの控えから行きの表示をそのまま戻す。
let itineraryReturnView = null;
let returnSearchGeneration = 0;

// 帰りの表示の間は隠す案内本体の要素。
const ITINERARY_GUIDE_PARTS = [
  "itinerary-sub", "itinerary-fare", "itinerary-share-status",
  "itinerary-steps", "itinerary-icons", "itinerary-back-row",
];

function openItineraryReturn() {
  if (!currentItinerary) return;
  const legs = itineraryReturnLegs();
  if (!legs) return;
  itineraryReturnView = {
    title: $("itinerary-title").textContent,
    fareHidden: $("itinerary-fare")?.hidden ?? true,
    shareHidden: $("itinerary-share-status")?.hidden ?? true,
  };
  for (const id of ITINERARY_GUIDE_PARTS) {
    const el = $(id);
    if (el) el.hidden = true;
  }
  $("itinerary-return-open").hidden = true;
  $("itinerary-return-view").hidden = false;
  $("itinerary-return-form").hidden = false;
  $("itinerary-return-results").hidden = true;
  $("itinerary-title").textContent = "帰りのバス";
  $("itinerary-return-time").value = timeText(Date.now() / 1000);
  $("itinerary-return-note").textContent =
    `帰りは ${legs.fromName} → ${legs.toName} で探します。`;
  markReturnQuick(null);
  $("itinerary-title").focus();
  $("itinerary").scrollIntoView({ block: "start" });
}

// 「行きを見る」：行きの案内を作り直さず、隠しておいた表示を
// そのまま戻す（タイトル・運賃・共有状態も開く前の出し分けに戻す）。
function closeItineraryReturn() {
  returnSearchGeneration++;
  const view = itineraryReturnView;
  itineraryReturnView = null;
  const viewEl = $("itinerary-return-view");
  if (viewEl) viewEl.hidden = true;
  const openBtn = $("itinerary-return-open");
  if (openBtn) openBtn.hidden = !itineraryReturnLegs();
  for (const id of ITINERARY_GUIDE_PARTS) {
    const el = $(id);
    if (el) el.hidden = false;
  }
  const fareEl = $("itinerary-fare");
  if (fareEl && view) fareEl.hidden = view.fareHidden;
  const shareEl = $("itinerary-share-status");
  if (shareEl && view) shareEl.hidden = view.shareHidden;
  if (view) $("itinerary-title").textContent = view.title;
  $("itinerary-title").focus();
}

// 別の旅程の案内を開く時は、帰りの表示を初期状態に戻す
// （showItinerary から呼ぶ）。入口ボタンは、その旅程で帰りの区間を
// 組める時だけ出す。
function resetItineraryReturn() {
  returnSearchGeneration++;
  itineraryReturnView = null;
  const viewEl = $("itinerary-return-view");
  if (viewEl) viewEl.hidden = true;
  const form = $("itinerary-return-form");
  if (form) form.hidden = false;
  const results = $("itinerary-return-results");
  if (results) results.hidden = true;
  for (const id of ITINERARY_GUIDE_PARTS) {
    const el = $(id);
    if (el) el.hidden = false;
  }
  const shareEl = $("itinerary-share-status");
  if (shareEl) shareEl.hidden = true;
  const openBtn = $("itinerary-return-open");
  if (openBtn) openBtn.hidden = !itineraryReturnLegs();
}

// クイック選択（今から／30分後／1時間後）の選択状態。
function markReturnQuick(selected) {
  for (const btn of document.querySelectorAll(".return-quick-btn")) {
    btn.setAttribute("aria-pressed", String(btn === selected));
  }
}

// 指定した時刻からの帰りの便を探し、行きと同じ候補カードで出す。
// まず行きで乗ったバス停そのものへ、見つからなければその周辺まで
// 広げて探す。便がもう無い時は、行き方検索と同じ終バスの次善策
// （明日の始発・徒歩・タクシー）に倒す。
async function searchItineraryReturn(startAt) {
  if (!currentItinerary || !itineraryReturnView) return;
  const legs = itineraryReturnLegs();
  if (!legs) return;
  const now = Date.now() / 1000;
  const itinerary = currentItinerary;
  const generation = ++returnSearchGeneration;
  const isCurrent = () => generation === returnSearchGeneration
    && currentItinerary === itinerary && itineraryReturnView !== null
    && !$("itinerary").hidden;
  const { fromName, toName } = legs;
  const destination = itineraryReturnDestination(toName);
  const includeTram = typeof routeIncludesTram === "function" && routeIncludesTram();
  const returnOrigin = itinerary.item.ride2 ?? itinerary.item.ride1;
  const fromTram = returnOrigin?.tram?.stops[returnOrigin.calls[returnOrigin.to][0]];
  const toRide = itinerary.item.ride1;
  const toTram = toRide?.tram?.stops[toRide.calls[toRide.from][0]];
  if (toTram) destination.place = toTram;
  $("itinerary-title").textContent = `${fromName} → ${toName}`;
  $("itinerary-return-form").hidden = true;
  $("itinerary-return-results").hidden = false;
  const box = $("itinerary-return-cards");
  box.replaceChildren();
  const status = $("itinerary-return-status");
  status.textContent = "帰りの便を探しています…";
  const attempts = [{ destinationIds: destination.ids }];
  if ([...destination.wideIds].some(id => !destination.ids.has(id))) {
    attempts.push({ destinationIds: destination.wideIds });
  }
  let cards = [];
  for (const attempt of attempts) {
    cards = await collectRouteCards(fromName, attempt.destinationIds,
      startAt, null, { stageTrips: true }, destination, isCurrent, includeTram);
    if (!isCurrent()) return;
    if (fullLoadFailed) break;
    if (cards.length) break;
  }
  if (includeTram && !fullLoadFailed) {
    status.textContent = "市電を含む経路を検索中";
    for (const card of cards.slice(0, 5)) box.append(card.node);
    cards = await routeCardsWithTram(cards, fromName, destination.wideIds, startAt, null,
      {}, destination, isCurrent, fromTram);
    if (!isCurrent()) return;
    box.replaceChildren();
  }
  if (fullLoadFailed) {
    box.append(element("p", "発車時刻のデータを読み込めませんでした。", "muted"));
    status.textContent = "";
    return;
  }
  if (!cards.length) {
    // いまから探す形で便が無い時は、行き方検索と同じく終バスの
    // 次善策パネルを出す（明日の始発がある行き方だけ）。
    if (startAt <= now) {
      const panel = await lastBusPanel(
        [{ originName: fromName, destinationIds: destination.wideIds }],
        destination, isCurrent, now, routeOriginPoint(fromTram ?? { name: fromName }));
      if (!isCurrent()) return;
      if (panel) {
        box.append(panel);
        status.textContent = "";
        return;
      }
    }
    box.append(element("p", "この先、帰りの便が見つかりませんでした。", "muted"));
    status.textContent = "";
    return;
  }
  // 帰りの便が翌日分だけの時も、行き方検索と同じく次善策パネルを
  // カードの上に添える。
  let lastBus = null;
  if (startAt <= now && cardsStartTomorrow(cards, now)) {
    lastBus = await lastBusPanel(
      [{ originName: fromName, destinationIds: destination.wideIds }],
      destination, isCurrent, now, routeOriginPoint(fromTram ?? { name: fromName }));
    if (!isCurrent()) return;
  }
  if (lastBus) box.append(lastBus);
  // 「今日の帰り」：決まった便（先頭の1本）をホームに残す。カードを
  // タップして別の便の案内を開いた時は、そちらに残し直す
  // （showItinerary 側で returnKeep の印を見る）。
  for (const card of cards) {
    if (card.candidate && !card.candidate.hasTram) card.candidate.returnKeep = { startAt };
  }
  const first = cards[0];
  if (first?.candidate && !first.candidate.hasTram) {
    saveReturnKeepPlan(first.kind, first.candidate, first.walk ?? null, startAt);
  }
  const visible = cards.slice(0, 5);
  const hasTram = includeTram && routeTramDisplay(visible, true);
  if (hasTram) box.prepend(element("p", tramScheduleNote, "muted"));
  for (const { node } of visible) box.append(node);
  if (hasTram) box.append(element("p", tramAttribution, "muted"));
  status.textContent = `${timeText(startAt)}以降の便を表示しています。`;
}

// --- 案内の地図（「地図で見る」） ---
// 案内画面には文字の手順しか無く、徒歩は「徒歩 約○分」の文言だけ
// だった。旅程全体（乗る・降りるバス停と目的地のピン、バス区間の線、
// 徒歩区間の線）を、場所の地図と同じモーダルで見られるようにする。
// バス区間の線は、時刻表データに路線形状が無いためバス停の座標列で
// 代用する（詳細画面の地図と同じ前提）。徒歩区間の線は OSRM の徒歩
// プロファイルで道なりに引き、取れない時は直線の破線に倒して、
// その旨をモーダル内の状態表示で伝える。

// バス停名から座標を引く（同名の最初の1件）。座標が無ければ null。
function itineraryStopPoint(name) {
  for (const id of stopsByName.get(name) ?? []) {
    const stop = stopsById.get(id);
    if (stop && Number.isFinite(stop.lat) && Number.isFinite(stop.lon)) return [stop.lat, stop.lon];
  }
  return null;
}

// 旅程を地図に出す要素の並びに組み立てる。戻り値は
// { pins, busLines, walks }。pins は { lat, lon, role, name } で
// role は "board"（乗る）／"alight"（降りる）／"dest"（目的地）。
// 乗り換えバス停は降車と乗車の両方に出るが、ピンは1つに寄せ、
// 役割は乗車を優先する。busLines は区間ごとの座標列（乗車→降車）。
// walks は { from, to, origin } で、origin は出発側の徒歩（始点は
// 現在地で、開く時に埋まるため from は null のまま返す）。
// 区間の便が復元できない時は、バス停名から引いた座標でピンを打ち、
// 線は乗車→降車の直線にする（全体の時刻表と同じく、材料が無い
// 区間も落とさず出す）。
function itineraryMapModel(kind, item, walk, now) {
  const steps = itineraryGuideSteps(kind, item, walk, now);
  const pinsByName = new Map();
  const addPin = (point, role, name) => {
    if (!point || !name) return;
    const existing = pinsByName.get(name);
    if (existing && !(existing.role === "alight" && role === "board")) return;
    pinsByName.set(name, { lat: point[0], lon: point[1], role, name });
  };
  const busLines = [];
  const tramLines = [];
  const walks = [];
  // 自宅までの徒歩は案内に残し、外部地図に渡す座標からは外す。
  const destination = itineraryDestinationOf(item);
  const place = destination?.privateHome ? null : destination?.place;
  const placeLat = Number(place?.lat);
  const placeLon = Number(place?.lon);
  const destPoint = Number.isFinite(placeLat) && Number.isFinite(placeLon)
    ? [placeLat, placeLon] : null;
  const destName = place ? placeShortLabel(place).main : null;
  let pending = null;
  let sawLeg = false;
  let lastAlightPoint = null;
  let firstBoardPoint = null;
  let pendingTransfer = false;
  const closeSegment = alightStep => {
    const leg = pending;
    pending = null;
    if (!leg) return;
    const bus = itineraryLegBus(leg);
    let points = [];
    if (leg.tram) {
      points = leg.calls.slice(leg.from, leg.to + 1).map(([idx]) => {
        const stop = leg.tram.stops[idx];
        return [stop.lat, stop.lon];
      });
    } else if (bus) {
      const calls = data.trips[bus.index] ?? [];
      // 降りる停留所の位置は、乗車位置より後ろで最初に同名になる停車。
      // 見つからなければ終点を降車位置とする（全体の時刻表と同じ）。
      let alightPosition = leg.alightPosition ?? calls.length - 1;
      for (let position = bus.position + 1; leg.alightPosition === undefined && position < calls.length; position++) {
        if (data.stops[calls[position][0]].name === alightStep.alightName) {
          alightPosition = position;
          break;
        }
      }
      for (let position = bus.position; position <= alightPosition && position < calls.length; position++) {
        const stop = data.stops[calls[position][0]];
        if (stop && Number.isFinite(stop.lat) && Number.isFinite(stop.lon)) {
          points.push([stop.lat, stop.lon]);
        }
      }
    }
    let boardPoint = points.length ? points[0] : null;
    let alightPoint = points.length ? points[points.length - 1] : null;
    if (!boardPoint) boardPoint = itineraryStopPoint(leg.boardName);
    if (!alightPoint) alightPoint = itineraryStopPoint(alightStep.alightName);
    if (boardPoint && alightPoint && points.length < 2) points = [boardPoint, alightPoint];
    if (boardPoint) addPin(boardPoint, "board", leg.boardName);
    if (alightPoint) addPin(alightPoint, "alight", alightStep.alightName);
    if (!firstBoardPoint) firstBoardPoint = boardPoint;
    if (pendingTransfer && lastAlightPoint && boardPoint) {
      walks.push({ from: lastAlightPoint, to: boardPoint, origin: false });
    }
    if (points.length >= 2) {
      if (leg.tram) tramLines.push({ points, color: leg.tram.routes[leg.route][1] });
      else busLines.push(points);
    }
    lastAlightPoint = alightPoint;
    pendingTransfer = Boolean(item.hasTram && alightStep.link === "break" && item.transferWalkMinutes);
  };
  for (const step of steps) {
    if (step.leg) {
      pending = step.leg;
      sawLeg = true;
      continue;
    }
    if (step.alightName && pending) {
      closeSegment(step);
      // 「降りて歩く」形の降車行：ここから目的地までが徒歩区間。
      if (step.walk && destPoint && lastAlightPoint) {
        walks.push({ from: lastAlightPoint, to: destPoint, origin: false });
      }
      continue;
    }
    if (step.divider === "walk") {
      if (!sawLeg) {
        // 出発側の徒歩。終点（乗るバス停）は区間を閉じた後に埋める。
        const origin = item.originPoint;
        walks.push({ from: origin ? [origin.lat, origin.lon] : null, to: null, origin: !origin });
      } else if (destPoint && lastAlightPoint) {
        walks.push({ from: lastAlightPoint, to: destPoint, origin: false });
      }
    }
  }
  if (pending) closeSegment({ alightName: null });
  const pins = [...pinsByName.values()];
  for (const walkSeg of walks) {
    if (walkSeg.to === null) {
      walkSeg.to = firstBoardPoint;
    }
  }
  const keptWalks = walks.filter(walkSeg => walkSeg.to);
  if (destPoint && keptWalks.some(walkSeg => walkSeg.to === destPoint)) {
    pins.push({ lat: destPoint[0], lon: destPoint[1], role: "dest", name: destName ?? "行き先" });
  }
  return { pins, busLines, walks: keptWalks, ...(tramLines.length ? { tramLines } : {}) };
}

// 徒歩区間の道なりを OSRM の徒歩プロファイルで引く。詳細画面の
// 地図（自動車プロファイル）と同じ流儀で、失敗・空応答は null。
async function fetchWalkRouteLatLngs(from, to) {
  try {
    const response = await fetch(
      `https://routing.openstreetmap.de/routed-foot/route/v1/driving/${from[1]},${from[0]};${to[1]},${to[0]}?overview=full&geometries=geojson`,
      { signal: timeoutSignal(8000) });
    if (!response.ok) return null;
    const result = await response.json();
    const geometry = result.routes?.[0]?.geometry?.coordinates;
    if (!geometry?.length) return null;
    return geometry.map(([lon, lat]) => [lat, lon]);
  } catch {
    return null;
  }
}

// 徒歩区間の線を決める。道なりが取れたらその座標列（road: true）、
// 取れなければ始点→終点の直線（road: false）。始点が無い（出発側の
// 徒歩で現在地がまだ無い）時は null（線を引かない）。
async function resolveWalkLatLngs(walkSeg, fetchRoute = fetchWalkRouteLatLngs) {
  if (!walkSeg.from || !walkSeg.to) return null;
  const road = await fetchRoute(walkSeg.from, walkSeg.to);
  return road?.length >= 2
    ? { latlngs: road, road: true }
    : { latlngs: [walkSeg.from, walkSeg.to], road: false };
}

// 道順点のうち、近すぎる点は方位の計算から除く。距離は元の
// 点列沿いに測り、除いた点や終点までの短い区間も含める。
function walkDiagramEntries(latlngs) {
  const points = [];
  let total = 0;
  for (let i = 0; i < latlngs.length; i++) {
    const [lat, lon] = latlngs[i];
    if (i > 0) total += distanceMeters(...latlngs[i - 1], { lat, lon });
    const prev = points[points.length - 1];
    if (!prev || distanceMeters(...prev.point, { lat, lon }) >= 5) {
      points.push({ point: latlngs[i], meters: total });
    }
  }

  const bearing = ([lat, lon], [nextLat, nextLon]) =>
    Math.atan2((nextLon - lon) * Math.cos(lat * Math.PI / 180), nextLat - lat) * 180 / Math.PI;
  const turns = [];
  let lastCandidateMeters = -Infinity;
  for (let i = 1; i < points.length - 1; i++) {
    const { point, meters } = points[i];
    const incoming = bearing(points[i - 1].point, point);
    const outgoing = bearing(point, points[i + 1].point);
    const change = (outgoing - incoming + 540) % 360 - 180;
    if (Math.abs(change) < 45) continue;
    const candidate = { point, meters, change };
    // 近接候補が続く間は同じまとまりとし、同角度なら先に現れた点を残す。
    if (meters - lastCandidateMeters > 40) {
      turns.push(candidate);
    } else if (Math.abs(change) > Math.abs(turns[turns.length - 1].change)) {
      turns[turns.length - 1] = candidate;
    }
    lastCandidateMeters = meters;
  }

  const entries = [{ step: { type: "start" } }];
  let previousMeters = 0;
  for (const { point, meters, change } of turns) {
    entries.push({
      point,
      step: { type: "turn", direction: change > 0 ? "right" : "left", metersFromPrev: meters - previousMeters },
    });
    previousMeters = meters;
  }
  entries.push({ step: { type: "goal", metersFromPrev: total - previousMeters } });
  return entries;
}

function walkDiagramSteps(latlngs) {
  return walkDiagramEntries(latlngs).map(({ step }) => step);
}

function walkDiagramLandmark(poiData, lat, lon) {
  let nearest = null;
  let nearestMeters = Infinity;
  for (const category of Object.values(poiData ?? {})) {
    for (const [name, poiLat, poiLon, branch] of category) {
      const meters = distanceMeters(lat, lon, { lat: poiLat, lon: poiLon });
      if (meters <= 100 && meters < nearestMeters) {
        nearestMeters = meters;
        nearest = branch ? `${name} ${branch}` : name;
      }
    }
  }
  return nearest;
}

function walkDiagramPoint(lat, lon) {
  const isCoordinate = value => typeof value === "number"
    || (typeof value === "string" && value.trim() !== "");
  if (!isCoordinate(lat) || !isCoordinate(lon)) return null;
  const point = [Number(lat), Number(lon)];
  return Math.abs(point[0]) <= 90 && Math.abs(point[1]) <= 180 ? point : null;
}

function walkDiagramAlightPoint(name, { leg, bus } = {}) {
  if (leg?.tram) {
    const stop = leg.tram.stops[leg.calls[leg.to]?.[0]];
    return stop?.name === name ? walkDiagramPoint(stop.lat, stop.lon) : null;
  }
  if (bus) {
    const calls = data.trips[bus.index] ?? [];
    const position = leg.alightPosition ?? calls.findIndex(([index], i) =>
      i > bus.position && data.stops[index]?.name === name);
    const stop = data.stops[calls[position]?.[0]];
    if (stop?.name === name) return walkDiagramPoint(stop.lat, stop.lon);
  }
  // 便から特定できない時は、同名の停留所がすべて同じ座標の場合に限る。
  const points = (stopsByName.get(name) ?? []).map(id => {
    const stop = stopsById.get(id);
    return walkDiagramPoint(stop?.lat, stop?.lon);
  });
  const first = points[0];
  return first && points.every(point => point?.[0] === first[0] && point[1] === first[1])
    ? first : null;
}

// 図の端点は選んだ便の停車位置からのみ取る。地図用の座標補完は使わない。
function transferWalkStop({ leg, bus }, name, boarding) {
  const calls = leg.tram ? leg.calls : bus && data.trips[bus.index];
  if (!calls) return null;
  const stops = leg.tram?.stops ?? data.stops;
  const stopAt = position => stops[calls[position]?.[0]];
  const board = leg.tram ? leg.from : bus.position;
  if (!Number.isInteger(board) || board < 0) return null;
  let position = boarding ? board : leg.tram ? leg.to : leg.alightPosition;
  if (position == null && !boarding && !leg.tram) {
    // 同じ便が同名の停留所に複数回停車する場合は、降車位置の指定が必要。
    const matches = [];
    for (let i = board + 1; i < calls.length; i++) {
      if (stopAt(i)?.name === name) matches.push(i);
    }
    if (matches.length !== 1) return null;
    [position] = matches;
  }
  if (!Number.isInteger(position) || (!boarding && position <= board)) return null;
  const stop = stopAt(position);
  return stop?.name === name ? walkDiagramPoint(stop.lat, stop.lon) : null;
}

function addTransferWalkDiagramButton(itinerary, row, firstRide, lastRide) {
  const { item } = itinerary;
  if (!firstRide || firstRide === lastRide || !walkDiagramVisible(itinerary)
      || !Number.isFinite(item.transferWalkMinutes) || item.transferWalkMinutes <= 0) return;
  const fromName = item.transferName;
  const boardName = item.transferBoardName ?? fromName;
  const platform = item.transferPfTo;
  if (fromName === boardName) {
    // ターミナル構内の経路は停車位置とのりば番号だけでは裏付けられない。
    if (boardName.includes("バスターミナル") || !item.transferPfFrom
        || !platform || item.transferPfFrom === platform) return;
  }
  const from = transferWalkStop(firstRide, fromName, false);
  const to = transferWalkStop(lastRide, boardName, true);
  if (!from || !to || (from[0] === to[0] && from[1] === to[1])) return;
  const toName = platform ? `${boardName}（${platform}のりば）` : boardName;
  const button = element("button", "乗り換えの徒歩の図を見る", "walk-diagram-open");
  button.type = "button";
  const segment = { fromName, toName, toDescription: "ここで乗り換えます", from, to };
  addLazyWalkDiagramButton(itinerary, row, button, segment, true);
}

function walkDiagramVisible(itinerary) {
  if (itinerary.simpleResult) {
    return simpleMode && simpleView === "voice" && simpleVoicePhase === "result"
      && simpleVoiceResult === itinerary.simpleResult;
  }
  return currentItinerary === itinerary && !$("itinerary").hidden
    && !document.body.classList.contains("simple-mode");
}

async function addWalkDiagramButton(itinerary, walkRow, lastRide) {
  const { kind, item } = itinerary;
  if ((kind !== "direct" && kind !== "transfer")
      || !Number.isFinite(item.walkDestMinutes) || item.walkDestMinutes <= 0 || !walkDiagramVisible(itinerary)) return;
  const destination = itineraryDestinationOf(item);
  const place = destination?.place;
  if (!place) return;

  const fromName = item.arrStopName;
  const button = element("button", "降りたあとの歩き方を見る", "walk-diagram-open");
  button.type = "button";
  if (destination.privateHome === true) {
    const nearest = nearestHomeStop({ lat: place.lat, lon: place.lon });
    if (!nearest) return;
    const to = itineraryStopPoint(nearest.name);
    if (!to) return;
    let latlngs = [];
    if (fromName !== nearest.name) {
      const from = itineraryStopPoint(fromName);
      if (!from) return;
      const route = await resolveWalkLatLngs({ from, to }).catch(() => null);
      if (route?.road !== true) return;
      latlngs = route.latlngs;
    }
    if (!walkDiagramVisible(itinerary)) return;
    const segment = {
      fromName, toName: nearest.name, toDescription: "自宅の最寄りのバス停",
      homeMinutes: Math.max(1, Math.ceil(nearest.distance / 80)),
    };
    button.addEventListener("click", () => openWalkDiagram(itinerary, segment, latlngs, button));
    itinerary.homeWalkDiagramButton = button;
    $("itinerary-steps").after(button);
    return;
  }

  if (!walkRow) return;
  if (destination.publicFacility !== true) {
    if (place.mapPick || place.name === mapPickName) walkRow.append(element("span",
      "地図で直接選んだ場所には、降りたあとの歩き方はありません。施設のピンを選ぶと歩き方を確認できます。", "guide-sub"));
    return;
  }
  const to = walkDiagramPoint(place.lat, place.lon);
  const from = walkDiagramAlightPoint(fromName, lastRide ?? undefined);
  const toName = placeLabelParts(place).main;
  if (!from || !to || !toName) return;
  addLazyWalkDiagramButton(itinerary, walkRow, button, { fromName, toName, toDescription: "", from, to });
}

function addLazyWalkDiagramButton(itinerary, row, button, segment, cache = false) {
  const { from, to } = segment;
  // 入口は旅程の行とともに作り直す。同じ行では取得中の再押下をまとめる。
  let latlngs;
  const samePoint = from[0] === to[0] && from[1] === to[1];
  const status = element("span", "", "guide-sub");
  status.setAttribute("role", "status");
  button.addEventListener("click", async () => {
    if (button.disabled || !walkDiagramVisible(itinerary) || !$("walk-diagram-modal").hidden) return;
    if (samePoint || latlngs) {
      openWalkDiagram(itinerary, segment, latlngs ?? [], button);
      return;
    }
    button.disabled = true;
    status.textContent = "道順を読み込み中…";
    const route = await resolveWalkLatLngs(segment);
    button.disabled = false;
    status.textContent = "";
    if (!walkDiagramVisible(itinerary)) return;
    if (route?.road !== true || !route.latlngs.every(([lat, lon]) =>
      Number.isFinite(lat) && Number.isFinite(lon) && walkDiagramPoint(lat, lon))) {
      status.textContent = "道順を取得できませんでした。もう一度お試しください。";
      return;
    }
    if (cache) latlngs = route.latlngs;
    openWalkDiagram(itinerary, segment, route.latlngs, button);
  });
  row.append(button, status);
}

let walkDiagramOpener = null;

function closeWalkDiagram() {
  closeWalkDirection();
  const modal = $("walk-diagram-modal");
  if (modal.hidden) return;
  modal.hidden = true;
  $("walk-diagram-content").replaceChildren();
  unlockBodyScroll();
  const opener = walkDiagramOpener;
  walkDiagramOpener = null;
  opener?.focus();
}

$("walk-diagram-close").addEventListener("click", closeWalkDiagram);

function openWalkDiagram(itinerary, { fromName, toName, toDescription, homeMinutes }, latlngs, opener) {
  const modal = $("walk-diagram-modal");
  if (!modal.hidden || !walkDiagramVisible(itinerary)) return;
  const entries = latlngs.length ? walkDiagramEntries(latlngs) : [];
  const straight = entries.length === 2;
  const list = element("ol", undefined, "walk-diagram-list");
  const endpoint = (name, description) => {
    const row = element("li", undefined, "walk-diagram-card walk-diagram-endpoint");
    const icon = element("span");
    const shape = description
      ? '<circle cx="12" cy="8" r="6"/><path d="M9 8h6m-3 6v8m-4 0h8"/>'
      : '<path d="M12 22S4 15 4 10a8 8 0 0 1 16 0c0 5-8 12-8 12Z"/><circle cx="12" cy="10" r="3"/>';
    icon.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shape}</svg>`;
    const label = element("div");
    label.append(element("strong", name));
    if (description) label.append(element("div", description, "guide-sub"));
    row.append(icon, label);
    return row;
  };
  if (entries.length && homeMinutes === undefined) {
    const meters = entries.slice(1).reduce((sum, { step }) => sum + step.metersFromPrev, 0);
    list.append(element("li", `降りてから 約${Math.ceil(meters / 80)}分 歩きます`, "walk-diagram-segment"));
  }
  list.append(endpoint(fromName, "ここで降ります"));
  const landmarks = [];
  for (const { step, point } of entries.slice(1)) {
    const minutes = Math.max(1, Math.ceil(step.metersFromPrev / 80));
    list.append(element("li", `${straight ? "まっすぐ " : ""}約${minutes}分 歩く`, "walk-diagram-segment"));
    if (step.type === "turn") {
      const right = step.direction === "right";
      const turn = element("li", undefined, "walk-diagram-card walk-diagram-turn");
      const arrow = element("span");
      const path = right ? "M5 19v-8h14m-5-5 5 5-5 5" : "M19 19v-8H5m5-5-5 5 5 5";
      arrow.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
      const label = element("span", right ? "右に曲がる" : "左に曲がる");
      landmarks.push({ point, label });
      turn.append(arrow, label);
      list.append(turn);
    }
  }
  if (entries.length || homeMinutes === undefined) list.append(endpoint(toName, toDescription));
  if (homeMinutes !== undefined) {
    list.append(element("li", `ここから自宅まで 約${homeMinutes}分`, "walk-diagram-segment"));
  }
  const content = $("walk-diagram-content");
  content.replaceChildren(list);
  if ((homeMinutes !== undefined || itinerary.simpleResult) && latlngs.length >= 2) {
    const direction = element("button", "方向あってる？", "walk-diagram-open");
    direction.type = "button";
    direction.addEventListener("click", () => openWalkDirection(latlngs, { fromName, toName }));
    content.append(direction);
  }
  if (homeMinutes !== undefined) {
    content.append(element("p", "最寄りのバス停から自宅までは道順が分からないため、方向ははっきりしません。", "guide-sub"));
  }
  if (latlngs.length >= 2) {
    const compass = element("button", "コンパスで方向を確認", "walk-diagram-open");
    compass.type = "button";
    compass.addEventListener("click", () => openWalkCompass(latlngs));
    content.append(compass);
  }
  walkDiagramOpener = opener;
  modal.hidden = false;
  lockBodyScroll();
  $("walk-diagram-close").focus();

  if (landmarks.length) {
    void loadPoiData().then(poiData => {
      if (!list.isConnected) return;
      for (const { point, label } of landmarks) {
        const landmark = walkDiagramLandmark(poiData, ...point);
        if (landmark) label.append(element("span", `（目印：${landmark}）`, "guide-sub"));
      }
    }).catch(() => {});
  }
}

// 徒歩の線の見た目：色は濃いオレンジ（#cf3a00）のまま、線の形は
// 徒歩だけ破線にして、バス・市電の実線と色に頼らず区別できるように
// する（市電A系統の赤と徒歩のオレンジは色覚によっては同系色に寄る
// ため。色覚点検 2026-12-07）。破線の刻みの長さで道なり／直線も
// 区別する：道なりは長い破線、直線（フォールバック）は短い破線。
function walkLineOptions(road) {
  return road
    ? { color: "#cf3a00", weight: 5, opacity: 0.95, dashArray: "12 8" }
    : { color: "#cf3a00", weight: 4, opacity: 0.9, dashArray: "6 8" };
}

// 雨雲レーダー（RainViewer の公開データ）。最新フレームのタイルを
// 半透明で重ね、もう一度押すと消す。取得に失敗した時はレイヤーを
// 足さず、状態欄で知らせる（地図自体はそのまま使える）。
// 地図ごとに操作部品と「今もその地図を見ているか」の判定が違うため、
// 部品一式を createRainRadar に渡して使い回す。対象は行き先まわりの
// 地図（places.js のモーダルで共用）と詳細画面の地図（map.js）。
const RAIN_RADAR_FAIL_MESSAGE = "雨雲レーダーを読み込めませんでした。";

function rainRadarTileUrl(frame) {
  return `https://tilecache.rainviewer.com${frame.path}/256/{z}/{x}/{y}/2/1_1.png`;
}

function rainRadarTimeLabel(timeSec) {
  const date = new Date(timeSec * 1000);
  return `${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}ごろの雨雲`;
}

async function fetchLatestRainFrame(fetchFn = fetch) {
  try {
    const response = await fetchFn("https://api.rainviewer.com/public/weather-maps.json");
    if (!response.ok) return null;
    const result = await response.json();
    const past = result?.radar?.past;
    if (!past?.length) return null;
    return past[past.length - 1];
  } catch {
    return null;
  }
}

// レーダーの付け外しの本体。host は地図ごとの差分：
// getMap＝重ね先の地図、stamp＝取得開始時点の「地図の世代」を表す値、
// isCurrent＝取得を待つ間に地図が閉じたり切り替わったりしていないか、
// button/time/legend＝操作部品、showFail/clearFail＝失敗の知らせ方。
function createRainRadar({ getMap, stamp, isCurrent, buttonId, timeId, legendId, showFail, clearFail }) {
  let layer = null;
  function clear() {
    layer?.remove();
    layer = null;
    const button = $(buttonId);
    if (button) button.setAttribute("aria-pressed", "false");
    const time = $(timeId);
    if (time) time.hidden = true;
    const legend = $(legendId);
    if (legend) legend.hidden = true;
  }
  async function toggle() {
    if (layer) {
      clear();
      return;
    }
    const button = $(buttonId);
    const token = stamp();
    button.disabled = true;
    const frame = await fetchLatestRainFrame();
    button.disabled = false;
    // 取得を待つ間に地図が閉じたり切り替わったりしていたら重ねない。
    if (!isCurrent(token)) return;
    const target = getMap();
    if (!frame || !target) {
      showFail();
      return;
    }
    clearFail();
    layer = L.tileLayer(rainRadarTileUrl(frame), {
      opacity: 0.65,
      zIndex: 2,
      // RainViewer の無料タイルはズーム7までしか無い。地図を拡大した
      // 時は7のタイルを引き伸ばして重ねる（雨雲の形を見る用途には
      // 足りる。プレビュー承認時にも伝えた割り切り）。
      maxNativeZoom: 7,
      attribution: '雨雲: <a href="https://www.rainviewer.com/">RainViewer</a>',
    }).addTo(target);
    button.setAttribute("aria-pressed", "true");
    const time = $(timeId);
    time.textContent = rainRadarTimeLabel(frame.time);
    time.hidden = false;
    $(legendId).hidden = false;
  }
  return { toggle, clear };
}

// 失敗の知らせは状態欄に出し、次の成功で消す（地図ごとに状態欄が
// 違うため、状態欄の要素を渡して組み立てる）。
function rainRadarStatusHost(statusId) {
  return {
    showFail() {
      const status = $(statusId);
      status.hidden = false;
      status.textContent = RAIN_RADAR_FAIL_MESSAGE;
    },
    clearFail() {
      const status = $(statusId);
      if (status.textContent === RAIN_RADAR_FAIL_MESSAGE) {
        status.hidden = true;
        status.textContent = "";
      }
    },
  };
}

// 行き先まわりの地図（行き方・場所・当番医・ピッカーで共用する
// モーダルの地図）。世代は placeMapRequest で見分ける。地図を閉じる・
// 別の地図を開く時の片付けは places.js の openPlaceMapModal /
// closePlaceMap から hideRainRadarUi を呼ぶ。
const placeRainRadar = createRainRadar({
  getMap: () => placeMap,
  stamp: () => placeMapRequest,
  isCurrent: token => token === placeMapRequest && !$("place-map-modal").hidden,
  buttonId: "place-map-radar-btn",
  timeId: "place-map-radar-time",
  legendId: "place-map-radar-legend",
  ...rainRadarStatusHost("place-map-status"),
});

function clearRainRadar() {
  placeRainRadar.clear();
}

// レーダーの操作部品ごと隠す。モーダルを開く時・閉じる時に呼ぶ。
function hideRainRadarUi() {
  clearRainRadar();
  const ui = $("place-map-radar-ui");
  if (ui) ui.hidden = true;
}

function toggleRainRadar() {
  return placeRainRadar.toggle();
}

// 詳細画面の地図。世代は便の切り替えで差し替わる routeRequest で
// 見分ける。地図を閉じる時の片付けは map.js の地図トグルから、
// 便を切り替える時は detail.js の showBus から clearDetailRainRadar
// を呼ぶ。
const detailRainRadar = createRainRadar({
  getMap: () => map,
  stamp: () => routeRequest,
  isCurrent: token => token === routeRequest && !$("map").hidden,
  buttonId: "map-radar-btn",
  timeId: "map-radar-time",
  legendId: "map-radar-legend",
  ...rainRadarStatusHost("detail-status"),
});

function toggleDetailRainRadar() {
  return detailRainRadar.toggle();
}

// レイヤーを外し、操作部品ごと隠す。詳細の地図を閉じる・便を
// 切り替える時に呼ぶ。
function clearDetailRainRadar() {
  detailRainRadar.clear();
  const ui = $("map-radar-ui");
  if (ui) ui.hidden = true;
}

// 案内の「地図で見る」。場所の地図・当番医の地図と同じモーダルと
// 地図インスタンスを使い回し、レイヤーだけ差し替える。徒歩の線は
// 道なりの取得を待ってから重ねる（閉じたり別の地図に切り替わった
// 後の応答は、モーダルを開いた回が同じかどうかで見分ける）。
async function openItineraryMap() {
  if (!currentItinerary) return;
  const { kind, item, walk } = currentItinerary;
  $("place-map-title").textContent = "行き方の地図";
  const status = $("place-map-status");
  status.hidden = true;
  status.textContent = "";
  const request = openPlaceMapModal();
  const ready = await ensureLeaflet();
  if (request !== placeMapRequest) return;
  if (!ready) {
    status.hidden = false;
    status.textContent = "地図を読み込めませんでした。";
    return;
  }
  await ensureGeo();
  if (request !== placeMapRequest) return;
  const model = itineraryMapModel(kind, item, walk, Date.now() / 1000);
  if (!model.pins.length && !model.busLines.length && !model.tramLines?.length) {
    status.hidden = false;
    status.textContent = "地図に出せる情報がありませんでした。";
    return;
  }
  if (!placeMap) {
    placeMap = L.map("place-map");
    // 左下の旗＋Leaflet 表記（prefix）は出さない。OSM のクレジットは残す。
    placeMap.attributionControl.setPrefix("");
    placeMapTileLayer().addTo(placeMap);
  }
  placeMapLayer?.remove();
  const group = L.layerGroup();
  const bounds = [];
  const lines = [...model.busLines.map(points => ({ points, color: "#0b5fff" })), ...(model.tramLines ?? [])];
  for (const { points, color } of lines) {
    // 詳細画面の地図と同じく、白い縁取りを下に敷いて青の実線にする。
    L.polyline(points, { color: "#ffffff", weight: 9, opacity: 0.85 }).addTo(group);
    L.polyline(points, { color, weight: 5 }).addTo(group);
    bounds.push(...points);
  }
  for (const pin of model.pins) {
    bounds.push([pin.lat, pin.lon]);
    if (pin.role === "dest") {
      L.marker([pin.lat, pin.lon], {
        icon: L.divIcon({
          className: "",
          html: '<div class="place-pin-wrap"><span class="place-pin">行き先</span><span class="place-pin-mark"></span></div>',
          iconSize: [40, 54],
          iconAnchor: [20, 54],
        }),
      }).addTo(group).bindTooltip(element("span", pin.name),
        { permanent: true, direction: "bottom", offset: [0, 8], className: "stop-label" });
    } else {
      L.marker([pin.lat, pin.lon], {
        icon: stopPinIcon(pin.role === "board" ? "boarding" : "end"),
      }).addTo(group).bindTooltip(element("span", pin.name),
        { permanent: true, direction: "top", offset: [0, pin.role === "board" ? -13 : -11], className: "stop-label" });
    }
  }
  for (const walkSeg of model.walks) {
    if (walkSeg.from && walkSeg.to) bounds.push(walkSeg.from, walkSeg.to);
  }
  placeMapLayer = group.addTo(placeMap);
  placeMap.invalidateSize();
  // 雨雲ボタンを出す（各地図を開く側で揃える）。
  $("place-map-radar-ui").hidden = false;
  if (bounds.length) {
    placeMap.fitBounds(L.latLngBounds(bounds), { padding: [35, 35], maxZoom: 16 });
  }
  const drawWalk = async walkSeg => {
    const resolved = await resolveWalkLatLngs(walkSeg);
    if (!resolved || request !== placeMapRequest) return;
    L.polyline(resolved.latlngs, walkLineOptions(resolved.road)).addTo(group);
    if (!resolved.road) {
      status.hidden = false;
      status.textContent = "徒歩の道なりを取得できないため、直線で表示しています。";
    }
  };
  for (const walkSeg of model.walks) {
    if (!walkSeg.origin) void drawWalk(walkSeg);
  }
  // 出発側の徒歩は、始点の現在地が取れてから線を引く（取れない・
  // 許可されない時は静かに引かない。場所の地図の現在地と同じ流儀）。
  const originWalk = model.walks.find(walkSeg => walkSeg.origin);
  if (originWalk) {
    void currentPosition().then(position => {
      if (!position || request !== placeMapRequest) return;
      L.marker([position.lat, position.lon], { icon: mePinIcon() })
        .addTo(group).bindTooltip("現在地", { direction: "top", offset: [0, -10], className: "stop-label" });
      originWalk.from = [position.lat, position.lon];
      void drawWalk(originWalk);
    });
  }
}

// 徒歩カード（「歩くと 約○分・約○m です」）から開く、歩く道だけの地図。
// 行き方の地図と同じモーダル・同じ地図インスタンスを使い回し、
// レイヤーだけ差し替える。両端は開いた時点で確定しているので
// 画角は最初に一度だけ合わせ、道なりの取得（非同期）は世代を
// 見分けて線を重ねるだけにする（後から画角は動かさない）。
// 道なりが取れなければ直線の破線に倒す（行き方の地図と同じ）。
async function openWalkRouteMap(walkRoute) {
  const { from, to, fromName, toName } = walkRoute;
  $("place-map-title").textContent = "歩く道の地図";
  const status = $("place-map-status");
  status.hidden = true;
  status.textContent = "";
  const request = openPlaceMapModal();
  const ready = await ensureLeaflet();
  if (request !== placeMapRequest) return;
  if (!ready) {
    status.hidden = false;
    status.textContent = "地図を読み込めませんでした。";
    return;
  }
  ensurePlaceMap();
  placeMapLayer?.remove();
  const group = L.layerGroup();
  if (fromName === "現在地") {
    L.marker(from, { icon: mePinIcon() }).addTo(group)
      .bindTooltip("現在地", { permanent: true, direction: "top", offset: [0, -10], className: "stop-label" });
  } else {
    L.marker(from, { icon: stopPinIcon("boarding") }).addTo(group)
      .bindTooltip(element("span", fromName),
        { permanent: true, direction: "top", offset: [0, -13], className: "stop-label" });
  }
  L.marker(to, {
    icon: L.divIcon({
      className: "",
      html: '<div class="place-pin-wrap"><span class="place-pin">行き先</span><span class="place-pin-mark"></span></div>',
      iconSize: [40, 54],
      iconAnchor: [20, 54],
    }),
  }).addTo(group).bindTooltip(element("span", toName),
    { permanent: true, direction: "bottom", offset: [0, 8], className: "stop-label" });
  placeMapLayer = group.addTo(placeMap);
  placeMap.invalidateSize();
  // 雨雲ボタンを出す（各地図を開く側で揃える）。
  $("place-map-radar-ui").hidden = false;
  placeMap.fitBounds(L.latLngBounds([from, to]), { padding: [35, 35], maxZoom: 16 });
  const resolved = await resolveWalkLatLngs({ from, to });
  if (!resolved || request !== placeMapRequest) return;
  L.polyline(resolved.latlngs, walkLineOptions(resolved.road)).addTo(group);
  if (!resolved.road) {
    status.hidden = false;
    status.textContent = "徒歩の道なりを取得できないため、直線で表示しています。";
  }
}

// 案内の手順（itineraryGuideSteps）を、乗り換え込みの時刻表の行に
// 展開する。各バス区間は、乗るバス停から降りるバス停までの経由を
// すべて並べ、区間の間には乗り換え・徒歩の区切り行を挟む。
// 戻り値は { rows, legs }。rows は { time, title, sub, row, link, walk,
// tram（市電に乗る行か。点の位置に市電のマークを出す）} の
// 並びで、row は "board"（乗車）／"stop"（経由）／"alight"（降車）／
// "divider"（乗り換え・徒歩の区切り）／"dest"（徒歩の到着）。
// link はその行から次の行への区間の種類（"bus"／"walk"／"break"）で、
// 縦線の切り替えに使う。legs は運賃の目安用に、復元できた区間と
// 降りる停留所の組。時刻は案内と同じ時刻表ベースでそろえる。
function itineraryDetailPlan(kind, item, walk) {
  const steps = itineraryGuideSteps(kind, item, walk, Date.now() / 1000);
  const rows = [];
  const legs = [];
  let pending = null;
  const closeSegment = alightStep => {
    const { bus, step } = pending;
    pending = null;
    rows.push({ time: step.time, title: step.head, sub: step.sub, row: "board", link: "bus", tram: !!step.leg.tram });
    const leg = step.leg;
    if (leg.tram) {
      legs.push({ tram: leg.tram });
      for (const [idx, arrival] of leg.calls.slice(leg.from + 1, leg.to)) {
        rows.push({ time: leg.start + arrival, title: leg.tram.stops[idx].name,
          sub: null, row: "stop", link: "bus" });
      }
    } else if (bus) {
      legs.push({ bus, alightName: alightStep.alightName, alightPosition: leg.alightPosition });
      const calls = data.trips[bus.index];
      // 降りる停留所の位置は、乗車位置より後ろで最初に同名になる停車。
      // 見つからなければ終点を降車位置とする。
      let alightPosition = leg.alightPosition ?? calls.length - 1;
      for (let position = bus.position + 1; leg.alightPosition === undefined && position < calls.length; position++) {
        if (data.stops[calls[position][0]].name === alightStep.alightName) {
          alightPosition = position;
          break;
        }
      }
      for (let position = bus.position + 1; position < alightPosition; position++) {
        rows.push({
          time: bus.day.start + calls[position][1] * 60,
          title: data.stops[calls[position][0]].name, sub: null, row: "stop", link: "bus",
        });
      }
    }
    rows.push({ time: alightStep.time, title: alightStep.head, sub: alightStep.sub, row: "alight", link: alightStep.link, walk: alightStep.walk });
  };
  for (const step of steps) {
    if (step.leg) {
      pending = { bus: itineraryLegBus(step.leg), step };
    } else if (step.alightName && pending) {
      closeSegment(step);
    } else if (!step.stop) {
      rows.push({ time: null, title: step.head, sub: step.sub, row: "divider", link: step.link, divider: step.divider, walk: step.walk, caution: step.caution });
    } else {
      rows.push({ time: step.time, title: step.head, sub: step.sub, row: "dest", link: step.link });
    }
  }
  if (pending) {
    // 降りる行が手順に続かない形は想定しないが、区間を落とさず
    // 乗車行だけでも出す。
    rows.push({ time: pending.step.time, title: pending.step.head, sub: pending.step.sub, row: "board", link: "bus", tram: !!pending.step.leg.tram });
  }
  return { rows, legs };
}

// 全体の時刻表を開いた時の戻り先（案内でのスクロール位置）と、
// 運賃の目安を出すための区間の組。
let itinDetailReturn = null;
let itinDetailFareLegs = [];

function renderItinDetailFare() {
  const fareEl = $("itin-detail-fare");
  if (!fareEl) return; // 古い画面との混在時は運賃表示だけ休む
  const section = $("itin-detail");
  const text = section && !section.hidden && itinDetailFareLegs.length
    ? itineraryFareText(itinDetailFareLegs) : null;
  if (text === null) {
    fareEl.hidden = true;
    return;
  }
  fareEl.textContent = text;
  fareEl.hidden = false;
}

// 案内の区間から、その行き方全体の時刻表（乗り換え込み）を開く。
// 区間ごとの単独詳細ではなく、出発から到着までを1本につながった
// 経由リストで見せる。見た目は詳細画面・案内と同じ .route-list で、
// 乗り換えでは縦線を切り、徒歩の区間は点線にする。
function showItineraryDetail() {
  const section = $("itin-detail");
  if (!section || !currentItinerary) return;
  const { kind, item, walk } = currentItinerary;
  const plan = itineraryDetailPlan(kind, item, walk);
  itinDetailFareLegs = plan.legs;
  itinDetailReturn = { scrollY: window.scrollY };
  $("itin-detail-title").textContent = $("itinerary-title").textContent;
  $("itin-detail-sub").textContent = $("itinerary-sub").textContent;
  const list = $("itin-detail-list");
  list.replaceChildren();
  const now = Date.now() / 1000;
  let prevLi = null;
  let prevLink = null;
  let lineStartPending = false;
  // 日付の印は日が変わる行にだけ付ける（毎行は付けない）。
  const nextDayPrefixOf = dayPrefixSequence(now);
  for (const row of plan.rows) {
    const li = element("li");
    if (row.row === "divider") {
      li.classList.add("itin-divider", row.divider === "walk" ? "itin-walk" : "itin-break");
    }
    if (row.row === "board") li.classList.add("boarding");
    if (prevLi && prevLink === "walk") {
      prevLi.classList.add("seg-walk-out");
      if (row.row !== "divider") li.classList.add("seg-walk-in");
    }
    if (prevLi && prevLink === "break") {
      prevLi.classList.add("line-end");
      lineStartPending = true;
    }
    if (lineStartPending && row.row !== "divider") {
      li.classList.add("line-start");
      lineStartPending = false;
    }
    const prefix = row.time !== null ? nextDayPrefixOf(row.time) : "";
    li.append(element("time", row.time !== null ? timeText(row.time) : ""));
    li.append(timelineDot(row.walk, row.tram));
    const main = element("span", undefined, "tl-main");
    main.append(element("span", `${prefix}${row.title}`, "tl-name"));
    if (row.sub) main.append(element("span", row.sub, "guide-sub"));
    if (row.caution) main.append(element("span", row.caution, "guide-caution"));
    li.append(main);
    list.append(li);
    prevLi = li;
    prevLink = row.link;
  }
  renderItinDetailFare();
  // 運賃データは遅延読み込み。届いたら目安を出し直す（案内と同じ）。
  void ensureFareIndex().then(() => renderItinDetailFare());
  $("itinerary").hidden = true;
  section.hidden = false;
  $("itin-detail-title").focus();
  section.scrollIntoView({ block: "start" });
}

// 全体の時刻表を閉じて、同じ旅程の案内に戻る。案内の内容は DOM に
// 残っているのでそのまま再表示し、スクロール位置も戻す。
function closeItineraryDetail() {
  const back = itinDetailReturn;
  itinDetailReturn = null;
  const section = $("itin-detail");
  if (section) section.hidden = true;
  $("itinerary").hidden = false;
  window.scrollTo(0, back?.scrollY ?? 0);
  $("itinerary-title").focus();
}

// 案内を開いている間、最初のバスの「今ここ」を運行情報の更新に
// 合わせて最新化する（renderRealtime から呼ばれる）。案内が閉じて
// いれば何もしない。根拠（運行情報）が無くなれば隠し、届けば出す。
function refreshItineraryLive() {
  if (!itineraryLive || $("itinerary").hidden) return;
  const bus = itineraryLegBus(itineraryLive.leg);
  const text = bus ? simplePositionText(bus) ?? "" : "";
  itineraryLive.el.textContent = text;
  itineraryLive.el.hidden = !text;
}

// 降りるバス停（名前）から目的地の場所まで歩く時間（分）。場所の
// 座標と同名バス停の座標から常時計算する。行き先が場所である限り、
// 徒歩圏の名簿（500m以内）に無いバス停で降りる旅程でも、案内が
// バス停で終わらず目的地まで届くようにするための要（A0）。座標が
// 取れないバス停は名簿の距離に頼り、それも無ければ undefined
// （徒歩は付けない）。徒歩の換算は他の表示と同じ 80m/分。
function destWalkMinutes(stopName, destination) {
  const place = destination?.place;
  const placeLat = Number(place?.lat);
  const placeLon = Number(place?.lon);
  let distance;
  if (Number.isFinite(placeLat) && Number.isFinite(placeLon)) {
    for (const id of stopsByName.get(stopName) ?? []) {
      const stop = stopsById.get(id);
      if (!stop || !Number.isFinite(stop.lat) || !Number.isFinite(stop.lon)) continue;
      const candidate = distanceMeters(placeLat, placeLon, stop);
      if (distance === undefined || candidate < distance) distance = candidate;
    }
  }
  if (distance === undefined) distance = destination?.walkByName.get(stopName);
  return distance === undefined ? undefined : Math.max(1, Math.ceil(distance / 80));
}

// 1つの出発地×到着側バス停群の組み合わせで、直通と乗り換えを
// 1つの一覧に混ぜた旅程カードを作る。到着時刻の逆算が有効な時は、
// 締切までに着く便だけを締切に近い順にする。marks は代替の組み合わせで
// 見つけた時に付ける徒歩の注記（出発バス停までの徒歩）。到着バス停
// から目的地までの徒歩は、行き先が場所なら destWalkMinutes で常時
// 埋める（marks には依存しない）。
async function collectRouteCards(originName, destinationIds, now, deadline, marks, destination, isCurrent, withLive = false) {
  const originIds = stopsByName.get(originName) ?? [];
  const staged = marks.stageTrips && deadline === null && withLive === false;
  if (!staged) {
    const pending = ensureStopDepartures(originIds);
    if ((pending && !await pending) || !isCurrent()) return [];
  }

  const cards = [];
  const mark = candidate => {
    if (marks.walkOriginMinutes) candidate.walkOriginMinutes = marks.walkOriginMinutes;
    const walkDest = destWalkMinutes(candidate.arrStopName, destination);
    if (walkDest !== undefined) candidate.walkDestMinutes = walkDest;
    // 候補が属する行き先を候補自身に持たせる。案内・共有・地図は
    // 全体の行き先（routeDestination）ではなくこちらを見る（帰りの
    // 候補は行き先が場所ではなくバス停になるため）。
    candidate.destination = destination;
    return candidate;
  };
  // 代替の出発バス停（徒歩圏）を使う組み合わせでは、歩いて着く前に
  // 出てしまう便は候補にしない。now は探索の起点時刻（出発時刻の
  // 指定があればその時刻、いま探す場合は現在時刻）。
  const earliest = marks.walkOriginMinutes ? now + marks.walkOriginMinutes * 60 : null;
  // 到着側のバス停から目的地まで歩く時間（秒）。距離が分からない
  // バス停は 0 とし、候補を落とさない。
  const destWalkSeconds = stopName => {
    const minutes = destWalkMinutes(stopName, destination);
    return minutes === undefined ? 0 : minutes * 60;
  };
  const directs = [];
  function addDirectCard(candidate) {
    candidate.destIds = destinationIds;
    directs.push(candidate);
    cards.push({
      arr: candidate.arr, dep: candidate.dep, dayStart: candidate.dayStart,
      arrStopName: candidate.arrStopName, kind: "direct", candidate,
      node: directCard(mark(candidate), now),
    });
  }

  function addTransferCard(candidate, excludedByDirect) {
    const arrivalWithWalk = candidate.destArrival + destWalkSeconds(candidate.arrStopName);
    // 乗り換え地点から歩く方が早い場合は、その到着時刻で直通便と比べる。
    const walk = transferWalkOption(candidate, destination);
    const walkIsFaster = walk && walk.total < arrivalWithWalk;
    if (excludedByDirect(candidate.dep1, walkIsFaster ? walk.total : arrivalWithWalk)) return;
    if (walkIsFaster) {
      cards.push({
        arr: walk.total, dep: candidate.dep1, dayStart: candidate.dayStart,
        arrStopName: "", kind: "walk", candidate, walk,
        node: walkTransferCard(mark(candidate), walk, now),
      });
      return;
    }
    cards.push({
      arr: candidate.destArrival, dep: candidate.dep1, dayStart: candidate.dayStart,
      arrStopName: candidate.arrStopName, kind: "transfer", candidate,
      node: transferCard(mark(candidate), now),
    });
  }

  if (deadline !== null) {
    // 徒歩の条件は arriveByOptions の中で件数を絞る前に適用される
    // （ここで改めて落とすと、徒歩込みで間に合う便が先に絞られて
    // 消える。レビュー第5弾・中3）。
    for (const candidate of arriveByOptions(originName, destinationIds, deadline, now,
      { earliest, destWalkSeconds, withLive })) {
      addDirectCard(candidate);
    }
    const arrivalLimit = stopName => deadline - destWalkSeconds(stopName);
    // 直通のどれか1本でも「同じか遅く出発して、同じか早く目的地に
    // 着ける（徒歩込み）」ものがあれば、その候補は直通に劣るので
    // 出さない。直通より遅く出られる・早く着ける候補は残す。
    const dominatedByDirect = (dep, total) => directs.some(direct => direct.dep >= dep &&
      direct.arr + destWalkSeconds(direct.arrStopName) <= total);
    for (const transfer of await transferOptions(originName, destinationIds, earliest ?? now, deadline, arrivalLimit, isCurrent, withLive, destWalkSeconds)) {
      if (!isCurrent()) return [];
      addTransferCard(transfer, dominatedByDirect);
    }
    cards.sort((a, b) => b.dep - a.dep);
  } else {
    let candidates;
    let horizon;
    for (const hours of staged ? [3, 6, 12, 24, "horizon", Infinity] : [Infinity]) {
      const end = hours === "horizon" ? horizon : now + hours * 3600;
      if (staged) {
        const pending = ensureRouteTripsWindow(originIds, now, end);
        if ((pending && !await pending) || !isCurrent()) return [];
      }
      candidates = directOptions(originName, destinationIds, earliest ?? now, withLive, destWalkSeconds);
      // now より前の便は候補外。未取得の候補は end より後に出発するので、
      // 8件目が end までに到着するなら上位8件は変わらない。
      if (end === Infinity || (candidates.length >= 8 && candidates[7].arr <= end)) break;
      // 初回の時刻表取得後に算出。最終発車まで取得すれば8件未満でも全候補が揃う。
      if (horizon === undefined) horizon = routeTripsHorizon(originIds, now);
      if (end >= horizon) break;
    }
    for (const candidate of candidates) {
      if (earliest !== null && candidate.dep < earliest) continue;
      addDirectCard(candidate);
    }
    // 直通で最も早く目的地に着ける時刻（バス停から目的地までの徒歩
    // 込み）。それより遅く着く乗り換えは直通に劣るので出さない。
    // 直通が無い時は従来どおり乗り換えを出す。
    let bestDirectTotal = Infinity;
    for (const direct of directs) {
      bestDirectTotal = Math.min(bestDirectTotal,
        direct.arr + destWalkSeconds(direct.arrStopName));
    }
    const arrivesAfterBestDirect = (dep, total) => total > bestDirectTotal;
    for (const transfer of await transferOptions(originName, destinationIds, earliest ?? now, null, undefined, isCurrent, withLive, destWalkSeconds)) {
      if (!isCurrent()) return [];
      if (earliest !== null && transfer.dep1 < earliest) continue;
      addTransferCard(transfer, arrivesAfterBestDirect);
    }
    cards.sort((a, b) => a.arr - b.arr);
  }
  return cards;
}

// 指定時刻までに着く便が無い時（到着指定で候補0件）の「いちばん
// 近い便」を探す。collectRouteCards の到着指定と同じ材料・同じ
// 物差しで、目的地まで（降りてからの徒歩込み）の到着が指定時刻
// より後になる便を、種類（直通・乗り換え・歩く案）を混ぜて到着が
// 早い順に返す。呼び出し側は「間に合いません」と明示して先頭の
// 1件だけを出す。乗り換え地点で降りて歩く案だけは、歩けば指定
// 時刻に間に合うことがありうるため、その場合は到着が指定時刻
// 以内でも候補に含める（呼び出し側が見出しを使い分ける）。
async function nearestMissCards(originName, destinationIds, now, deadline, marks, destination, isCurrent, withLive = false) {
  const pending = ensureStopDepartures(stopsByName.get(originName) ?? []);
  if ((pending && !await pending) || !isCurrent()) return [];
  const mark = candidate => {
    if (marks.walkOriginMinutes) candidate.walkOriginMinutes = marks.walkOriginMinutes;
    const walkDest = destWalkMinutes(candidate.arrStopName, destination);
    if (walkDest !== undefined) candidate.walkDestMinutes = walkDest;
    candidate.destination = destination;
    return candidate;
  };
  const earliest = marks.walkOriginMinutes ? now + marks.walkOriginMinutes * 60 : null;
  const destWalkSeconds = stopName => {
    const minutes = destWalkMinutes(stopName, destination);
    return minutes === undefined ? 0 : minutes * 60;
  };
  const cards = [];
  const directs = [];
  for (const candidate of afterDeadlineOptions(originName, destinationIds, deadline, now,
    { earliest, destWalkSeconds, withLive })) {
    candidate.destIds = destinationIds;
    directs.push(candidate);
    cards.push({ arr: candidate.arr, dep: candidate.dep, dayStart: candidate.dayStart, arrStopName: candidate.arrStopName, kind: "direct", candidate, node: directCard(mark(candidate), now) });
  }
  const dominatedByDirect = (dep, total) => directs.some(c => c.dep >= dep &&
    c.arr + destWalkSeconds(c.arrStopName) <= total);
  // 乗り換えは、指定時刻の3時間前から出る便を起点に探す（市内の
  // 乗り換え旅程はその範囲に収まる）。
  const anchor = Math.max(earliest ?? now, deadline - 3 * 3600);
  for (const t of await transferOptions(originName, destinationIds, anchor, null, undefined, isCurrent, withLive, destWalkSeconds)) {
    if (!isCurrent()) return [];
    const total = t.destArrival + destWalkSeconds(t.arrStopName);
    if (total <= deadline) continue;
    const walk = transferWalkOption(t, destination);
    if (walk && walk.total < total) {
      if (dominatedByDirect(t.dep1, walk.total)) continue;
      cards.push({ arr: walk.total, dep: t.dep1, dayStart: t.dayStart, arrStopName: "", kind: "walk", candidate: t, walk, node: walkTransferCard(mark(t), walk, now) });
      continue;
    }
    if (dominatedByDirect(t.dep1, total)) continue;
    cards.push({ arr: t.destArrival, dep: t.dep1, dayStart: t.dayStart, arrStopName: t.arrStopName, kind: "transfer", candidate: t, node: transferCard(mark(t), now) });
  }
  cards.sort((a, b) => routeCardArrival(a) - routeCardArrival(b));
  return cards;
}

const tramScheduleNote = "市電の時刻は時刻表どおりです。遅れは反映されません。";
const tramAttribution = "市電データ：熊本市交通局（CC BY 2.1 JP）";
const tramPreference = "kumamoto-bus-include-tram";
const tramToggle = $("route-tram-toggle");
const directPreference = "kumamoto-bus-direct-only";
const directToggle = $("route-direct-toggle");
let tramRequest = null;

function routeDirectOnly() {
  return directToggle?.getAttribute("aria-pressed") === "true" && !document.body.classList.contains("simple-mode");
}

function routeIncludesTram() {
  return tramToggle?.getAttribute("aria-pressed") === "true" && !document.body.classList.contains("simple-mode");
}

function loadTram() {
  if (!tramRequest) tramRequest = fetch("/tram.json", { cache: "no-cache" })
    .then(response => {
      if (!response.ok) throw new Error("tram timetable unavailable");
      return response.json();
    }).catch(() => {
      tramRequest = null;
      return null;
    });
  return tramRequest;
}

function tramLineLabel(leg) {
  return `市電 ${leg.tram.routes[leg.route][0]} ／ ${leg.head}行き`;
}

function tramRouteLine(leg) {
  if (!leg.tram) return element("p", routeLineLabel(leg.bus.route, leg.bus.head), "line");
  const line = element("p", undefined, "line");
  const chip = element("span", "", "tram-color");
  chip.style.backgroundColor = leg.tram.routes[leg.route][1];
  chip.setAttribute("aria-hidden", "true");
  line.append(chip, tramLineLabel(leg));
  return line;
}

function addTramTags(card) {
  const tags = element("p", undefined, "tram-tags");
  tags.append(element("span", "市電", "itin-tag"), element("small", "時刻表のみ", "muted"));
  card.prepend(tags);
}

async function routeCardsWithTram(cards, originName, destinationIds, now, deadline, marks,
  destination, isCurrent, originPoint) {
  const [tram, search] = await Promise.all([loadTram(), import("/js/tram.js").catch(() => null)]);
  if (!isCurrent()) return [];
  const tramCards = tram && search ? await search.collectTramCards(tram, originName, destinationIds, now,
    deadline, marks, destination, isCurrent, originPoint) : [];
  return [...cards, ...tramCards].sort((a, b) => routeCardArrival(a) - routeCardArrival(b));
}

function routeCardDeparture(card) {
  return card.dep - (card.candidate.walkOriginMinutes ?? 0) * 60;
}

function routeCardArrival(card) {
  return card.total ?? (card.arr + (card.kind === "walk" ? 0 : (card.candidate.walkDestMinutes ?? 0) * 60));
}

// 市電と比較する便のうち、画面に近いバス便の運行情報を取得する。
function refreshRouteBusTimes(cards, isCurrent) {
  const buses = cards.slice(0, 12).flatMap(({ candidate }) =>
    [candidate.ride1?.bus, candidate.ride2?.bus].filter(Boolean));
  const ids = [...new Set(buses.flatMap(bus => (tripMap[bus.index] ?? []).map(([id]) => id)))];
  if (!ids.length) return;
  const before = buses.map(bus => currentTrip(bus).trip);
  void refreshRealtime(ids).then(() => {
    if (!isCurrent() || !routeIncludesTram() || !$("itinerary").hidden || !$("itin-detail").hidden) return;
    if (buses.some((bus, i) => currentTrip(bus).trip !== before[i])) void renderRouteResults(false);
  });
}

function routeTramDisplay(cards, enabled) {
  if (enabled && cards.length) {
    const fastest = cards.reduce((best, card) => routeCardArrival(card) < routeCardArrival(best) ? card : best);
    fastest.node.prepend(element("p", "最速", "itin-fastest"));
  }
  return cards.some(card => card.candidate?.hasTram);
}

// 出発地の座標。現在地の時は GPS の座標、バス停名で選んだ時は
// そのバス停（同名の先頭）の座標を使う。
function routeOriginPoint(source = routeOrigin) {
  if (!source) return null;
  if (Number.isFinite(source.lat) && Number.isFinite(source.lon)) {
    return { lat: source.lat, lon: source.lon };
  }
  for (const id of stopsByName.get(source.name) ?? []) {
    const stop = stopsById.get(id);
    if (stop && Number.isFinite(stop.lat) && Number.isFinite(stop.lon)) {
      return { lat: stop.lat, lon: stop.lon };
    }
  }
  return null;
}

// 徒歩の目安カード。行き先が近く（徒歩20分以内）、歩いた方が
// 一番早いバス旅程（降車バス停から目的地までの徒歩込み）と同等か
// 早く着ける時だけ出す。それ以外は何も出さない。
// 徒歩時間の換算は他の表示と同じ 80m/分。
// カード自体がボタンになっていて、押すと出発地から行き先までの
// 歩く道を地図で見られる（近さだけ言われても、どっちへ歩けば
// いいか分からないため。本人の指摘 2026-12-08）。
// 文言は事実（歩く時間と距離）だけを出し、「早い」「おすすめ」の
// 含みは持たせない（バスのアプリが歩きを推す形にしない。
// 本人の決定 2026-12-08）。
function walkCard(now, cards) {
  const place = routeDestination?.place;
  const origin = routeOriginPoint();
  if (!place || !origin) return null;
  const placeLat = Number(place.lat);
  const placeLon = Number(place.lon);
  if (!Number.isFinite(placeLat) || !Number.isFinite(placeLon)) return null;
  const distance = distanceMeters(origin.lat, origin.lon, { lat: placeLat, lon: placeLon });
  const walkMinutes = Math.max(1, Math.ceil(distance / 80));
  if (walkMinutes > 20) return null;
  const walkArrival = now + distance / 80 * 60;
  let earliestBus = Infinity;
  for (const card of cards) {
    if (card.total !== undefined) {
      earliestBus = Math.min(earliestBus, card.total);
      continue;
    }
    const tailMinutes = destWalkMinutes(card.arrStopName, routeDestination);
    const tail = tailMinutes === undefined ? 0 : tailMinutes * 60;
    earliestBus = Math.min(earliestBus, card.arr + tail);
  }
  if (!Number.isFinite(earliestBus) || walkArrival > earliestBus) return null;
  const label = `歩くと 約${walkMinutes}分・約${Math.round(distance)}m です`;
  if (routeDestination.privateHome) return element("p", label, "walk-card");
  const walkRoute = {
    from: [origin.lat, origin.lon],
    to: [placeLat, placeLon],
    fromName: routeOrigin.geo ? "現在地" : routeOrigin.name,
    toName: placeShortLabel(place).main || "行き先",
  };
  const card = button(
    label,
    () => { void openWalkRouteMap(walkRoute); });
  card.classList.add("walk-card");
  card.append(element("span", "歩く道を地図で見る ›", "walk-card-hint"));
  return card;
}

// 熊本市内の主なタクシー会社の配車電話番号（各社の公式サイトで確認）。
// 予約システムとの連携ではなく、タップで電話がかけられる一覧として出す。
const TAXI_COMPANIES = [
  ["熊本タクシー", "096-379-2255"],
  ["第一交通グループ（熊本市）", "096-354-2222"],
  ["タクシーコール熊本（肥後交通グループ）", "096-368-3131"],
  ["熊本交通", "096-369-6868"],
];

// 熊本交通圏の普通車タクシー運賃（九州運輸局認可の上限運賃）から
// 目安を出す。初乗りは最初の1.3kmまで700円、以降は347mごとに100円。
// アプリ内の距離は直線距離なので、道なりの走行距離として1.3倍して
// 計算する（あくまで目安）。
function taxiFareEstimate(straightMeters) {
  const roadMeters = straightMeters * 1.3;
  if (roadMeters <= 1300) return 700;
  return 700 + Math.ceil((roadMeters - 1300) / 347) * 100;
}

// [from, until) の間に発車する直通便で最も早いものを返す（終バス
// パネルの「明日の始発」用）。data.trips は呼び出し側で読み込み済み。
function firstDirectDeparture(originName, destinationIds, from, until) {
  const originIds = stopsByName.get(originName) ?? [];
  if (!originIds.length || !destinationIds.size) return null;
  const days = [serviceDay(from - daySeconds), serviceDay(from)];
  let best = null;
  for (const id of originIds) {
    for (const [group, rows] of Object.entries(data.times[id] ?? {})) {
      const runningDays = days.filter(day => runsOn(data.groups[group], day));
      if (!runningDays.length) continue;
      for (const [minutes, route, head, index] of rows) {
        const calls = data.trips[index];
        if (!calls) continue;
        const position = calls.findIndex(([stopIndex, time]) =>
          data.stops[stopIndex].id === id && time === minutes);
        if (position < 0) continue;
        const alightPosition = directAlightPosition(calls, position, destinationIds, originIds, group, index);
        if (alightPosition < 0) continue;
        for (const day of runningDays) {
          const dep = day.start + minutes * 60;
          if (dep < from || dep >= until) continue;
          if (!best || dep < best.dep) best = { dep, route, head };
        }
      }
    }
  }
  return best;
}

// 明日の最初の便（直通・乗り換え）を探す。見つからなければ null。
// 乗り換えは transferOptions の対象が「起点から3時間以内」の便だけ
// なので、明日の始発がもっと遅い便でも拾えるよう、3時間ずつ窓を
// ずらしながら探す（最初に見つかった窓の便が最も早い乗り換え）。
async function firstBusTomorrow(originName, destinationIds, isCurrent, now) {
  const midnight = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  const from = midnight + daySeconds;
  const until = from + daySeconds;
  const originIds = stopsByName.get(originName) ?? [];
  let best = null;
  for (let start = from; start < until; start += 3 * 3600) {
    const end = start + 3 * 3600;
    const pending = ensureRouteTripsWindow(originIds, from, end, { start, exclusive: true });
    if ((pending && !await pending) || !isCurrent()) return null;
    best = firstDirectDeparture(originName, destinationIds, from, until);
    // 取得済みの別の便が先に見つかっても、その発車時刻まで調べる。
    if (best && best.dep < end) break;
  }
  for (let start = from; start < until && (!best || start < best.dep); start += 3 * 3600) {
    const options = await transferOptions(originName, destinationIds, start, null, undefined, isCurrent);
    if (!isCurrent()) return null;
    for (const t of options) {
      if (t.dep1 < from || t.dep1 >= until) continue;
      if (!best || t.dep1 < best.dep) best = { dep: t.dep1, route: t.route1, head: t.head1 };
    }
    if (options.length) break;
  }
  return best;
}

// 終バスを逃した時の次善策パネル。今日の便がもう無い時だけ、行き方
// リストの所に出す。明日の始発が見つからない行き方（運行のない
// 組み合わせ）では出さない。徒歩・タクシーは出発地と行き先の座標が
// 分かる時だけ添える（徒歩カードの「歩いた方が早い」表示とは別物で、
// こちらは距離が長くても出す）。
async function lastBusPanel(attempts, destination, isCurrent, now, origin = routeOriginPoint()) {
  let first = null;
  for (const attempt of attempts) {
    first = await firstBusTomorrow(attempt.originName, attempt.destinationIds, isCurrent, now);
    if (!isCurrent()) return null;
    if (first) { first.originName = attempt.originName; break; }
  }
  if (!first) return null;
  const panel = element("article", undefined, "bus lastbus-card");
  panel.append(element("p", "今日のバスは終わりました", "lastbus-title"));
  // 明日の始発が主役。時刻を大きく出し、発バス停と系統・行き先を添える。
  const hero = element("div", undefined, "lastbus-hero");
  hero.append(element("div", "明日の始発", "lastbus-hero-label"));
  const heroMain = element("div", undefined, "lastbus-hero-main");
  heroMain.append(element("span", timeText(first.dep), "lastbus-hero-time"));
  heroMain.append(element("span", `${first.originName} 発`, "lastbus-hero-from"));
  hero.append(heroMain);
  hero.append(element("div", routeLineLabel(first.route, first.head), "lastbus-hero-route"));
  panel.append(hero);
  const place = destination?.place;
  const placeLat = Number(place?.lat);
  const placeLon = Number(place?.lon);
  if (origin && Number.isFinite(placeLat) && Number.isFinite(placeLon)) {
    const distance = distanceMeters(origin.lat, origin.lon, { lat: placeLat, lon: placeLon });
    const walkMinutes = Math.max(1, Math.ceil(distance / 80));
    const distanceText = distance >= 1000
      ? `約${(distance / 1000).toFixed(1)}km` : `約${Math.round(distance)}m`;
    const subs = element("div", undefined, "lastbus-subs");
    subs.append(element("p",
      `歩く場合：${distanceText}・徒歩 約${walkMinutes}分`, "lastbus-sub"));
    subs.append(element("p",
      `タクシーの場合：約${taxiFareEstimate(distance).toLocaleString("ja-JP")}円（目安）`, "lastbus-sub"));
    subs.append(element("p",
      "運賃は距離からの目安です。実際の料金は、走る道や道路の状況で変わります。", "muted"));
    panel.append(subs);
  }
  panel.append(element("p", "タクシーを呼べる電話番号（熊本市内）", "lastbus-taxi-title"));
  const phones = element("div", undefined, "taxi-phones");
  for (const [name, number] of TAXI_COMPANIES) {
    const link = element("a", undefined, "taxi-phone");
    link.append(element("span", name, "taxi-name"));
    link.append(element("span", number, "taxi-number"));
    link.href = `tel:${number.replaceAll("-", "")}`;
    phones.append(link);
  }
  panel.append(phones);
  return panel;
}

// カードが1件以上あり、最も早い便でもサービス日が今日より後なら、
// 今日の便は実質終わっている。通常検索では翌朝の直通がカードに出る
// ため、カードが0件の時しか出なかった終バス次善策パネルをこの場合
// にも出すための判定（監査第6弾・A4）。深夜便（前日サービス分）は
// サービス日が前日になるので、今日まだ乗れる便として扱う。
function cardsStartTomorrow(cards, now) {
  if (!cards.length) return false;
  const todayStart = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  let earliest = cards[0];
  for (const card of cards) if (card.dep < earliest.dep) earliest = card;
  return earliest.dayStart > todayStart;
}

// 直通と乗り換えを1つの一覧に混ぜ、到着が早い順に最大5件出す。
// 最初に選ばれた組み合わせで見つかれば従来どおり。見つからない時だけ、
// (1) 到着側を目的地の徒歩圏内（500m以内）のバス停まで広げる、
// (2) 出発側を現在地近くの別のバス停に変える、(3) その両方、の順に
// 自動で探し直す（幹線のバス停が少し離れた場所にあるケースを拾う）。
let routeRenderGeneration = 0;
// バス候補の並び（市電の注記・カード・出典・末尾の案内）を結果欄に
// 足す。歩いた方が早い時（徒歩カードが出る時）は、候補を最初から
// 並べず畳んで出し、開くボタンだけを置く（徒歩3分＋バス1分の案に
// 「最速」が付いて並ぶ不自然さを避ける）。畳むかどうかは呼び出し側が
// 徒歩カードの有無だけで決める。ここでは新しい閾値は持たない。
function appendRouteCards(box, visible, hasTram, tailText, fold) {
  if (!fold) {
    if (hasTram) box.prepend(element("p", tramScheduleNote, "muted"));
    for (const { node } of visible) box.append(node);
    if (hasTram) box.append(element("p", tramAttribution, "muted"));
    box.append(element("p", tailText, "muted"));
    return;
  }
  const group = element("div", undefined, "route-cards-folded");
  group.hidden = true;
  if (hasTram) group.append(element("p", tramScheduleNote, "muted"));
  for (const { node } of visible) group.append(node);
  if (hasTram) group.append(element("p", tramAttribution, "muted"));
  group.append(element("p", tailText, "muted"));
  // aria-pressed は付けない（全体の濃色スタイルが効いてしまうため）。
  // 開閉状態は aria-expanded で伝える。
  const chev = element("span", "›", "fold-chev");
  const toggle = button("バスで行きたい人はこちら", () => {
    group.hidden = !group.hidden;
    toggle.setAttribute("aria-expanded", String(!group.hidden));
    chev.textContent = group.hidden ? "›" : "‹";
  });
  toggle.classList.add("route-cards-toggle");
  toggle.setAttribute("aria-expanded", "false");
  toggle.append(chev);
  box.append(toggle, group);
}

async function renderRouteResults(refreshBusTimes = true, keepBusResults = false) {
  const generation = ++routeRenderGeneration;
  const isCurrent = () => generation === routeRenderGeneration;
  const box = $("route-results");
  if (!keepBusResults || !routeOrigin || !routeDestination || !fullLoaded || fullLoadFailed) box.replaceChildren();
  // 探し直したら、前に開いた旅程の案内は古くなるので閉じる。
  $("itinerary").hidden = true;
  const staleDetail = $("itin-detail");
  if (staleDetail) staleDetail.hidden = true;
  const alreadyHome = Boolean(isAlreadyHome(routeDestination, routeOrigin));
  updateRouteOptionsVisibility(alreadyHome);
  if (!routeDestination) return;
  if (!routeOrigin) {
    box.append(element("p", "出発地が決まると、ここに行き方が出ます。", "muted"));
    return;
  }
  if (alreadyHome) {
    box.replaceChildren();
    box.append(element("p", "もう自宅に着いています"));
    return;
  }
  if (!fullLoaded || fullLoadFailed) {
    if (!fullLoadFailed) box.append(skeletonCard(), skeletonCard());
    box.append(element("p", fullLoadFailed
      ? "発車時刻のデータを読み込めませんでした。"
      : "発車時刻のデータを読み込んでいます…", "muted"));
    return;
  }
  const now = Date.now() / 1000;
  updateDayChips(now);
  const destination = routeDestination;
  const { ids, wideIds } = destination;
  const originName = routeOrigin.name;
  const includeTram = typeof routeIncludesTram === "function" && routeIncludesTram();
  const directOnly = typeof routeDirectOnly === "function" && routeDirectOnly();
  const plan = routeSearchPlan(now, originName, ids, wideIds);
  if (plan === null) {
    box.replaceChildren();
    box.append(element("p", "着きたい時刻を入力してください。", "muted"));
    return;
  }
  const { deadline, searchFrom, headingText, honestNote, attempts, primaryMarks } = plan;
  const waiting = element("div");
  waiting.append(element("p", "発車時刻のデータを読み込んでいます…", "muted"),
    skeletonCard(), skeletonCard());
  const progress = element("p", "市電を含む経路を検索中", "muted");
  if (includeTram) progress.setAttribute("role", "status");
  if (keepBusResults) box.prepend(progress);
  else box.append(waiting);
  let cards = [];
  let usedNote = null;
  for (const attempt of attempts) {
    cards = await collectRouteCards(attempt.originName, attempt.destinationIds,
      searchFrom, deadline, attempt.marks, destination, isCurrent, includeTram);
    if (!isCurrent()) return;
    if (fullLoadFailed) break;
    // 乗り換えしかない時は、近くのバス停でも直通を探す。
    if (directOnly) cards = cards.filter(card => card.kind === "direct");
    if (cards.length) { usedNote = attempt.note; break; }
  }
  if (includeTram && !fullLoadFailed) {
    box.replaceChildren();
    box.append(progress);
    if (deadline !== null) cards.sort((a, b) => routeCardDeparture(b) - routeCardDeparture(a));
    for (const card of cards.slice(0, 5)) box.append(card.node);
    const tramDestIds = new Set([...ids, ...wideIds]);
    cards = await routeCardsWithTram(cards, originName, tramDestIds, searchFrom,
      deadline, primaryMarks, destination, isCurrent, routeOrigin.geo ? routeOrigin : null);
    if (!isCurrent()) return;
    if (directOnly) cards = cards.filter(card => card.kind === "direct");
  }
  // 市電や別の停留所を含め、乗り場までの徒歩を引いた出発時刻でそろえる。
  if (deadline !== null && cards.length) {
    cards.sort((a, b) => routeCardDeparture(b) - routeCardDeparture(a));
  }
  box.replaceChildren();
  if (fullLoadFailed) {
    box.append(element("p", "発車時刻のデータを読み込めませんでした。", "muted"));
    return;
  }
  if (directOnly && !cards.length) {
    box.append(element("p", "この時間は直通がありません", "muted"));
    return;
  }
  if (!cards.length && deadline !== null) {
    const rendered = await renderRouteMiss(box, plan, {
      now, originName, ids, wideIds, destination, includeTram, isCurrent,
    });
    if (!isCurrent() || rendered) return;
  }
  if (!cards.length) {
    // いまから探す形（到着指定でなく、出発時刻の指定も今より後でない）
    // で便が無い時は、今日の便が終わった可能性が高い。明日の始発が
    // ある行き方なら、次善策パネル（始発・徒歩・タクシー）を出す。
    if (deadline === null && searchFrom <= now) {
      const panel = await lastBusPanel(attempts, destination, isCurrent, now);
      if (!isCurrent()) return;
      if (panel) { box.append(panel); return; }
    }
    box.append(element("p", attempts.length > 1
      ? "近くのバス停も含めて探しましたが、この先、行き先へ行ける便が見つかりませんでした。"
      : "この先、行き先へ行ける便が見つかりませんでした。", "muted"));
    box.append(element("p", "出発時刻や行き先を変えると、見つかることがあります。", "muted"));
    return;
  }
  if (headingText) box.append(element("p", headingText, "muted"));
  if (honestNote) box.append(element("p", honestNote));
  // カードが翌日分だけの時も、今日の便が終わった案内として次善策
  // パネルを出す（A4）。パネルには徒歩の目安も入っているので、
  // 徒歩カードは重ねない。
  let lastBus = null;
  if (deadline === null && searchFrom <= now && cardsStartTomorrow(cards, now)) {
    lastBus = await lastBusPanel(attempts, destination, isCurrent, now);
    if (!isCurrent()) return;
  }
  if (lastBus) box.append(lastBus);
  // 「明日」を選んだ時は、「今から歩く」案内は意味が違うので出さない。
  const walk = lastBus || tomorrowSelected() ? null : walkCard(now, cards);
  // 「自宅に帰る」ではバスを畳まない。歩きが早くても、バスで帰る
  // つもりで来ている人に歩きを先には出さず、徒歩は事実として
  // 結果の下に添えるだけにする（本人承認 2026-12-12）。
  const foldBus = Boolean(walk) && destination.privateHome !== true;
  if (walk && foldBus) box.append(walk);
  if (usedNote) box.append(element("p", usedNote, "muted"));
  const visible = cards.slice(0, 5);
  const hasTram = includeTram && routeTramDisplay(visible, true);
  // 到着指定では正直な注記を見出し直下に出したので、末尾では
  // 繰り返さない。
  const tailText = includeTram || deadline !== null
    ? "カードを押すと、選んだ行き方の案内が開きます。"
    : "時刻は時刻表ベースの目安です。バスの遅れは反映されません。カードを押すと、選んだ行き方の案内が開きます。";
  // 歩いた方が早い時は、バス候補は畳んで出す（開けば従来どおり）。
  // ただし「自宅に帰る」では畳まず、徒歩は結果の下に添える。
  appendRouteCards(box, visible, hasTram, tailText, foldBus);
  if (walk && !foldBus) box.append(walk);
  if (includeTram && refreshBusTimes && typeof refreshRealtime === "function") {
    refreshRouteBusTimes(cards, isCurrent);
  }

  function routeSearchPlan(now, originName, ids, wideIds) {
    let deadline = null;
    // 探索の起点時刻。出発モードで未来の時刻が指定されていればその時刻
    // から探し、指定された時刻より前の便は出さない。
    let searchFrom = now;
    // 結果の見出しは、候補が確定してから付ける（到着指定で1件も
    // 間に合わない時に「までに着く便」と「間に合いません」が並んで
    // 矛盾しないように）。選んだ日付・時刻を文章で言い直し、利用者
    // が自分の指定を確認できるようにする。
    let headingText = null;
    if (arriveBySelected()) {
      deadline = arriveByDeadline(now);
      if (deadline === null) return null;
      headingText = `${dayNameOf(deadline, now)}${$("arrive-by-time").value} までに着く便（遅く出られる順）`;
      // 「明日」を選んだ時は明日の便だけを探す。今日の残りの便は
      // 締切より前に着いてしまうが、利用者が探しているのは明日の
      // 旅程なので、探索の起点を明日の0時に移す（今日＋過ぎた時刻の
      // 自動読み替えでは起点は今のままで、今夜の便も候補に残す）。
      if (tomorrowSelected()) {
        const midnight = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
        searchFrom = midnight + daySeconds;
      }
    } else {
      const startAt = departStartAt(now, $("arrive-by-time").value, tomorrowSelected() ? 1 : 0);
      if (startAt !== null) {
        searchFrom = startAt;
        headingText = `${dayNameOf(searchFrom, now)}${timeText(searchFrom)} から出発する便`;
      }
    }
    // 到着指定では「間に合う」が商品そのものなので、正直な注記を
    // 見出しのすぐ下に普通の大きさで出す（従来は結果欄の末尾の
    // 小さい文字だけだった）。
    const honestNote = deadline !== null
      ? "時刻表での計算です。バスが遅れると、着く時刻も遅れます。" : null;
    const hasWide = [...wideIds].some(id => !ids.has(id));
    // 路面電車を含めない場合も、現在地から最寄りのバス停まで歩いて間に合う便だけを探す。
    const originWalk = routeOrigin.geo ? Math.ceil(routeOrigin.distance / 80) : 0;
    const primaryMarks = originWalk ? { walkOriginMinutes: originWalk } : {};
    const attempts = [{ originName, destinationIds: ids, marks: primaryMarks, note: null }];
    if (hasWide) {
      attempts.push({
        originName, destinationIds: wideIds, marks: { ...primaryMarks, walkDest: true },
        note: "選んだバス停では見つからなかったため、行き先の徒歩圏内にあるバス停で探しました。",
      });
    }
    for (const alt of routeOrigin.alternates ?? []) {
      const walkOriginMinutes = Math.max(1, Math.ceil(alt.distance / 80));
      attempts.push({
        originName: alt.name, destinationIds: ids,
        marks: { walkOriginMinutes },
        note: "最寄りのバス停からは見つからなかったため、近くの別のバス停から探しました。",
      });
      if (hasWide) {
        attempts.push({
          originName: alt.name, destinationIds: wideIds,
          marks: { walkOriginMinutes, walkDest: true },
          note: "最寄りのバス停と選んだバス停では見つからなかったため、近くのバス停同士で探しました。",
        });
      }
    }
    return { deadline, searchFrom, headingText, honestNote, attempts, primaryMarks };
  }

  async function renderRouteMiss(box, plan, {
    now, originName, ids, wideIds, destination, includeTram, isCurrent,
  }) {
    const { deadline, headingText, honestNote, attempts, primaryMarks } = plan;
    // 指定時刻までに着く便が1件も無い時は、無言で0件にせず、
    // 「間に合いません」と明示して、いちばん近い便を1件だけ出す。
    let miss = null;
    let missNote = null;
    for (const attempt of attempts) {
      const found = await nearestMissCards(attempt.originName, attempt.destinationIds,
        now, deadline, attempt.marks, destination, isCurrent, includeTram);
      if (!isCurrent()) return false;
      if (found.length) { miss = found[0]; missNote = attempt.note; break; }
    }
    if (includeTram) {
      box.append(progress);
      if (miss) {
        const arrival = routeCardArrival(miss);
        box.append(element("p", `バスは ${dayNameOf(arrival, now)}${timeText(arrival)} 着です。`), miss.node);
      }
      const tramMiss = await routeCardsWithTram([], originName, new Set([...ids, ...wideIds]),
        Math.max(now, deadline - 5 * 3600), null, primaryMarks, destination, isCurrent,
        routeOrigin.geo ? routeOrigin : null);
      if (!isCurrent()) return false;
      box.replaceChildren();
      if (tramMiss.length && (!miss || routeCardArrival(tramMiss[0]) < routeCardArrival(miss))) {
        miss = tramMiss[0];
        missNote = null;
      }
    }
    if (miss) {
      const missTotal = routeCardArrival(miss);
      if (missTotal <= deadline) {
        // 乗り換え地点から歩く案だけは、歩けば間に合うことがある。
        // その場合は通常の見出しで出す。
        box.append(element("p", headingText, "muted"));
      } else {
        box.append(element("p",
          `${dayNameOf(deadline, now)}${$("arrive-by-time").value} には間に合いません。いちばん近い便は ${dayNameOf(missTotal, now)}${timeText(missTotal)} 着です。`));
      }
      box.append(element("p", honestNote));
      if (missNote) box.append(element("p", missNote, "muted"));
      const missHasTram = includeTram && routeTramDisplay([miss], true);
      if (missHasTram) box.prepend(element("p", tramScheduleNote, "muted"));
      box.append(miss.node);
      if (missHasTram) box.append(element("p", tramAttribution, "muted"));
      box.append(element("p", "カードを押すと、選んだ行き方の案内が開きます。", "muted"));
      return true;
    }
    // 近い便すら無い時は、見出しと注記を添えてから従来の文言へ。
    box.append(element("p", headingText, "muted"));
    box.append(element("p", honestNote));
    return false;
  }
}

if (directToggle) {
  try {
    directToggle.setAttribute("aria-pressed", String(localStorage.getItem(directPreference) === "1"));
  } catch { /* 保存できない環境でも切り替えられる */ }
  directToggle.addEventListener("click", () => {
    const on = directToggle.getAttribute("aria-pressed") !== "true";
    directToggle.setAttribute("aria-pressed", String(on));
    try {
      localStorage.setItem(directPreference, on ? "1" : "0");
    } catch { /* 保存できない環境でも切り替えられる */ }
    renderRouteResults();
  });
}

if (tramToggle) {
  const note = $("route-tram-note");
  let seen = false;
  try {
    seen = localStorage.getItem(`${tramPreference}-seen`) === "1";
    tramToggle.setAttribute("aria-pressed", String(localStorage.getItem(tramPreference) === "1"));
  } catch { /* 保存できない環境でも切り替えられる */ }
  tramToggle.addEventListener("click", () => {
    const on = tramToggle.getAttribute("aria-pressed") !== "true";
    tramToggle.setAttribute("aria-pressed", String(on));
    note.classList.toggle("tram-note-first", on && !seen);
    if (on) seen = true;
    try {
      localStorage.setItem(tramPreference, on ? "1" : "0");
      if (seen) localStorage.setItem(`${tramPreference}-seen`, "1");
    } catch { /* 保存できない環境でも切り替えられる */ }
    renderRouteResults(true, on);
  });
}

// 時刻入力の初期値は現在時刻（JST）。type=time は値が空だと iOS Safari で
// 空白の pill に見えてしまうため、読み込み時に必ず値を入れておく。
$("arrive-by-time").value = timeText(Date.now() / 1000);
updateDayChips();
$("time-mode-depart").addEventListener("click", () => setTimeMode(false));
$("time-mode-arrive").addEventListener("click", () => setTimeMode(true));
$("time-day-today")?.addEventListener("click", () => setTimeDay(false));
$("time-day-tomorrow")?.addEventListener("click", () => setTimeDay(true));
$("arrive-by-time").addEventListener("change", () => {
  routeTimeChanged = true;
  renderRouteResults();
  updateRouteResetVisibility();
});

// 「行き先から探す」のリセット。入力・選択・時間指定のいずれかが
// 初期状態と違う時だけ見出し横にボタンを出し、押すとこの探し方だけを
// 初期状態に戻す。バス停探しやお気に入りなど他の画面の状態には触らない。
let routeTimeChanged = false;

function routeSearchDirty() {
  return $("place-query").value.trim() !== ""
    || $("places").children.length > 0
    || $("nearby").children.length > 0
    || !$("route-panel").hidden
    || !$("place-status").hidden
    || arriveBySelected()
    || tomorrowSelected()
    || routeTimeChanged;
}

function updateRouteResetVisibility() {
  // 古い画面との混在でリセットボタンが無い時は出し分けだけ休む
  // （監査ラウンド7・A9。ここで例外が出ると監視経由で繰り返し止まる）。
  const resetButton = $("route-reset");
  if (!resetButton) return;
  resetButton.hidden = !routeSearchDirty();
}

function resetRouteSearch() {
  placeRequest?.abort();
  $("place-query").value = "";
  $("places").replaceChildren();
  $("nearby").replaceChildren();
  $("nearby-heading").hidden = true;
  $("place-actions").hidden = true;
  const status = $("place-status");
  status.hidden = true;
  status.textContent = "";
  clearStatusError(status);
  routeDestination = null;
  routeOrigin = null;
  $("route-panel").hidden = true;
  $("route-origin-form").hidden = true;
  $("route-origin-query").value = "";
  $("route-origin-results").replaceChildren();
  $("route-origin-status").hidden = true;
  $("route-origin-label").textContent = "";
  const selectedButton = $("route-origin-selected");
  selectedButton.hidden = true;
  selectedButton.onclick = null;
  routeTimeChanged = false;
  // 日付も「今日」に戻す（古い画面との混在でボタンが無い時は触らない）。
  $("time-day-today")?.setAttribute("aria-pressed", "true");
  $("time-day-tomorrow")?.setAttribute("aria-pressed", "false");
  // 探し方を「出発する時間で探す」に戻し、時刻は今の時刻を入れ直す。
  // setTimeMode 経由の renderRouteResults は目的地が無いため結果欄を
  // 空にして終わる。
  setTimeMode(false);
  $("arrive-by-time").value = timeText(Date.now() / 1000);
  updateRouteResetVisibility();
}

// 帰る画面とホームは同じ検索欄を使う。候補はクリック処理ごと退避する。
function saveRouteBeforeReturn() {
  ++routeRenderGeneration;
  const destination = routeDestination;
  const origin = routeOrigin;
  const query = $("place-query").value;
  const originQuery = $("route-origin-query").value;
  const time = $("arrive-by-time").value;
  const changed = routeTimeChanged;
  const arrive = arriveBySelected();
  const tomorrow = tomorrowSelected();
  const selected = $("route-origin-selected").onclick;
  const saved = ["places", "nearby", "place-status", "route-origin-results",
    "route-origin-label", "route-origin-status", "route-origin-selected"].map(id => {
    const el = $(id);
    return { el, children: [...el.childNodes], hidden: el.hidden, className: el.className };
  });
  const formHidden = $("route-origin-form").hidden;
  const headingHidden = $("nearby-heading").hidden;
  return () => {
    // 検索し直した場合や「入力を消す」を押した場合は現在の状態を優先。
    if (!routeDestination?.privateHome) return;
    const currentQuery = $("place-query").value;
    resetRouteSearch();
    $("place-query").value = currentQuery;
    if (currentQuery !== query) {
      updateRouteResetVisibility();
      return;
    }
    for (const { el, children, hidden, className } of saved) {
      el.replaceChildren(...children);
      el.hidden = hidden;
      el.className = className;
    }
    $("nearby-heading").hidden = headingHidden;
    $("route-origin-form").hidden = formHidden;
    $("route-origin-query").value = originQuery;
    $("route-origin-selected").onclick = selected;
    if (changed || arrive || tomorrow || destination) $("arrive-by-time").value = time;
    routeTimeChanged = changed;
    if (tomorrow) setTimeDay(true);
    routeDestination = destination;
    routeOrigin = origin;
    $("route-panel").hidden = !destination;
    updatePlaceFavoriteToggle();
    if (arrive) setTimeMode(true);
    else if (destination) renderRouteResults();
    if (destination && !origin && formHidden) setRouteOriginFromGeo();
    updateRouteResetVisibility();
  };
}

function openMyRouteDetails(from, to, ride) {
  showHomeView();
  selectBottomTab($("bottom-home"));
  const ids = new Set(stopsByName.get(to));
  const destination = { ids, wideIds: ids, walkByName: new Map([[to, 0]]) };
  if (ride) {
    const { bus, alightPosition } = ride;
    showItinerary("direct", {
      originName: from, arrStopName: to, dep: bus.predicted,
      arr: estimate(bus, alightPosition).predicted,
      route: bus.route, head: bus.head, index: bus.index, dayStart: bus.day.start,
      ride1: ride, destination, fromMyRoute: true,
    });
    return;
  }
  resetRouteSearch();
  routeDestination = destination;
  $("place-query").value = to;
  $("route-panel").hidden = false;
  setRouteOrigin({ name: from });
  $("route-panel").scrollIntoView({ block: "start" });
}

// 任意要素の配線はすべて存在確認とセットにする（監査ラウンド7・A9）。
// 古い画面との混在で要素が無い時にここで例外が出ると、後ろにある
// 行き先検索（place-form）の中核配線まで到達しなくなるため、まず
// 中核機能を成立させ、任意機能は要素がある時だけ配線する。
$("route-reset")?.addEventListener("click", resetRouteSearch);
$("itinerary-back")?.addEventListener("click", () => {
  $("itinerary").hidden = true;
  const detailSection = $("itin-detail");
  if (detailSection) detailSection.hidden = true;
  if (currentItinerary?.item.fromMyRoute) openFavoritesView();
  else $("route-results").scrollIntoView({ block: "start" });
});
// 全体の時刻表から案内へ戻る。古い画面との混在でボタンが無い時は
// 配線だけ休む（detail-back-itinerary と同じ扱い）。
$("itin-detail-back")?.addEventListener("click", closeItineraryDetail);
// 案内と全体の時刻表の「旅程を送る」。どちらの画面からでも、表示中の
// 同じ旅程を送る。ボタンが無い画面との混在時は配線だけ休む。
$("share-itinerary")?.addEventListener("click", shareItinerary);
$("share-itin-detail")?.addEventListener("click", shareItinerary);
$("place-map-radar-btn")?.addEventListener("click", () => { void toggleRainRadar(); });
$("map-radar-btn")?.addEventListener("click", () => { void toggleDetailRainRadar(); });
$("itinerary-map-open")?.addEventListener("click", openItineraryMap);
$("itin-detail-map-open")?.addEventListener("click", openItineraryMap);
// 案内の「帰りを見る」まわりの配線。古い画面との混在で要素が無い
// 時は配線だけ休む（他の任意要素と同じ扱い）。
$("itinerary-return-open")?.addEventListener("click", openItineraryReturn);
$("itinerary-return-back")?.addEventListener("click", closeItineraryReturn);
$("itinerary-return-cancel")?.addEventListener("click", closeItineraryReturn);
$("itinerary-return-search")?.addEventListener("click", () => {
  markReturnQuick(null);
  void searchItineraryReturn(
    itineraryReturnStartAt(Date.now() / 1000, $("itinerary-return-time")?.value));
});
$("itinerary-return-time")?.addEventListener("change", () => markReturnQuick(null));
for (const btn of document.querySelectorAll(".return-quick-btn")) {
  btn.addEventListener("click", () => {
    const startAt = Date.now() / 1000 + Number(btn.dataset.returnOffset || 0);
    const input = $("itinerary-return-time");
    if (input) input.value = timeText(startAt);
    markReturnQuick(btn);
    void searchItineraryReturn(startAt);
  });
}
// 古い画面との混在でボタンが無い時は配線だけ休む（この行で例外が出ると、
// 後ろにある行き先検索の配線まで止まってしまう）。
$("detail-back-itinerary")?.addEventListener("click", returnToItinerary);
$("place-query")?.addEventListener("input", updateRouteResetVisibility);
$("time-mode-depart")?.addEventListener("click", updateRouteResetVisibility);
$("time-mode-arrive")?.addEventListener("click", updateRouteResetVisibility);
$("time-day-today")?.addEventListener("click", updateRouteResetVisibility);
$("time-day-tomorrow")?.addEventListener("click", updateRouteResetVisibility);
// 候補・近くのバス停・出発地パネル・状態文は検索や選択のたびに変わる。
// 各処理に呼び出しを散らさず、変わり目を監視して出し分けに追随させる。
// 監視対象も要素があるものだけにする（A9）。
const routeResetObserver = new MutationObserver(updateRouteResetVisibility);
if ($("places")) routeResetObserver.observe($("places"), { childList: true });
if ($("nearby")) routeResetObserver.observe($("nearby"), { childList: true });
if ($("route-panel")) routeResetObserver.observe($("route-panel"), { attributes: true, attributeFilter: ["hidden"] });
if ($("place-status")) routeResetObserver.observe($("place-status"), {
  attributes: true, attributeFilter: ["hidden"],
  childList: true, characterData: true, subtree: true,
});

// 選んだ行き先候補に「選択中」マークを付ける。タップで付くベージュ色
// （:hover）は、別の場所をタップすると消えてしまう残像でしかないため、
// 選択状態はクラスで保持し、別の候補を選ぶまで残す。showNearby が前回
// のマークを落とした後に呼ぶことで、常に1つだけが選択中になる。
function markSelectedPlace(item) {
  item.classList.add("is-selected");
  item.setAttribute("aria-pressed", "true");
}

$("place-form").addEventListener("submit", async event => {
  event.preventDefault();
  const query = $("place-query").value.trim();
  if (!data || !query) return;
  const status = $("place-status");
  status.hidden = false;
  clearStatusError(status);
  const places = $("places");
  places.replaceChildren();
  $("nearby").replaceChildren();
  $("place-actions").hidden = true;
  $("route-panel").hidden = true;
  routeDestination = null;
  routeOrigin = null;
  updateRouteOptionsVisibility(false);
  const request = beginPlaceSearch();
  // オンライン地名検索全体の制限時間。Nominatim（最大8秒）→施設名の
  // 探し直し→Overpass（最大20秒×2か所）を素通しすると、「地名を
  // 検索しています…」が最長で約1分続き、固まったように見える
  // （2026-12-05 実機報告）。まとめて15秒で打ち切り、時間切れは
  // 失敗として案内する（結果はキャッシュしない）。15秒の起算は
  // オンライン検索の開始時（監査ラウンド7・A4。同梱候補の待ち時間
  // で枠を使い切らないよう、signal はオンラインへ進む段で作る）。
  let onlineSignal = null;
  const onlineTimedOut = () => !!onlineSignal && onlineSignal.aborted && !request.signal.aborted;
  const onlineTimeoutMessage =
    "地名検索に時間がかかりました。通信状態を確認するか、検索欄の地名・施設名を短くして、もう一度試してみてください。";
  try {
    // 同梱データ（施設＋バス停）を外部の地名検索より先に候補に
    // する。通信なしで即ヒットし、「サクラマチ」のような施設名が
    // 地名検索では拾えない問題も避けられる。地名検索は熊本周辺に
    // 範囲を絞っているため、県外のバス停（博多・大分など）も同梱
    // データからでないと行き先に選べない。施設とバス停は両方を
    // 探し、一致の強さで並べる（searchLocalPlaces）。同梱で見つ
    // からない時と読み込めない時は、従来の地名検索にそのまま進む。
    // 同梱の読み込みが遅い時は締切で打ち切り、オンラインへ進む（A4）。
    status.textContent = "地名を検索しています…";
    let results = await withLocalDeadline(searchLocalPlaces(query));
    if (request.signal.aborted) return;
    if (results === null) results = [];
    // 業種の言葉（設計書A1）: 「バーバー」「温泉」のような種類の
    // 言葉は名前検索では当たらない（当たっても無関係な候補になる）。
    // 言葉がカテゴリに一致したら、そのカテゴリの一覧（近い順）を
    // チップと同じ見せ方で出し、地名検索には進まない。店名の完全
    // 一致があれば、そちらを先に出す（名前で探した人を邪魔しない）。
    // 材料（中心・カテゴリ一覧）が用意できない時は、完全一致が
    // ある場合だけ従来の流れに任せる。
    const categoryMatch = poiCategoryWordMatch(query);
    let categoryAppendix = null;
    if (categoryMatch) {
      const exact = results.filter(place => (place.matchTier ?? 2) === 0);
      // カテゴリ側の材料も同梱検索と同じ締切で待つ（締切を過ぎたら
      // 従来の流れに任せる。施設データの読み込みは同じ約束を共有
      // するため、裏で続いた読み込みは次回の検索で効く）。
      const appendix = await withLocalDeadline(
        categoryWordPlaces(categoryMatch.key, request));
      if (request.signal.aborted) return;
      if (appendix && (appendix.kind === "list" || appendix.kind === "dutyOnly" ||
        (appendix.kind !== "aborted" && !exact.length))) {
        categoryAppendix = { ...appendix, word: categoryMatch.word };
        results = exact;
      }
    }
    if (!categoryAppendix) {
      if (!results.length) results = placeCache.get(query);
    }
    if (!results && !categoryAppendix) {
      if (performance.now() - placeLastRequest < 1000) {
        showStatusError(status, "少し待ってから再検索してください。", true);
        return;
      }
      placeLastRequest = performance.now();
      status.textContent = "地名を検索しています…";
      onlineSignal = placeSearchSignal(request.signal);
      results = await withPlaceSearchAbort(onlineSignal,
        () => fetchNominatim(query, onlineSignal));
      // フォールバックのどこかで通信に失敗したら、その空結果は「本当に
      // 0件」とは限らない。失敗した検索はキャッシュせず、通信が戻れば
      // 同じ語句でも探し直せるようにする。
      let searchFailed = false;
      if (!results.length && !onlineSignal.aborted) {
        // 施設名が拾えないケース向けのフォールバック：「地名 施設名」は
        // 施設名だけで探し直し、それでも無ければ Overpass で名前検索する
        // （例：「保田窪 マルショク」）。結果は元のクエリでキャッシュする。
        const tokens = query.split(/\s+/).filter(Boolean);
        const facility = tokens.length > 1 ? tokens[tokens.length - 1] : null;
        if (facility) {
          await waitPlaceSlot();
          if (!onlineSignal.aborted) {
            try {
              results = await withPlaceSearchAbort(onlineSignal,
                () => fetchNominatim(facility, onlineSignal));
            } catch { searchFailed = true; results = []; }
          }
        }
        if (!results.length && !onlineSignal.aborted) {
          try {
            results = await withPlaceSearchAbort(onlineSignal,
              () => overpassNameSearch(facility ?? query, onlineSignal));
          } catch { searchFailed = true; results = []; }
        }
      }
      // 制限時間を過ぎていたら、0件や失敗とは分けて時間切れの案内を
      // 出す。中途半端な結果は候補にもキャッシュにもしない。
      if (onlineTimedOut()) {
        showStatusError(status, onlineTimeoutMessage, true);
        return;
      }
      // フォールバックの途中で通信に失敗して候補が無いまま終わった
      // 場合は、「該当なし」とは言わず再試行できる案内にする
      // （監査ラウンド7・A10。正常な0件とは分ける）。
      if (searchFailed && !results.length) {
        // 古い検索の失敗で、新しい検索の案内を上書きしない。
        if (request.signal.aborted) return;
        showStatusError(status, "地名検索に接続できませんでした。通信状態を確認して、もう一度試してみてください。", true);
        return;
      }
      if (!searchFailed && !request.signal.aborted) placeCache.set(query, results);
    }
    if (request.signal.aborted) return;
    const display = dedupePlaces(results);
    if (display.length) {
      status.textContent = "行き先を選んでください。";
    } else {
      // 0件は失敗として帯状に目立たせ、文の位置へ画面を寄せる。
      showStatusError(status, "周辺に該当する地名が見つかりませんでした。地名や施設名を変えて試してみてください。", true);
    }
    const supplements = placeSupplements(display);
    const candidateItems = [];
    for (const place of display) {
      const { sub } = placeShortLabel(place);
      // 「（○○近く）」の補足は小さい副文に分けて出す（placeLabelParts
      // で停留所名のかっこ書きを落として短くしてある）。名前と補足を
      // 分けることで、チップが1行に収まる。
      const parts = placeLabelParts(place);
      const item = button(parts.main, () => {
        if (place.publicFacility === true) showNearby(place, { publicFacility: true });
        else showNearby(place);
        markSelectedPlace(item);
      });
      item.classList.add("place-candidate");
      if (parts.near) item.append(element("span", parts.near, "place-sub"));
      const supplement = supplements.get(place);
      if (supplement) item.append(element("span", `（${supplement}）`, "place-sub"));
      else if (sub) item.append(element("span", `（${sub}）`, "place-sub"));
      appendSalonAddress(item, place);
      candidateItems.push(listItem(places, item));
    }
    // 候補が多い時は上位5件だけ出し、残りは「ほかの候補を見る」に
    // 畳む（同じような候補が縦に並んで画面を埋めないように）。
    if (candidateItems.length > 5) {
      const folded = candidateItems.slice(5);
      for (const item of folded) item.classList.add("place-folded");
      const moreLabel = `ほかの候補を見る（あと${folded.length}件） ▽`;
      const more = button(moreLabel, () => {
        const open = folded[0].classList.contains("place-folded");
        for (const item of folded) item.classList.toggle("place-folded", !open);
        more.textContent = open ? "候補を畳む △" : moreLabel;
        more.setAttribute("aria-expanded", String(open));
      });
      more.classList.add("place-more");
      more.setAttribute("aria-expanded", "false");
      listItem(places, more);
    }
    // 業種の言葉（設計書A1）の後半：完全一致（あれば上の通常表示）
    // の後ろに、カテゴリの一覧をチップと同じ見せ方で足す。中心が
    // 取れない・施設データが読めない時は、その旨の案内にする
    // （完全一致がある時はそちらが通常表示で出ている）。
    if (categoryAppendix) {
      const { word, kind } = categoryAppendix;
      if (kind === "noCenter") {
        showStatusError(status, "現在地が分からないため、近くの施設を探せませんでした。位置情報を許可するか、地名で検索してください。", true);
      } else if (kind === "failed") {
        showStatusError(status, "施設データを読み込めませんでした。ページを再読み込みしてください。", true);
      } else if (kind === "dutyOnly") {
        showDutySearchNotice(status);
      } else if (kind === "list") {
        const rest = mergeCategoryWordResults(display, categoryAppendix.results)
          .slice(display.length);
        if (rest.length) {
          if (display.length) {
            listItem(places, element("span", `近くの${word}`, "route-heading"));
          }
          status.textContent = `${categoryAppendix.centerNote}の近くの${word}です。行き先を選んでください。`;
          appendPoiCategoryItems(places, rest, (poi, item) => {
            showNearby(poi, { publicFacility: true });
            markSelectedPlace(item);
          });
        } else if (!display.length) {
          showStatusError(status, `${categoryAppendix.centerNote}の半径10km以内に${word}が見つかりませんでした。施設名が分かれば、上の入力欄からも探せます。`, true);
        }
      }
    }
  } catch {
    if (request.signal.aborted) return;
    // 制限時間による中断は「接続できない」とは言わず、時間切れの
    // 案内にする（利用者が次の行動を選べるように）。
    showStatusError(status, onlineTimedOut()
      ? onlineTimeoutMessage
      : "地名検索に接続できませんでした。", true);
  }
});

// 声で話した文から検索語を取り出す。「桜町に行きたい」「熊本城まで
// 行きたいです」のような言い回しの部分を落とし、地名・施設名だけを
// 残す（既存の検索が部分一致や施設データで拾える形にする）。言い回し
// だけが残って地名が無くなった場合は空文字を返し、呼び出し側で
// 聞き取れなかった扱いにする。
function voicePlaceQuery(text) {
  let query = String(text ?? "").trim().replace(/[、。！!？?\s]+$/, "");
  // 「行きたい」の後ろに続く言い回し（んですけど・のですが・です・
  // なぁ等）までを一まとまりで落とす。実機の「博多駅まで行きたいん
  // ですけど」は、後ろが「んですけど」だったため従来の形（です・な
  // 等だけ）では落とせず、文がそのまま検索欄に入って地名検索が止
  // まった（2026-12-05 実機報告）。
  const withoutPhrase = query.replace(
    /(行きたい|いきたい)(んですけど|のですが|んですが|んだけど|んです|のです|ですけど|だけど|です|ます|なぁ|な|ね|よ|か|けど|が)?$/,
    "");
  const hadPhrase = withoutPhrase !== query;
  query = withoutPhrase.trim().replace(/[、。！!？?\s]+$/, "");
  if (hadPhrase) {
    query = query.replace(/(に|へ|まで)$/, "").trim();
  } else if (query.endsWith("まで") && query.length > 2) {
    // 言い回しが無くても、末尾の「まで」は行き先を指す助詞として
    // 落とす（「桜町まで」→「桜町」）。バス停・施設の実データに
    // 「まで」で終わる名前は無いため（同梱データ全件で確認済み）、
    // 名前自体を削る心配はない。「に」「へ」は名前の末尾と紛らわ
    // しいので従来どおり落とさない（監査第6弾・A9。例：しんまちに）。
    query = query.slice(0, -2).trim();
  }
  return query;
}

// 声で行き先検索：対応環境でのみマイクボタンを出す。認識結果は
// 言い回しを落として検索欄に入れ、通常の検索（フォーム送信）を
// そのまま発火させるので、候補の表示・選択は従来の流れと全く同じ。
const PlaceVoiceRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
// 画面が古い版のままでボタンが無い時は、音声検索だけ休む（版の混在で
// 読み込み全体が止まらないように）。
if (PlaceVoiceRecognition && $("place-voice-button") && $("place-voice-status")) {
  const placeVoiceButton = $("place-voice-button");
  const placeVoiceStatus = $("place-voice-status");
  placeVoiceButton.hidden = false;
  let placeVoiceRecognition = null;
  let placeVoiceGuard = null;
  let placeVoiceOwner = null;
  const placeVoiceReset = () => {
    placeVoiceGuard?.();
    placeVoiceGuard = null;
    placeVoiceRecognition = null;
    releaseVoiceSession(placeVoiceOwner);
    placeVoiceOwner = null;
    placeVoiceButton.classList.remove("listening");
    placeVoiceButton.setAttribute("aria-pressed", "false");
    placeVoiceButton.textContent = "音声で検索";
  };
  // そのセッションの認識でなければ何もしない終了処理（監査ラウンド7・
  // A2。バス停検索の endVoice と同じ作法）。
  const endPlaceVoice = recognition => {
    if (placeVoiceRecognition !== recognition) return;
    placeVoiceReset();
  };
  const placeVoiceFail = () => {
    placeVoiceStatus.textContent = "聞き取れませんでした。もう一度お試しください。";
    placeVoiceStatus.hidden = false;
  };
  placeVoiceButton.addEventListener("click", () => {
    if (placeVoiceRecognition) {
      // 録音中にもう一度押したら止める。end が返らない端末でも表示が
      // 戻るよう、止める操作はこちらでも行う。
      placeVoiceRecognition.stop();
      placeVoiceReset();
      return;
    }
    placeVoiceStatus.hidden = true;
    const recognition = new PlaceVoiceRecognition();
    placeVoiceRecognition = recognition;
    // 他の入口で聞き取り中なら、そちらを止めてから始める（A2）。
    placeVoiceOwner = claimVoiceSession(() => {
      try { recognition.stop(); } catch { /* 既に止まっていれば何もしない */ }
      endPlaceVoice(recognition);
    });
    recognition.lang = "ja-JP";
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.addEventListener("result", event => {
      // 古いセッションの結果が遅れて届いても検索に使わない（A2）。
      if (placeVoiceRecognition !== recognition) return;
      const text = event.results[0]?.[0]?.transcript?.trim();
      const query = text ? voicePlaceQuery(text) : "";
      if (!query) {
        placeVoiceFail();
      } else {
        const input = $("place-query");
        input.value = query;
        input.dispatchEvent(new Event("input"));
        $("place-form").dispatchEvent(new Event("submit", { cancelable: true }));
      }
      // 結果が確定したら、端末任せにせずその場で認識を止めて表示を
      // 戻す（iOS Safari は結果の後も聞き取りが続き、end も返らない
      // ことがあるため）。
      recognition.stop();
      placeVoiceReset();
    });
    recognition.addEventListener("error", event => {
      // 古いセッションのエラーで状態表示を書き換えない（A2）。
      if (placeVoiceRecognition !== recognition) return;
      // 自分で止めた時（もう一度押した時）はエラー扱いしない。
      if (event.error === "aborted") return;
      // 許可が無い時は、言い方を変えても解決しない。「聞き取れな
      // かった」とは言わず、許可か文字入力へ案内する（監査第6弾・B2）。
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        placeVoiceStatus.textContent = "音声入力の許可が必要です。端末の設定でマイクを許可するか、文字で入力してください。";
        placeVoiceStatus.hidden = false;
        return;
      }
      placeVoiceFail();
    });
    recognition.addEventListener("end", () => endPlaceVoice(recognition));
    placeVoiceButton.classList.add("listening");
    placeVoiceButton.setAttribute("aria-pressed", "true");
    placeVoiceButton.textContent = "聞き取り中…";
    try {
      recognition.start();
    } catch {
      placeVoiceReset();
      placeVoiceFail();
      return;
    }
    // 長くても10秒で必ず止める見張り（結果も end も返らない端末向け）。
    // 見張りの終了もそのセッションだけに効かせる（A2）。
    placeVoiceGuard = voiceStopGuard(recognition, () => endPlaceVoice(recognition));
  });
}

// 声で行き方まで一気に：同梱候補（searchLocalPlaces）の中で、行き先が
// 1か所に定まる時だけ、その場所を返して候補タップを省略できるように
// する。条件は「最良の一致が強い（完全・前方＝段0・1）」かつ「同じ段の
// 候補が重複をまとめた後に1つだけ」。部分一致（段2）だけの時や、同名
// の別店舗など同段の候補が複数ある時は定まらない（null）とし、通常の
// 候補表示に落とす（黙って別の場所へ案内しない）。
function voiceRoutePick(results) {
  const display = dedupePlaces(results);
  if (!display.length) return null;
  const topTier = display[0].matchTier ?? 2;
  if (topTier > 1) return null;
  const rivals = display.filter(place => (place.matchTier ?? 2) <= topTier);
  return rivals.length === 1 ? display[0] : null;
}

// 声で聞いた行き先から行き方まで進める。同梱候補で定まれば showNearby
// でそのまま行き方を出す（出発地は showNearby が現在地＝GPS の最寄り
// バス停で自動設定し、現在地が取れない時は出発地をバス停名で選ぶ案内
// に落ちる）。定まらなければ検索欄に語を入れて通常の検索（フォーム
// 送信）を発火させ、候補から選んでもらう従来の流れに落とす。
async function startVoiceRoute(query) {
  // 検索の世代をフォーム送信・カテゴリ検索と揃える（監査ラウンド7・
  // A3）。待機中に別の検索やリセットが入ったら、この声の結果は
  // 画面に出さない（古い行き先が後から選ばれるのを防ぐ）。
  const request = beginPlaceSearch();
  const input = $("place-query");
  input.value = query;
  input.dispatchEvent(new Event("input"));
  let results = [];
  try {
    // 同梱の読み込みが遅い時は締切で打ち切り、通常の検索に落とす
    // （監査ラウンド7・A4。声の流れが無言で止まらないように）。
    results = await withLocalDeadline(searchLocalPlaces(query)) ?? [];
  } catch {
    results = [];
  }
  if (request.signal.aborted) return;
  const pick = voiceRoutePick(results);
  if (pick) {
    showNearby(pick, { publicFacility: pick.publicFacility === true });
    return;
  }
  $("place-form").dispatchEvent(new Event("submit", { cancelable: true }));
}

// 声で行き方を聞く入口：行き先フォームの音声検索（PR #192）と同じ
// 作法で、対応環境でのみボタンを出し、聞き取り中はもう一度押すと
// 止まる。認識できたら言い回しを落とし（voicePlaceQuery）、現在地を
// 出発地にして行き方まで一気に出す（startVoiceRoute）。
if (PlaceVoiceRecognition && $("route-voice-button") && $("route-voice-status")) {
  const routeVoiceButton = $("route-voice-button");
  const routeVoiceStatus = $("route-voice-status");
  routeVoiceButton.hidden = false;
  let routeVoiceRecognition = null;
  let routeVoiceGuard = null;
  let routeVoiceOwner = null;
  const routeVoiceReset = () => {
    routeVoiceGuard?.();
    routeVoiceGuard = null;
    routeVoiceRecognition = null;
    releaseVoiceSession(routeVoiceOwner);
    routeVoiceOwner = null;
    routeVoiceButton.classList.remove("listening");
    routeVoiceButton.setAttribute("aria-pressed", "false");
    routeVoiceButton.textContent = "声で行き方を聞く（現在地から）";
  };
  // そのセッションの認識でなければ何もしない終了処理（監査ラウンド7・
  // A2。行き先検索の endPlaceVoice と同じ作法）。
  const endRouteVoice = recognition => {
    if (routeVoiceRecognition !== recognition) return;
    routeVoiceReset();
  };
  const routeVoiceFail = () => {
    routeVoiceStatus.textContent = "聞き取れませんでした。もう一度お試しください。";
    routeVoiceStatus.hidden = false;
  };
  routeVoiceButton.addEventListener("click", () => {
    if (routeVoiceRecognition) {
      // 録音中にもう一度押したら止める（行き先の音声検索と同じ）。
      routeVoiceRecognition.stop();
      routeVoiceReset();
      return;
    }
    routeVoiceStatus.hidden = true;
    const recognition = new PlaceVoiceRecognition();
    routeVoiceRecognition = recognition;
    // 他の入口で聞き取り中なら、そちらを止めてから始める（A2）。
    routeVoiceOwner = claimVoiceSession(() => {
      try { recognition.stop(); } catch { /* 既に止まっていれば何もしない */ }
      endRouteVoice(recognition);
    });
    recognition.lang = "ja-JP";
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.addEventListener("result", event => {
      // 古いセッションの結果が遅れて届いても行き方に使わない（A2）。
      if (routeVoiceRecognition !== recognition) return;
      const text = event.results[0]?.[0]?.transcript?.trim();
      const query = text ? voicePlaceQuery(text) : "";
      if (!query) {
        routeVoiceFail();
      } else {
        void startVoiceRoute(query);
      }
      // 結果が確定したらその場で止めて表示を戻す（行き先の音声検索と
      // 同じ。end が返らない端末でも聞き取り状態が続かないように）。
      recognition.stop();
      routeVoiceReset();
    });
    recognition.addEventListener("error", event => {
      // 古いセッションのエラーで状態表示を書き換えない（A2）。
      if (routeVoiceRecognition !== recognition) return;
      // 自分で止めた時（もう一度押した時）はエラー扱いしない。
      if (event.error === "aborted") return;
      // 許可が無い時は、行き先の音声検索と同じく許可か文字入力へ案内
      // する（監査第6弾・B2 と同じ線引き）。
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        routeVoiceStatus.textContent = "音声入力の許可が必要です。端末の設定でマイクを許可するか、文字で入力してください。";
        routeVoiceStatus.hidden = false;
        return;
      }
      routeVoiceFail();
    });
    recognition.addEventListener("end", () => endRouteVoice(recognition));
    routeVoiceButton.classList.add("listening");
    routeVoiceButton.setAttribute("aria-pressed", "true");
    routeVoiceButton.textContent = "聞き取り中…";
    try {
      recognition.start();
    } catch {
      routeVoiceReset();
      routeVoiceFail();
      return;
    }
    // 長くても10秒で必ず止める見張り。見張りの終了もそのセッション
    // だけに効かせる（A2）。
    routeVoiceGuard = voiceStopGuard(recognition, () => endRouteVoice(recognition));
  });
}

