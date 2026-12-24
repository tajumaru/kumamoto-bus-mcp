// 市電を含む行き方検索。バスの時刻表は参照するだけで、市電のデータはここで扱う。
let tramLinkCache = null;

function tramDayValid(tram, day) {
  return Boolean(tram.start && tram.end && day.key >= tram.start && day.key <= tram.end);
}

function tramTransferLinks(tram) {
  if (tramLinkCache?.tram === tram && tramLinkCache.stops === stopsById) return tramLinkCache.links;
  const links = tram.stops.map(stop => {
    const walksByBusId = new Map();
    for (const busStop of stopsById.values()) {
      if (busStop.name !== stop.name &&
          (Math.abs(stop.lat - busStop.lat) > 0.0032 || !(distanceMeters(stop.lat, stop.lon, busStop) <= 350))) continue;
      walksByBusId.set(busStop.id, transferWalkMinutes(stop, busStop));
    }
    return walksByBusId;
  });
  tramLinkCache = { tram, stops: stopsById, links };
  return links;
}

// 乗車・降車の候補はそれぞれ出発地・目的地の徒歩圏にある電停、または選んだ停留所と同名の電停。
function tramEndpointWalks(tram, point, stopIds, radius) {
  const names = new Set([...stopIds].map(id => stopsById.get(id)?.name));
  const walks = new Map();
  for (const [tramStopIndex, stop] of tram.stops.entries()) {
    const distance = point ? distanceMeters(point.lat, point.lon, stop) : Infinity;
    if (distance <= radius || names.has(stop.name)) {
      walks.set(tramStopIndex, Number.isFinite(distance) ? Math.max(1, Math.ceil(distance / 80)) : 0);
    }
  }
  return walks;
}

// 乗れる電停ごとに便を探し、目的地へ着く最後の区間を先に索引化する。
function tramRides(tram, days, boardStops, from, until, visit) {
  for (const [group, route, head, calls] of tram.trips) {
    for (const day of days) {
      if (!runsOn(tram.groups[group], day)) continue;
      const start = day.start;
      for (let pos = 0; pos + 1 < calls.length; pos++) {
        const [stop, arr, departure, flags] = calls[pos];
        if (!boardStops.has(stop) || (flags & 1)) continue;
        const dep = start + (departure || arr);
        if (dep < from || dep > until) continue;
        visit({ tram, route, head, calls, start, pos, stop, dep, board: tram.stops[stop] });
      }
    }
  }
}

function collectBusDepartures(rows, id, departures, day, from, until, routes) {
  // 運行情報がある便は前後30分まで候補に残し、後で予測時刻を確認する。
  for (const [minutes, route, head, index] of departures) {
    if (routes && !routes.has(route)) continue;
    const scheduled = day.start + minutes * 60;
    if (scheduled + 1800 < from || scheduled - 1800 > until) continue;
    const live = currentTrip({ index, day });
    const buffer = live.trip ? 1800 : 0;
    if (scheduled + buffer < from || scheduled - buffer > until) continue;
    rows.push({ id, minutes, route, head, index, day, live, scheduled });
  }
}

async function tramSearchBusBoards(ids, days, from, until, routes) {
  const pending = ensureTimesForStops(ids, Boolean(routes));
  if (pending && !await pending) return [];
  const rows = [];
  for (const id of ids) {
    for (const [group, departures] of Object.entries(data.times[id] ?? {})) {
      for (const day of days) {
        if (!runsOn(data.groups[group], day)) continue;
        collectBusDepartures(rows, id, departures, day, from, until, routes);
      }
    }
  }
  // バケットは初出順に取得される。乗換先は発車の早い便から要求し、
  // 同着時の候補選択に使う rows 自体の順番は変えない。
  const loadOrder = routes ? [...rows].sort((a, b) => a.scheduled - b.scheduled) : rows;
  const trips = ensureTripsFor(loadOrder.map(row => row.index));
  if (trips && !await trips) return [];
  return rows.flatMap(({ id, minutes, route, head, index, day, live, scheduled }) => {
    const calls = data.trips[index];
    const pos = calls?.findIndex(([stop, time]) => data.stops[stop].id === id && time === minutes);
    if (!(pos >= 0) || pos === calls.length - 1) return [];
    const bus = { route, head, index, day, position: pos, stopId: id };
    const dep = live.trip ? estimate(bus, pos, true, live).predicted : scheduled;
    if (dep < from || dep > until) return [];
    return [{ bus, live, calls, pos, stop: id, dep, start: day.start, board: stopsById.get(id), route, head }];
  });
}

