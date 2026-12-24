"use strict";
// AbortSignal.timeout は Safari 15.4+、AbortSignal.any は Safari
// 17.4+ でしか使えない。無い環境で直接呼ぶと TypeError になり、
// 呼び出し側の読み込み（リアルタイム取得・路線情報・緯度経度など）
// ごと黙って死ぬ。無い時は AbortController で同じ意味を作る。
function timeoutSignal(ms) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

function anySignal(signals) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function") {
    return AbortSignal.any(signals);
  }
  const controller = new AbortController();
  for (const signal of signals) {
    if (!signal) continue;
    if (signal.aborted) {
      controller.abort();
      break;
    }
    signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  return controller.signal;
}

async function getJson(url, options = {}) {
  const { timeoutMs = 45000, onHeaders, ...fetchOptions } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...fetchOptions, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    onHeaders?.(response.headers);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

// 起動時に採用するデータの形の確認。JSON として読めても中身が空
// （{} など）のことがあり、そのまま進むとバス停一覧の作成で止まる。
// 必要な項目がそろっていない分は「取得できなかった」として扱い、
// 次の取得先を試すために使う。
function validLiteData(candidate) {
  // lite は検索用コア（stops と版・件数）だけを持つ。路線情報と
  // 緯度経度は別ファイル（stops-routes.json / stops-geo.json）に
  // 分けてあり、ensureRouteInfo / ensureGeo が後から補う。
  return !!candidate && Array.isArray(candidate.stops) && !!candidate.version;
}

// /api/ は SW がキャッシュしない。壊れたキャッシュを消せなくても復旧できる。
function recoveryJson(file) {
  return getJson("./api/timetable-recovery?file=" + encodeURIComponent(file), { cache: "no-store" });
}

async function fetchRecoveryLite() {
  await purgeVersionedDataCache(true);
  return recoveryJson("stops-lite.json").catch(() => null);
}

async function fetchRecoveryTimetable() {
  try {
    return await assembleTimetable(await fetchRecoveryLite(), recoveryJson);
  } catch {
    return null;
  }
}

let timetableChunks = null;
let fullTimetableRequest = null;

function timetableBucket(index, total, count) {
  if (!Number.isInteger(index) || index < 0 || index >= total || !Number.isInteger(count) || count <= 0) {
    return undefined;
  }
  return Math.floor(index * count / total);
}

function groupTimetableIndices(indices, total, count) {
  const byBucket = new Map();
  for (const index of indices) {
    const bucket = timetableBucket(index, total, count);
    if (bucket === undefined) continue;
    if (!byBucket.has(bucket)) byBucket.set(bucket, []);
    byBucket.get(bucket).push(index);
  }
  return byBucket;
}

function missingTimetableEntries(source, kind, bucketIndices) {
  if (kind === "trips") {
    return bucketIndices.some(index =>
      !Array.isArray(source.trips[index]) || !source.trips[index].length);
  }
  if (kind === "arrivals") {
    return bucketIndices.some(index => !Array.isArray(source.arrivals[source.stops[index].id]));
  }
  // 発車のないバス停の空オブジェクトも有効。
  return bucketIndices.some(index => {
    const id = source.stops[index]?.id;
    const rows = source.times[id];
    return !Object.prototype.hasOwnProperty.call(source.times, id) ||
      !rows || typeof rows !== "object" || Array.isArray(rows);
  });
}

function timetableEntries(chunk, kind, version) {
  const entries = chunk[kind];
  if (chunk.version !== version || !entries || typeof entries !== "object" || Array.isArray(entries)) {
    throw new Error("timetable chunk mismatch");
  }
  if (kind === "times" && !Object.keys(entries).length) {
    throw new Error("timetable chunk incomplete");
  }
  return entries;
}

function applyTimetableChunk(chunk, source, kind, version, hasMissingEntries) {
  const entries = timetableEntries(chunk, kind, version);
  if (data === source && timetableChunks) Object.assign(source[kind], entries);
  if (hasMissingEntries()) {
    throw new Error("timetable chunk incomplete");
  }
}

function loadFullTimetableFor(source) {
  return loadFullTimetable().then(ok => ok && data === source);
}

function ensureTimetableBuckets(kind, indices, total) {
  if (fullLoadFailed) return Promise.resolve(false);
  if (!timetableChunks) return null;
  const source = data;
  if (fullTimetableRequest) return fullTimetableRequest.then(ok => ok && data === source);
  const { version } = source;
  const count = kind === "trips" ? (source.tripChunkCount ?? source.chunkCount) : source.chunkCount;
  if (!Number.isInteger(count) || count <= 0 || !Number.isInteger(total) || total < 0 || !version) {
    return loadFullTimetableFor(source);
  }
  const cache = timetableChunks[kind];
  const pending = [];
  for (const [bucket, bucketIndices] of groupTimetableIndices(indices, total, count)) {
    const hasMissingEntries = () => data === source && missingTimetableEntries(source, kind, bucketIndices);
    if (!cache.has(bucket)) {
      const request = getJson(`./${kind}-chunks/${kind}-${bucket}.json`).then(chunk => {
        applyTimetableChunk(chunk, source, kind, version, hasMissingEntries);
        cache.set(bucket, null);
        return data === source;
      }).catch(() => loadFullTimetableFor(source));
      cache.set(bucket, request);
    }
    // 同じファイルでも呼び出しごとに必要な項目が違うため、取得完了後にも確認する。
    const request = cache.get(bucket);
    if (request) {
      pending.push(request.then(ok => {
        if (!ok || data !== source || !hasMissingEntries()) return ok;
        return loadFullTimetableFor(source);
      }));
    } else if (hasMissingEntries()) {
      pending.push(loadFullTimetableFor(source));
    }
  }
  return pending.length ? Promise.all(pending).then(results => results.every(Boolean)) : null;
}

// 市電からの乗換だけに使う。出発地側の通常のバケット取得とは独立させる。
async function ensureTramTimes(source, stopIds) {
  const chunks = timetableChunks;
  if (!chunks.tramTimes) {
    chunks.tramTimes = getJson("./tram-times.json")
      .then(chunk => timetableEntries(chunk, "times", source.version))
      .catch(() => null);
  }
  const times = await chunks.tramTimes;
  if (source !== data || fullLoadFailed) return false;
  if (!timetableChunks) return true;
  // 版違い・取得失敗・電停の変更で対象外になった分は従来のバケットで補う。
  const missing = [];
  for (const id of stopIds) {
    const rows = times?.[id];
    if (rows && typeof rows === "object" && !Array.isArray(rows)) source.times[id] = rows;
    else missing.push(id);
  }
  return ensureTimesForStops(missing) ?? true;
}

function ensureTimesForStops(stopIds, tramTransfer = false) {
  if (tramTransfer && timetableChunks && !fullTimetableRequest && !fullLoadFailed &&
      stopIds.some(id => !Object.prototype.hasOwnProperty.call(data.times, id))) {
    return ensureTramTimes(data, stopIds);
  }
  return ensureTimetableBuckets("times", stopIds.map(id => stopIndexById.get(id)), data.stops.length);
}

function ensureArrivalsForStops(stopIds) {
  return ensureTimetableBuckets("arrivals", stopIds.map(id => stopIndexById.get(id)), data.stops.length);
}

function ensureTripsFor(tripIndices) {
  return ensureTimetableBuckets("trips", tripIndices, data.tripCount);
}

function tripIndicesAtStops(stopIds) {
  const tripIndices = new Set();
  for (const id of stopIds) {
    for (const rows of Object.values(data.times[id] ?? {})) {
      for (const [, , , tripIndex] of rows) tripIndices.add(tripIndex);
    }
  }
  return tripIndices;
}

// null は読み込み済み。発車表示では同名ののりばも始発・終バス判定に使う。
function ensureStopDepartures(stopIds, includeSameName = false) {
  return loadStopDepartures(stopIds, includeSameName, tripIndicesAtStops);
}

function forEachRouteDeparture(stopIds, now, visit) {
  const midnight = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  const days = [-1, 0, 1].map(offset => serviceDay(midnight + offset * daySeconds));
  for (const id of stopIds) {
    for (const [group, rows] of Object.entries(data.times[id] ?? {})) {
      const runningDays = days.filter(day => runsOn(data.groups[group], day));
      for (const [minutes, , , index] of rows) {
        for (const day of runningDays) {
          visit(day.start + minutes * 60, index);
        }
      }
    }
  }
}

// directOptions と同じ運行日で、24時を超える発車分もそのまま数える。
function routeTripsHorizon(stopIds, now) {
  let latest = -Infinity;
  forEachRouteDeparture(stopIds, now, dep => { latest = Math.max(latest, dep); });
  return latest;
}

// 帰り検索は遅れを見込んで2時間前から上限を含める。始発は指定区間 [start, until) のみ。
function ensureRouteTripsWindow(stopIds, now, until, { start = now - 2 * 3600, exclusive = false } = {}) {
  if (until === Infinity) return ensureStopDepartures(stopIds);
  return loadStopDepartures(stopIds, false, ids => {
    const indices = new Set();
    forEachRouteDeparture(ids, now, (dep, index) => {
      if (dep >= start && (exclusive ? dep < until : dep <= until)) indices.add(index);
    });
    return indices;
  });
}

function loadStopDepartures(stopIds, includeSameName, selectTripIndices) {
  const timeStopIds = includeSameName
    ? [...new Set(stopIds.flatMap(id => stopsByName.get(stopsById.get(id)?.name) ?? [id]))]
    : stopIds;
  const timesRequest = ensureTimesForStops(timeStopIds);
  // 運行日を照合してから停車順を選ぶ。時刻と路線情報は並行で取得する。
  const routes = routeInfoReady ? null : ensureRouteInfo();
  const ensureTrips = () => ensureTripsFor(selectTripIndices(stopIds));
  if (!timesRequest && !routes) return ensureTrips();
  return Promise.all([timesRequest, routes]).then(([ok]) =>
    ok !== false && routeInfoReady && (ensureTrips() ?? true));
}

// 再描画（運行情報更新・休止中のローカル更新）ごとに窓を動かす。
// 運行日をまたぐ24時台以降も実際の発車時刻で比較する。終バスの
// 判定は同名の全のりばの times だけででき、末尾の停車順は不要。
function soonTripIndices(stopIds, { target = {}, limit = 10, filter }) {
  const now = Date.now() / 1000;
  const midnight = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  const days = [-1, 0, 1].map(offset => serviceDay(midnight + offset * daySeconds));
  const selected = new Set();
  const upcoming = [];
  let lastToday;
  const matches = (value, index, labels) => value == null || value === "" ||
    String(value) === String(index) || String(value) === labels[index];
  for (const id of stopIds) {
    for (const [group, rows] of Object.entries(data.times[id] ?? {})) {
      for (const day of days) {
        if (!runsOn(data.groups[group], day)) continue;
        for (const [minutes, route, head, index] of rows) {
          if (!matches(target.route, route, data.routes) || !matches(target.head, head, data.heads)) continue;
          const scheduled = day.start + minutes * 60;
          if (scheduled >= midnight && scheduled < midnight + daySeconds &&
              (!lastToday || scheduled > lastToday.scheduled)) lastToday = { scheduled, index };
          if (scheduled >= now) upcoming.push({ scheduled, index, route, head, stopId: id });
          // 遅延中の候補は未来の表示枠を消費しない。
          else if (scheduled >= now - 120 * 60) selected.add(index);
        }
      }
    }
  }
  // 終了後も「本日の終バスは出発済み」の判定に当日の実績が1件必要。
  if (lastToday && lastToday.scheduled < now) selected.add(lastToday.index);
  upcoming.sort((a, b) => a.scheduled - b.scheduled);
  // 絞り込んでも候補チップ用の通常枠を残し、該当便の表示枠を補う。
  const future = new Set();
  const filtered = new Set();
  for (const bus of upcoming) {
    if (future.size < limit) future.add(bus.index);
    if (filter && filtered.size < limit && filter(bus)) filtered.add(bus.index);
    if (future.size >= limit && (!filter || filtered.size >= limit)) break;
  }
  return [...selected, ...future, ...filtered];
}

function ensureStopDeparturesFirst(stopIds, includeSameName = false, options = {}) {
  return loadStopDepartures(stopIds, includeSameName,
    ids => options.isCurrent && !options.isCurrent() ? [] : soonTripIndices(ids, options));
}

// 通常の部分読み込みは失敗時に loadFullTimetable を呼ぶため、ここでは
// 同じ検証を使いつつ別の領域に組み立て、全件そろってから反映する。
async function assembleTimetable(lite, read) {
  if (!validLiteData(lite)) throw new Error("invalid lite");
  const { version, stops, tripCount, chunkCount, tripChunkCount = chunkCount } = lite;
  if (![tripCount, chunkCount, tripChunkCount].every(n => Number.isSafeInteger(n) && n > 0)
      || chunkCount > stops.length || tripChunkCount > tripCount) throw new Error("invalid counts");
  const [routes, geo] = await Promise.all([read("stops-routes.json"), read("stops-geo.json")]);
  if (routes.version !== version || geo.version !== version ||
      ![routes.routes, routes.heads, routes.groups, routes.stopRoutes, geo.geo].every(Array.isArray)
      || routes.stopRoutes.length !== stops.length || geo.geo.length !== stops.length) throw new Error("invalid stop data");
  const full = { ...lite, routes: routes.routes, heads: routes.heads, groups: routes.groups,
    stopRoutes: routes.stopRoutes, times: {}, trips: [] };
  full.stops = stops.map((stop, i) => {
    const [lat, lon] = geo.geo[i];
    return { ...stop, lat, lon };
  });
  for (const [kind, total, count] of [["times", stops.length, chunkCount], ["trips", tripCount, tripChunkCount]]) {
    const buckets = [...groupTimetableIndices(Array(total).keys(), total, count)];
    // 一度に数百件の通信を開始しない。
    const batchSize = 8;
    for (let start = 0; start < buckets.length; start += batchSize) {
      const batch = buckets.slice(start, start + batchSize);
      await Promise.all(batch.map(async ([bucket, indices]) => {
        const chunk = await read(`${kind}-chunks/${kind}-${bucket}.json`);
        const entries = timetableEntries(chunk, kind, version);
        if (Object.keys(entries).length !== indices.length ||
            missingTimetableEntries({ stops, [kind]: entries }, kind, indices)) {
          throw new Error("incomplete timetable");
        }
        Object.assign(full[kind], entries);
      }));
    }
  }
  return full;
}

function loadFullTimetable() {
  if (!timetableChunks) return Promise.resolve(true);
  if (fullTimetableRequest) return fullTimetableRequest;
  fullTimetableRequest = (async () => {
    let full;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const lite = await getJson("./stops-lite.json");
        full = await assembleTimetable(lite, file => getJson("./" + file));
        break;
      } catch {
        if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 3000));
      }
    }
    if (full == null) full = await fetchRecoveryTimetable();
    if (!full) {
      fullLoadFailed = true;
      return false;
    }
    timetableChunks = null;
    if (full.version === data.version) {
      mergeFullTimetable(full);
    } else {
      replaceTimetableVersion(full);
    }
    return true;
  })();
  return fullTimetableRequest;
}

