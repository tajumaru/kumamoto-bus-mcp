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

function ensureTimesForStops(stopIds) {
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

function loadStopDepartures(stopIds, includeSameName, selectTripIndices) {
  const timeStopIds = includeSameName
    ? [...new Set(stopIds.flatMap(id => stopsByName.get(stopsById.get(id)?.name) ?? [id]))]
    : stopIds;
  const timesRequest = ensureTimesForStops(timeStopIds);
  const ensureTrips = () => ensureTripsFor(selectTripIndices(stopIds));
  const timetableRequest = timesRequest ? timesRequest.then(ok => ok && (ensureTrips() ?? true)) : ensureTrips();
  // 発車表示は路線情報（路線名・行き先・運行日）も要る。まだ届いて
  // いなければ、その到着も「読み込み中」に含めて表示を待たせる。
  if (routeInfoReady) return timetableRequest;
  const routeRequest = ensureRouteInfo();
  if (!routeRequest) return timetableRequest;
  return timetableRequest ? timetableRequest.then(ok => routeRequest.then(() => ok)) : routeRequest.then(() => true);
}

// 発車表示の先行読み込みの対象（速度改善5）。バス停の全便分の
// 停車順を取り終えるまで待つと初回表示までの転送が大きくなるため、
// まずは「走行中かもしれない直近の発車（2時間前まで）と、これから
// の10本と、その日の最後の2本」だけを先に読む。停車順がまだ無い
// 便は busesAtStop が対象から外すので、先行分だけでも一覧は正しい
// （残りは後追いが終わった時点で描き直す）。
function soonTripIndices(stopIds) {
  const now = Date.now() / 1000;
  const midnight = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  const nowMinutes = (now - midnight) / 60;
  const departures = [];
  for (const id of stopIds) {
    for (const groupDepartures of Object.values(data.times[id] ?? {})) {
      for (const [minutes, , , tripIndex] of groupDepartures) departures.push([minutes, tripIndex]);
    }
  }
  if (!departures.length) return [];
  departures.sort((a, b) => a[0] - b[0]);
  const selectedTrips = new Set();
  let start = departures.findIndex(([minutes]) => minutes >= nowMinutes - 120);
  if (start < 0) start = 0;
  let upcomingCount = 0;
  for (let i = start; i < departures.length && selectedTrips.size < 48; i++) {
    const [minutes, tripIndex] = departures[i];
    if (!selectedTrips.has(tripIndex)) {
      selectedTrips.add(tripIndex);
      if (minutes >= nowMinutes) upcomingCount++;
    }
    if (upcomingCount >= 10) break;
  }
  // その日の最後の便（終バスの印に使う）も先に含める。
  for (let i = Math.max(0, departures.length - 2); i < departures.length; i++) selectedTrips.add(departures[i][1]);
  // その日の残りが少ない時は、先頭（翌日の最初の便）も拾う。
  if (upcomingCount < 10) {
    for (let i = 0; i < departures.length && upcomingCount < 10; i++) {
      if (!selectedTrips.has(departures[i][1])) {
        selectedTrips.add(departures[i][1]);
        upcomingCount++;
      }
    }
  }
  return [...selectedTrips];
}

// 先行分（発車時刻＋次の数便の停車順＋路線情報）の読み込み。
// ensureStopDepartures（全便分）と同じ「null = 済み、Promise =
// 読み込み中」の約束で返す。
function ensureStopDeparturesFirst(stopIds, includeSameName = false) {
  return loadStopDepartures(stopIds, includeSameName, soonTripIndices);
}

// 後追い読み込み（そのバス停の全便分の停車順）の開始を遅らせる
// （軽量化その2）。バス停を開いた直後は、先行分（直近の発車＋終バス）
// だけで表示が成り立つため、残りを即座に読み始めると、大きな
// バスターミナルでは分割ファイルが百数十本・約1MB（圧縮時）一斉に
// 流れて、スマホの通信量と電池を食う。そこで後追いは「画面が落ち
// 着いてから」に寄せる：
// - 下限 2.5 秒までは始めない（アイドル通知が早く来ても待つ）。
// - 上限 4 秒までには始める（requestIdleCallback があれば、その
//   間のアイドルでも始める）。
// - 開始時点で表示中のバス停が変わっていたら、その分は読み始め
//   ない（今のバス停の後追いは、その表示側が別に予約している）。
// スクロールは合図にしない：バス停を開く操作自体が表示位置まで
// 自動でスクロールするため、利用者の意思と見分けがつかない。
// 読み終えた後の描き直しは呼び出し側の従来どおりの約束に乗る。
const restLoadMinDelayMs = 2500;
const restLoadMaxDelayMs = 4000;
function scheduleRestLoad(run, isCurrent) {
  let fired = false;
  const startedAt = Date.now();
  const start = () => {
    if (fired) return;
    fired = true;
    if (isCurrent()) run();
  };
  const fire = () => {
    if (fired) return;
    const elapsed = Date.now() - startedAt;
    if (elapsed < restLoadMinDelayMs) {
      setTimeout(fire, restLoadMinDelayMs - elapsed);
      return;
    }
    start();
  };
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(fire, { timeout: restLoadMaxDelayMs });
  }
  setTimeout(fire, restLoadMaxDelayMs);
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

// fares.json（約3.4MB）は運賃を表示する詳細画面を開くまで読まない。
// 届いたら発車カードと詳細の運賃表示を作り直す。失敗しても運賃が
// 出ないだけで他の表示は止めず、次の詳細表示で再試行する。
function ensureFares() {
  if (faresState === "failed") faresPromise = null;
  if (!faresPromise) {
    faresState = "loading";
    faresPromise = getJson("./fares.json").then(results => {
      // 運賃表が別の版の時刻表に合わせて作られていたら、停留所・路線の
      // 並び順がずれて別の運賃を出すおそれがあるので使わない（運賃が
      // 出ないだけにする）。版の記録が無い古い運賃表は従来どおり使う。
      if (results.dataVersion && data?.version && results.dataVersion !== data.version) {
        throw new Error("fares version mismatch");
      }
      fares = results;
      faresState = "ready";
      renderDepartures();
      if (activeBus) renderDetailFare(activeBus);
      updateDetails();
      return results;
    }).catch(() => {
      faresState = "failed";
      if (activeBus) renderDetailFare(activeBus);
      return null;
    });
  }
  return faresPromise;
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
const versionedDataPath = /^\/(?:fares\.json|trip-map\.json|route-map\.json|arrivals-chunks\/arrivals-\d+\.json|times-chunks\/times-\d+\.json|trips-chunks\/trips-\d+\.json)$/;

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