function tramRideAlight(ride, pos) {
  const call = ride.calls[pos];
  if (ride.tram) {
    if (call[3] & 2) return null;
    return { stop: call[0], place: ride.tram.stops[call[0]], arr: ride.start + call[1], pos };
  }
  if (!callAllowsDrop(call)) return null;
  const place = data.stops[call[0]];
  const arr = ride.live.trip ? estimate(ride.bus, pos, false, ride.live).predicted : ride.start + call[1] * 60;
  return { stop: place.id, place, arr, pos };
}

function tramRideFinish(ride, ends, deadline) {
  let best = null;
  for (let pos = ride.pos + 1; pos < ride.calls.length; pos++) {
    const stop = ride.tram ? ride.calls[pos][0] : data.stops[ride.calls[pos][0]].id;
    const walk = ends.get(stop);
    if (walk === undefined) continue;
    const end = tramRideAlight(ride, pos);
    if (!end) continue;
    const total = end.arr + walk * 60;
    if (total > deadline || (best && total >= best.total)) continue;
    best = { ride, end, walk, total };
  }
  return best;
}

function tramItineraryCard(firstRide, originWalk, last, firstEnd, transferWalk, destination, now, origin) {
  const { ride, end, walk, total } = last;
  const direct = !firstEnd;
  const kind = direct ? "direct" : "transfer";
  const leg = (entry, exit) => entry.tram ? { tram: entry.tram, calls: entry.calls,
    start: entry.start, from: entry.pos, to: exit.pos, route: entry.route, head: entry.head }
    : { bus: entry.bus, alightPosition: exit.pos };
  const candidate = {
    originName: firstRide.board.name, arrStopName: end.place.name, destination,
    walkOriginMinutes: originWalk, walkOriginName: origin?.geo ? undefined : origin?.name, originPoint: origin,
    walkDestMinutes: walk, dayStart: firstRide.start,
    hasTram: true, ride1: leg(firstRide, firstEnd ?? end),
  };
  if (direct) Object.assign(candidate, { dep: ride.dep, arr: end.arr, route: ride.route, head: ride.head });
  else Object.assign(candidate, {
    dep1: firstRide.dep, arrTransfer: firstEnd.arr, route1: firstRide.route, head1: firstRide.head,
    transferName: firstEnd.place.name, transferBoardName: ride.board.name,
    transferPfFrom: firstEnd.place.pf, transferPfTo: ride.board.pf, transferWalkMinutes: transferWalk,
    dep2: ride.dep, wait: ride.dep - firstEnd.arr, route2: ride.route, head2: ride.head,
    destArrival: end.arr, ride2: leg(ride, end),
  });
  const node = direct ? directCard(candidate, now) : transferCard(candidate, now);
  return { arr: end.arr, total, dep: firstRide.dep, dayStart: firstRide.start,
    arrStopName: end.place.name, kind, candidate, node };
}

function appendTramOption(optionsByKey, key, option) {
  if (!optionsByKey.has(key)) optionsByKey.set(key, []);
  optionsByKey.get(key).push(option);
}

function recordDirectTram(direct, ride, walk, last) {
  // 同じ便に複数の電停から乗れても、同じ車両で表示枠を埋めない。
  const byDay = direct.get(ride.calls) ?? new Map();
  const previous = byDay.get(ride.start);
  if (!previous || last.total < previous.last.total ||
      (last.total === previous.last.total && walk < previous.walk)) {
    byDay.set(ride.start, { first: ride, walk, last });
    direct.set(ride.calls, byDay);
  }
}

function tramTransferBusIds(transferTramStops, links, routes) {
  const busTransferIds = new Set();
  for (const stop of transferTramStops) {
    for (const id of links[stop].keys()) busTransferIds.add(id);
  }
  return [...busTransferIds].filter(id => !routes ||
    [...(routesAtStops([id]) ?? [])].some(route => routes.has(route)));
}