function mergeFullTimetable(full) {
  data.times = full.times;
  data.trips = full.trips;
  // lite に分けていた路線情報・緯度経度も、全件読み込みで補える。
  if (!routeInfoReady) {
    data.routes = full.routes;
    data.heads = full.heads;
    data.groups = full.groups;
    data.stopRoutes = full.stopRoutes ?? [];
    stopRoutes = data.stopRoutes;
    routeInfoReady = true;
  }
  if (!geoReady) {
    full.stops.forEach((fullStop, index) => {
      const stop = data.stops[index];
      if (stop) { stop.lat = fullStop.lat; stop.lon = fullStop.lon; }
    });
    geoReady = true;
  }
  buildTripIndexes();
}

function replaceTimetableVersion(full) {
  data = full;
  buildStopIndexes();
  buildRouteCodeIndex();
  buildTripIndexes();
  // 時刻表の版が変わったら、旧版の対応表（便・路線）は別の便を
  // 指しかねないので外し、新しい版を取り直す。
  tripMap = [];
  routeMap = [];
  tripMapPromise = null;
  routeMapPromise = null;
  fares = {};
  faresPromise = null;
  faresState = "idle";
  // 組み立てた時刻表は路線情報・緯度経度も全部持っている。
  routeInfoReady = true;
  geoReady = true;
  routeInfoPromise = null;
  geoPromise = null;
  tripMapKicked = false;
  kickTripMap();
  void ensureRouteMap();
  showDataPeriod();
  checkDataUpdate();
  activeBus = null;
  clearAlightAlarm();
  $("details").hidden = true;
  if (selection && !(targetStopIds(selection) ?? []).some(id => stopsById.has(id))) {
    selection = null;
    $("departures").hidden = true;
  }
  renderRecentStops();
  renderPlaceFavorites();
  renderUsual();
  if (selection) renderDepartures();
  renderRouteResults();
}

// trip-map.json（便と RT の照合表）は発車案内の実データ表示に使う。
// lite が届くまでは読み始めず、初回の帯域を lite に
// 譲る。失敗しても時刻表ベースの表示は続く（照合できないだけ）。
// 対応表は時刻表の配列番号で引くため、ダイヤ改正で並びが変わった
// 旧版の表は別の便を指してしまう。版番号つきの表は時刻表と版が
// 一致する時だけ採用し、合わなければ少し待って一度だけ取り直す
// （SW の裏側更新で新しい表が保存されるのを待つ）。版番号の無い
// 旧形式は、件数が時刻表と一致する時だけ従来どおり使う。
function adoptTripMap(results) {
  if (!results || !data) return false;
  if (Array.isArray(results)) {
    if (results.length !== (data.tripCount ?? data.trips?.length)) return false;
    tripMap = results;
    return true;
  }
  if (results.version !== data.version || !Array.isArray(results.entries)) return false;
  tripMap = results.entries;
  return true;
}

// trip-map の読み込み開始は発車表示を初めて開く時まで遅らせる
// （速度改善3）。起動直後に先読みすると、未圧縮611KBの表が lite や
// 最初のバス停表示と帯域を取り合うため。開始は一度だけで、到着した
// ら RT を取り直して遅れ・現在位置を反映する。
let tripMapKicked = false;
function kickTripMap() {
  if (tripMapKicked) return;
  tripMapKicked = true;
  void ensureTripMap().then(results => {
    if (results) void refreshRealtime();
  });
}