function firstTramConnectionIndex(candidates, earliest) {
  let low = 0;
  let high = candidates.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (candidates[middle].ride.dep < earliest) low = middle + 1;
    else high = middle;
  }
  return low;
}

// 乗り換えに間に合う便の範囲だけを見て、到着が最も早い便を選ぶ。
function recordTramConnection(journeys, first, walk, end, candidates, transferWalk) {
  if (!candidates || isShortTransferLeg(end.pos - first.pos, end.arr - first.dep)) return;
  const earliest = end.arr + transferWalk * 60;
  const latest = end.arr + 3600;
  let best = null;
  for (let i = firstTramConnectionIndex(candidates, earliest); i < candidates.length; i++) {
    const last = candidates[i];
    if (last.ride.dep > latest) break;
    if (first.tram && last.ride.tram && first.route === last.ride.route) continue;
    if (!best || last.total < best.total) best = last;
  }
  if (!best) return;
  const key = JSON.stringify([Boolean(first.tram), first.route, end.place.name,
    Boolean(best.ride.tram), best.ride.route, best.ride.head]);
  const previous = journeys.get(key);
  if (!previous || best.total < previous.last.total ||
      (best.total === previous.last.total && first.dep > previous.first.dep)) {
    journeys.set(key, { first, walk, last: best, end, transferWalk });
  }
}

function connectBusToTram(firstBusRides, busStartWalk, links, tramFinishesByStop, lastDepartureLimit, journeys) {
  const tramStopsByBusId = new Map();
  for (const [tramStopIndex] of tramFinishesByStop) {
    for (const [id, walk] of links[tramStopIndex]) {
      appendTramOption(tramStopsByBusId, id, [tramStopIndex, walk]);
    }
  }
  for (const first of firstBusRides) {
    for (let pos = first.pos + 1; pos < first.calls.length; pos++) {
      const toTram = tramStopsByBusId.get(data.stops[first.calls[pos][0]].id);
      if (!toTram) continue;
      const end = tramRideAlight(first, pos);
      if (!end || end.arr > lastDepartureLimit) continue;
      for (const [tramStopIndex, walk] of toTram) {
        recordTramConnection(journeys, first, busStartWalk, end, tramFinishesByStop.get(tramStopIndex), walk);
      }
    }
  }
}

function connectFromTram(tram, firstTramRides, tramOriginWalks, links, busFinishesByStop, tramFinishesByStop, transferLimit, journeys) {
  const tramStopsByName = new Map();
  for (const tramStopIndex of tramFinishesByStop.keys()) {
    const name = tram.stops[tramStopIndex].name;
    appendTramOption(tramStopsByName, name, tramStopIndex);
  }
  for (const first of firstTramRides) {
    const walk = tramOriginWalks.get(first.stop);
    for (let pos = first.pos + 1; pos < first.calls.length; pos++) {
      const end = tramRideAlight(first, pos);
      if (!end || end.arr > transferLimit) continue;
      for (const [id, minutes] of links[end.stop]) recordTramConnection(journeys, first, walk, end, busFinishesByStop.get(id), minutes);
      for (const tramStopIndex of tramStopsByName.get(end.place.name) ?? []) {
        recordTramConnection(journeys, first, walk, end, tramFinishesByStop.get(tramStopIndex), transferWalkMinutes(end.place, tram.stops[tramStopIndex]));
      }
    }
  }
}

function selectTramJourneys(direct, journeys) {
  const compare = (a, b) => a.last.total - b.last.total || b.first.dep - a.first.dep;
  const directCards = [...direct.values()].flatMap(byDay => [...byDay.values()]).sort(compare).slice(0, 5);
  const transferCards = [...journeys.values()].filter(journey => !directCards.some(option =>
    option.first.dep >= journey.first.dep && option.last.total <= journey.last.total));
  return [...directCards, ...transferCards.sort(compare).slice(0, 5)];
}