function ensureTripMap() {
  if (!tripMapPromise) {
    const pending = (async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const results = await getJson("./trip-map.json", { timeoutMs: 12000 }).catch(() => null);
        if (adoptTripMap(results)) return results;
        if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 3000));
      }
      if (tripMapPromise === pending) tripMapPromise = null;
      return null;
    })();
    tripMapPromise = pending;
  }
  return tripMapPromise;
}

// stops-routes.json（路線情報）は lite と分けた分。版が時刻表と
// 一致する時だけ採用する（古い版の路線情報は別の便・路線を指し
// かねないため、trip-map と同じ扱い）。取れなければ分割ファイル一式を
// 取り直す。
function adoptRouteInfo(results) {
  if (!results || !data) return false;
  if (results.version !== data.version) return false;
  if (!Array.isArray(results.routes) || !Array.isArray(results.heads)
    || !Array.isArray(results.groups) || !Array.isArray(results.stopRoutes)) return false;
  data.routes = results.routes;
  data.heads = results.heads;
  data.groups = results.groups;
  data.stopRoutes = results.stopRoutes;
  stopRoutes = results.stopRoutes;
  routeInfoReady = true;
  return true;
}

function onRouteInfoReady() {
  buildRouteCodeIndex();
  // 期間表示と更新通知は groups が要るので、lite 起動時は路線情報の
  // 到着を待ってここで出す（start 側の呼び出しは groups が空の間
  // 何もしない）。
  showDataPeriod();
  checkDataUpdate();
  paintServiceType();
  renderUsual();
  renderSimpleViews();
  renderRouteResults();
  if (selection) renderDepartures();
  void refreshRealtime();
}

function ensureRouteInfo() {
  if (routeInfoReady) return null;
  if (!routeInfoPromise) {
    const pending = (async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const results = await getJson("./stops-routes.json", { timeoutMs: 12000 }).catch(() => null);
        if (adoptRouteInfo(results)) {
          onRouteInfoReady();
          return results;
        }
        if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 3000));
      }
      await loadFullTimetable().catch(() => null);
      if (routeInfoReady) {
        onRouteInfoReady();
        return true;
      }
      if (routeInfoPromise === pending) routeInfoPromise = null;
      return null;
    })();
    routeInfoPromise = pending;
  }
  return routeInfoPromise;
}

// stops-geo.json（バス停の緯度経度）も lite と分けた分。stops と
// 同じ並びの [lat, lon] を各バス停へ戻す。近くのバス停・施設の
// 目安表示・地図が使う。取れない間は座標を使う表示だけが休み、
// 検索や発車表示は座標なしでも動く（利用側は有限値だけを使う）。
function adoptGeo(results) {
  if (!results || !data) return false;
  if (results.version !== data.version || !Array.isArray(results.geo)) return false;
  if (results.geo.length !== data.stops.length) return false;
  data.stops.forEach((stop, index) => {
    const point = results.geo[index];
    if (point) {
      stop.lat = point[0];
      stop.lon = point[1];
    }
  });
  geoReady = true;
  return true;
}