export async function collectTramCards(tram, originName, destinationIds, now, deadline, marks, destination, isCurrent, originPoint) {
  const midnight = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  // 有効期間外の検索と、期限内から期限外へはみ出す深夜便を除く。
  if (!tramDayValid(tram, serviceDay(midnight))) return [];
  const days = [-1, 0, 1].map(offset => serviceDay(midnight + offset * daySeconds));
  const tramDays = days.filter(day => tramDayValid(tram, day));
  const limit = deadline ?? midnight + 2 * daySeconds - 1;
  const tramLimit = tramDays[tramDays.length - 1].key === tram.end
    ? Math.min(limit, tramDays[tramDays.length - 1].start + daySeconds - 1) : limit;
  const originIds = stopsByName.get(originName) ?? [];
  const originStop = stopsById.get(originIds[0]);
  const tramOriginWalks = tramEndpointWalks(tram, originPoint ?? originStop, originPoint ? [] : originIds, originPoint ? 500 : 350);
  const tramDestinationWalks = tramEndpointWalks(tram, destination?.place, destination?.place ? [] : destinationIds, 500);
  if (!tramOriginWalks.size && !tramDestinationWalks.size) return [];
  const links = tramTransferLinks(tram);
  const busStartWalk = marks.walkOriginMinutes ?? 0;
  const busDestinationWalks = new Map([...destinationIds].map(id => [id, destWalkMinutes(stopsById.get(id)?.name, destination) ?? 0]));
  const firstDepartureLimit = deadline ?? now + 3 * 3600;
  const lastDepartureLimit = Math.min(limit, firstDepartureLimit + 2 * 3600);
  const direct = new Map();
  const journeys = new Map();
  const tramFinishesByStop = new Map();
  const busFinishesByStop = new Map();
  const firstTramRides = [];
  const indexFinish = (map, ride, ends) => {
    const last = tramRideFinish(ride, ends, ride.tram ? tramLimit : limit);
    if (!last) return;
    appendTramOption(map, ride.stop, last);
  };
  if (tramDestinationWalks.size) {
    const tramBoards = new Set(links.keys());
    tramRides(tram, tramDays, tramBoards, now, Math.min(lastDepartureLimit, tramLimit), ride => indexFinish(tramFinishesByStop, ride, tramDestinationWalks));
  }
  const transferTramStops = new Set();
  if (tramOriginWalks.size) {
    tramRides(tram, tramDays, tramOriginWalks, now, tramLimit, ride => {
      const walk = tramOriginWalks.get(ride.stop);
      if (ride.dep < now + walk * 60) return;
      const last = tramRideFinish(ride, tramDestinationWalks, tramLimit);
      if (last) recordDirectTram(direct, ride, walk, last);
      if (ride.dep > firstDepartureLimit) return;
      firstTramRides.push(ride);
      if (!busDestinationWalks.size) return;
      for (let pos = ride.pos + 1; pos < ride.calls.length; pos++) {
        const [stop, , , flags] = ride.calls[pos];
        if (flags & 2) continue;
        transferTramStops.add(stop);
      }
    });
  }
  // 乗換候補の時刻表を先に要求し、出発地側の読み込みと並行する。
  const routes = transferTramStops.size ? routesAtStops(destinationIds) : null;
  const boardIds = tramTransferBusIds(transferTramStops, links, routes);
  const [transferRides, firstBusRides] = await Promise.all([
    boardIds.length ? tramSearchBusBoards(boardIds, days, now, lastDepartureLimit, routes) : [],
    tramFinishesByStop.size
      ? tramSearchBusBoards(originIds, days, now + busStartWalk * 60, firstDepartureLimit, null) : [],
  ]);
  if (!isCurrent()) return [];
  for (const ride of transferRides) indexFinish(busFinishesByStop, ride, busDestinationWalks);
  for (const map of [tramFinishesByStop, busFinishesByStop]) {
    for (const options of map.values()) options.sort((a, b) => a.ride.dep - b.ride.dep);
  }
  connectBusToTram(firstBusRides, busStartWalk, links, tramFinishesByStop, lastDepartureLimit, journeys);
  connectFromTram(tram, firstTramRides, tramOriginWalks, links, busFinishesByStop, tramFinishesByStop, Math.min(lastDepartureLimit, tramLimit), journeys);
  return selectTramJourneys(direct, journeys).map(({ first, walk, last, end, transferWalk }) =>
    tramItineraryCard(first, walk, last, end, transferWalk, destination, now,
      originPoint ?? (first.tram ? originStop : null)));
}