function ensureGeo() {
  if (geoReady) return null;
  if (!geoPromise) {
    const pending = (async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const results = await getJson("./stops-geo.json", { timeoutMs: 12000 }).catch(() => null);
        if (adoptGeo(results)) return results;
        if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 3000));
      }
      return null;
    })();
    geoPromise = pending;
    const release = () => {
      if (geoPromise === pending) geoPromise = null;
    };
    pending.then(release, release);
  }
  return geoPromise;
}

// route-map.json（アラートと路線の対応づけ）も trip-map と同じ扱い。
function adoptRouteMap(results) {
  if (!results || !data) return false;
  if (Array.isArray(results)) {
    if (results.length !== data.routes?.length) return false;
    routeMap = results;
    return true;
  }
  if (results.version !== data.version || !Array.isArray(results.entries)) return false;
  routeMap = results.entries;
  return true;
}

function ensureRouteMap() {
  if (!routeMapPromise) {
    const pending = (async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const results = await getJson("./route-map.json", { timeoutMs: 12000 }).catch(() => null);
        if (adoptRouteMap(results)) return results;
        if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 3000));
      }
      if (routeMapPromise === pending) routeMapPromise = null;
      return null;
    })();
    routeMapPromise = pending;
  }
  return routeMapPromise;
}

// 均一運賃とゾーン索引は運賃を表示する詳細画面を開くまで読まない。
// 届いたら発車カードと詳細の運賃表示を作り直す。失敗しても運賃が
// 出ないだけで他の表示は止めず、次の詳細表示で再試行する。
function ensureFareIndex() {
  if (faresState === "failed") faresPromise = null;
  if (!faresPromise) {
    faresState = "loading";
    const request = getJson("./fares-index.json").then(results => {
      if (request !== faresPromise) return null; // 時刻表の差し替え前の応答
      // 運賃表が別の版の時刻表に合わせて作られていたら、停留所・路線の
      // 並び順がずれて別の運賃を出すおそれがあるので使わない（運賃が
      // 出ないだけにする）。版の記録が無い古い運賃表は従来どおり使う。
      if (results.dataVersion && data?.version && results.dataVersion !== data.version) {
        throw new Error("fares version mismatch");
      }
      fares = { ...results, buckets: new Map(), pending: new Map() };
      faresState = "ready";
      renderDepartures();
      if (activeBus) renderDetailFare(activeBus);
      updateDetails();
      return results;
    }).catch(() => {
      if (request !== faresPromise) return null;
      faresState = "failed";
      if (activeBus) renderDetailFare(activeBus);
      return null;
    });
    faresPromise = request;
  }
  return faresPromise;
}

// fareTo は索引の取得後だけここに来る。同じ乗車ゾーンの通信は共有する。
function ensureFareBucketForStop(stopIndex) {
  const index = fares;
  const zone = index.zones?.[stopIndex];
  if (!(zone >= 0)) return;
  const number = zone % index.bucketCount;
  if (index.buckets.has(number)) return;
  if (!index.pending.has(number)) {
    const request = getJson(`./fares-buckets/fares-${number}.json`).then(bucket => {
      if (index !== fares || bucket.dataVersion !== index.dataVersion ||
          (data?.version && bucket.dataVersion !== data.version)) return;
      index.buckets.set(number, bucket);
      updateDetails();
      updateItineraryFare();
      renderItinDetailFare();
    }).catch(() => {
      // 通信失敗時は金額を出さず、次の表示で再試行する。
    }).finally(() => index.pending.delete(number));
    index.pending.set(number, request);
  }
  return index.pending.get(number);
}

// バス停まわりの索引（検索・お気に入り・いつものバス停で使う）。
// stops-lite.json の内容だけで作れる。
function buildStopIndexes() {
  stopIndexById = new Map();
  stopsById = new Map();
  stopsByName = new Map();
  stopsByLabel = new Map();
  stopSearch = data.stops.map((stop, index) => {
    const { id, name } = stop;
    stopIndexById.set(id, index);
    stopsById.set(id, stop);
    if (!stopsByName.has(name)) stopsByName.set(name, []);
    stopsByName.get(name).push(id);
    const key = groupKey(stop);
    if (!stopsByLabel.has(key)) stopsByLabel.set(key, []);
    stopsByLabel.get(key).push(id);

    // 並び替え用に整えた名前と読みを部分一致にも使い、二重の変換を避ける。
    // 境目の空白が検索に残る場合だけ、従来どおり連結してから整える。
    const yomi = stop.yomi ?? "";
    const nameKey = normalize(name);
    const yomiKey = normalize(yomi);
    const search = /\s$/.test(name) || /^\s/.test(yomi)
      ? normalize(`${name}\n${yomi}`)
      : `${nameKey}\n${yomiKey}`.trim();
    return { stop, search, nameKey, yomiKey };
  });
}

// 便まわりの索引。本体データ（trips / times）が揃ってから作る。
function buildTripIndexes() {
  // バス停ごとに「通る路線」（降車のみの停車も含む）を用意する。
  // 便→路線は times の行から引けるので、便の停車列を走査して集める。
  const routeByTrip = new Map();
  for (const departuresByGroup of Object.values(data.times)) {
    for (const rows of Object.values(departuresByGroup)) {
      for (const row of rows) routeByTrip.set(row[3], row[1]);
    }
  }
  stopRoutes = data.stops.map(() => null);
  data.trips.forEach((stopCalls, tripIndex) => {
    const route = routeByTrip.get(tripIndex);
    if (route === undefined) return;
    for (const [stopIndex] of stopCalls) {
      (stopRoutes[stopIndex] || (stopRoutes[stopIndex] = new Set())).add(route);
    }
  });
}

function dataLastDayText() {
  // groups がまだ届いていない（空）・終了日が壊れている時は、壊れた
  // 日付を出さないよう空文字を返す。空配列に Math.max をかけると
  // -Infinity になり、そのまま整形すると「-Inf年NaN月NaN日」に
  // なってしまうため、8桁の日付として読める値だけを使う。
  const ends = data.groups
    .map(group => String(group.end ?? ""))
    .filter(end => /^\d{8}$/.test(end));
  if (!ends.length) return "";
  const text = ends.reduce((a, b) => (a > b ? a : b));
  const month = Number(text.slice(4, 6));
  const day = Number(text.slice(6, 8));
  if (month < 1 || month > 12 || day < 1 || day > 31) return "";
  return `${text.slice(0, 4)}年${month}月${day}日`;
}

function showDataPeriod() {
  const last = dataLastDayText();
  if (last) {
    $("data-period").textContent = `時刻表データは${last}までの分です。`;
    // 時刻表を開いた画面の末尾にも、出典と「いつのデータか」を1行出す
    // （フッターの出典表記と同じ提供元。時点はフッターと同じく
    // groups の終了日の最大＝データに実在する値だけを使う）。
    const source = $("timetable-source");
    if (source) {
      source.textContent = `時刻表データ：バスきたくまさん（熊本県バス協会）・各事業者のGTFSデータをもとにしています（${last}までの分）`;
    }
  }
}

// 時刻表の版（内容ハッシュ）とサービス期間（groups の開始・終了）、
// 停留所数・便数の組み合わせを指紋として、データの差し替えを検知する。
const dataFingerprintKey = "kumamoto-bus-data-fingerprint";
function dataFingerprint() {
  const periods = data.groups
    .map(group => `${group.start ?? 0}-${group.end ?? 0}`)
    .sort()
    .join(",");
  return `${data.version ?? ""}|${periods}|stops:${data.stops.length}|trips:${data.tripCount ?? data.trips?.length ?? 0}`;
}

// 版変更時は分割時刻表・運賃・対応表を消す。復旧時には検索用データも消す。
const dataCacheName = "busdoko-data";
const versionedDataPath = /^\/(?:tram-times\.json|fares-index\.json|fares-buckets\/fares-\d+\.json|trip-map\.json|route-map\.json|arrivals-chunks\/arrivals-\d+\.json|times-chunks\/times-\d+\.json|trips-chunks\/trips-\d+\.json)$/;

async function deleteDataCacheEntries(matches) {
  try {
    if (typeof caches === "undefined") return;
    const cache = await caches.open(dataCacheName);
    const requests = await cache.keys();
    await Promise.all(requests.map(request =>
      matches(new URL(request.url).pathname) ? cache.delete(request) : null));
  } catch { /* 掃除できなくても表示は続ける */ }
}

function purgeVersionedDataCache(includeStops = false) {
  return deleteDataCacheEntries(path => versionedDataPath.test(path) ||
    (includeStops && /^\/stops-(?:lite|routes|geo)\.json$/.test(path)));
}

// 初回は指紋を保存するだけで知らせない。2回目以降に指紋が変わっていたら
// 「新しくなりました」の帯を一度だけ出し、表示した時点で指紋を更新する。
function checkDataUpdate() {
  // groups は路線情報（stops-routes.json）側にあり、lite 起動直後は
  // まだ届いていない。その状態で判定すると期間が空の指紋を保存して
  // しまい、壊れた期限日まで出してしまう。到着後に onRouteInfoReady
  // から呼び直すので、ここでは何もせず戻る。
  if (!data.groups.length) return;
  const current = dataFingerprint();
  let saved = null;
  try {
    saved = localStorage.getItem(dataFingerprintKey);
    localStorage.setItem(dataFingerprintKey, current);
  } catch {
    // 保存できない環境ではお知らせ自体を出さない（毎回出るのを防ぐ）。
    return;
  }
  if (saved === null || saved === current) return;
  // 時刻表が差し替わった。旧版に紐づく大きなキャッシュは、版不一致から
  // 全件再取得に化ける原因になるうえ端末に残り続けるので、ここで消す
  // （新しい版の分は、必要になった時に取り直される）。
  purgeVersionedDataCache();
  const last = dataLastDayText();
  $("data-update-text").textContent =
    `時刻表データが新しくなりました${last ? `（${last}までの時刻表）` : ""}。`;
  $("data-update").hidden = false;
}

$("data-update-close")?.addEventListener("click", () => {
  $("data-update").hidden = true;
});

