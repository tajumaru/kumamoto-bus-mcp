"use strict";
let mapBusIndex = null;
let routeFollowsRoad = false;
const roadRouteFailure = "道路経路を取得できないため、バス停を直線で結んでいます。";

// 路線ライン一式（白い縁取り・通過済み区間・主ライン）と
// 停留所マーカー、その土台の座標列をまとめて取り除く。
function removeRoute() {
  routeLine?.remove();
  routeLine = undefined;
  routeCasing?.remove();
  routeCasing = undefined;
  routePassedLine?.remove();
  routePassedLine = undefined;
  routeStopsLayer?.remove();
  routeStopsLayer = undefined;
  routeLatLngs = undefined;
  routeFollowsRoad = false;
  myLocationLayer?.remove();
  myLocationLayer = undefined;
}

// 地図のピン（divIcon・外部画像なし）。配色は熊本城ブラック＋金に統一し、
// 種類ごとに地と芯の明暗・大きさを変えて、重なっても判別できるようにする。
// 車両マーカー（オレンジの丸＋「バス」ラベル）は対象外で従来どおり。
function pinIcon(className, size) {
  return L.divIcon({
    className: "",
    html: `<div class="map-pin ${className}"></div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -size / 2],
  });
}
function stopPinIcon(variant) {
  if (variant === "boarding") return pinIcon("map-pin-stop boarding", 23);
  if (variant === "end") return pinIcon("map-pin-stop end", 19);
  if (variant === "passed") return pinIcon("map-pin-stop passed", 11);
  return pinIcon("map-pin-stop", 15);
}
function mePinIcon() {
  return pinIcon("map-pin-me", 17);
}

// 詳細の地図の凡例（右下の小さいカード）。印の見た目は実際のピンと
// 同じ .map-pin-stop のクラスを使い回し、色・形が実装とずれない
// ようにする。Leaflet のコントロールとして地図の中に出すので、
// 地図を開いた時だけ見え、閉じれば一緒に隠れる。カードの上でも
// 地図を掴めるよう、クリックは通す（pointer-events は CSS で切る）。
function addStopLegend() {
  if (!map || typeof L === "undefined" || !L.control) return;
  const legend = L.control({ position: "bottomright" });
  legend.onAdd = () => {
    const box = element("div", undefined, "map-stop-legend");
    const rows = [
      ["boarding", "乗るバス停"],
      ["", "これからのバス停"],
      ["passed", "もう通ったバス停"],
      ["end", "終点"],
    ];
    for (const [variant, label] of rows) {
      const row = element("div", undefined, "map-stop-legend-row");
      const cell = element("span", undefined, "map-stop-legend-pin");
      cell.append(element("div", undefined, `map-pin map-pin-stop${variant ? ` ${variant}` : ""}`));
      row.append(cell, element("span", label));
      box.append(row);
    }
    return box;
  };
  legend.addTo(map);
}

function mapBoardingStopIds() {
  const boardingIds = new Set([activeBus.stopId]);
  if (selection) {
    const anchor = selection.stopId ? stopsById.get(selection.stopId) : undefined;
    const ids = selection.ids ?? (anchor ? stopsByLabel.get(groupKey(anchor)) ?? [selection.stopId]
      : stopsByName.get(selection.stopName));
    for (const id of ids ?? []) boardingIds.add(id);
  }
  return boardingIds;
}

function createRouteStopMarker(stop, variant) {
  const marker = L.marker([stop.lat, stop.lon], { icon: stopPinIcon(variant) });
  if (variant === "boarding" || variant === "end") {
    const offsetY = variant === "boarding" ? -13 : -11;
    marker.bindTooltip(element("span", stop.name),
      { permanent: true, direction: "top", offset: [0, offsetY], className: "stop-label" });
  }
  return marker;
}

// 経由する停留所を地図にピンで出す。線だけでは「どの停留所を
// 通って、自分の乗る停留所がどこか」が分からないため。
// 通過済み（車両の現在位置 at 以前）は色を落としたうえに小さい中抜きの
// 輪にし、形でも判別できるようにする。まだ先は黒地＋金の縁のピン。
// 乗車停留所は金地で大きく、名前ラベルを常時表示する。
// 終点も名前ラベルを常時表示する。updateDetails のたびに作り直すので、
// リアルタイム更新で線が描き直されても二重描画にはならない。
function drawStopMarkers(calls, at, live) {
  routeStopsLayer?.remove();
  routeStopsLayer = undefined;
  if (!map || !routeLine) return;
  const boardingIds = mapBoardingStopIds();
  const group = L.layerGroup();
  for (const [position, [stopIndex]] of calls.entries()) {
    const stop = mapStopWithCoordinates(stopIndex);
    if (!stop) continue;
    const boarding = boardingIds.has(stop.id);
    const terminus = position === calls.length - 1;
    const passed = at >= 0 && position <= at;
    // 乗車停留所が終点や通過済みでも、乗車ピンを優先する。
    const variant = boarding ? "boarding" : terminus ? "end" : passed ? "passed" : "";
    const marker = createRouteStopMarker(stop, variant);
    const call = estimate(activeBus, position, false, live);
    const popup = element("div");
    popup.append(element("strong", stop.name), element("br"),
      document.createTextNode(`${timeText(call.predicted)}${boarding ? "（ここから乗車）" : terminus ? "（終点）" : ""}`));
    marker.bindPopup(popup);
    group.addLayer(marker);
  }
  routeStopsLayer = group.addTo(map);
}

// 座標同士の距離（m）。distanceMeters と同じハーバーサイン式で、
// [lat, lon] の組同士を測る。
function pointDistanceMeters([lat1, lon1], [lat2, lon2]) {
  const rad = Math.PI / 180;
  const distance = Math.sin((lat2 - lat1) * rad / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lon2 - lon1) * rad / 2) ** 2;
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(distance)));
}

function mapStopWithCoordinates(stopIndex) {
  const stop = data.stops[stopIndex];
  return stop && Number.isFinite(stop.lat) && Number.isFinite(stop.lon) ? stop : null;
}

function nearestRoutePointIndex(points, stop, startIndex) {
  let nearestIndex = -1;
  let bestSquaredDistance = Infinity;
  for (let index = startIndex; index < points.length; index++) {
    const [lat, lon] = points[index];
    const squaredDistance = (lat - stop.lat) ** 2 + (lon - stop.lon) ** 2;
    if (squaredDistance < bestSquaredDistance) {
      bestSquaredDistance = squaredDistance;
      nearestIndex = index;
    }
  }
  return nearestIndex;
}

function cumulativeRouteMeters(points) {
  const meters = [0];
  for (let index = 1; index < points.length; index++) {
    meters.push(meters[index - 1] + pointDistanceMeters(points[index - 1], points[index]));
  }
  return meters;
}

// バスの現在位置（calls の from 番目）から乗車停留所（to 番目）までの
// 残り距離（m）を、ルート線の形状に沿って累積して測る。
// 地図のルート線（OSRM の道路形状。取得前は停留所列そのもの）が
// ある時はその頂点列を使い、無い時は間の停留所座標を順に結んだ線で
// 測る。どちらの場合も測り方は「線沿いの累積」で一貫させる。
// 座標が足りない・対応が取れない時は null（表示を出さない）。
function remainingDistanceMeters(calls, from, to) {
  if (!calls || from < 0 || to <= from || to >= calls.length) return null;
  const stopAt = position => mapStopWithCoordinates(calls[position][0]);
  if (!stopAt(from) || !stopAt(to)) return null;
  if (!(routeLatLngs?.length >= 2 && mapBusIndex === activeBus?.index)) {
    // ルート線が無い時は、間の停留所座標を順に結んだ線で測る。
    let meters = 0;
    let previous = null;
    for (let position = from; position <= to; position++) {
      const stop = stopAt(position);
      if (!stop) return null;
      if (previous) meters += pointDistanceMeters(previous, [stop.lat, stop.lon]);
      previous = [stop.lat, stop.lon];
    }
    return { meters, road: false };
  }
  // ルート線の頂点列に沿って測る。各停留所の頂点は停車順に前方へ
  // たどって対応付ける。同じ停留所に2回停まる便（循環・往復）でも、
  // 序盤の出現ではなく停車順どおりの到達点を拾うため。
  const points = routeLatLngs;
  const metersAtPoint = cumulativeRouteMeters(points);
  let cursor = nearestRoutePointIndex(points, stopAt(from), 0);
  if (cursor < 0) return null;
  const startMeters = metersAtPoint[cursor];
  for (let position = from + 1; position <= to; position++) {
    const stop = stopAt(position);
    if (!stop) return null;
    const next = nearestRoutePointIndex(points, stop, cursor);
    if (next < 0) return null;
    cursor = next;
  }
  const meters = metersAtPoint[cursor] - startMeters;
  return meters > 0 ? { meters, road: routeFollowsRoad } : null;
}

function distanceText(meters) {
  if (meters == null || !Number.isFinite(meters)) return "";
  if (meters < 1000) return `約${Math.round(meters / 10) * 10}m`;
  return `約${(meters / 1000).toFixed(1)}km`;
}

// 現在位置（calls の at 番目の停留所）より前を通過済み区間として
// グレーで描き直し、残りを主ラインの色で残す。
// 現在位置が取れない時（at < 0）は全線を主ラインのままにする。
function applyRouteSplit(at, calls) {
  if (!routeLine || !routeLatLngs?.length) return;
  let split = 0;
  if (at > 0 && calls?.length) {
    const stop = mapStopWithCoordinates(calls[Math.min(at, calls.length - 1)][0]);
    if (stop) split = Math.max(0, nearestRoutePointIndex(routeLatLngs, stop, 0));
  }
  routePassedLine?.setLatLngs(split > 0 ? routeLatLngs.slice(0, split + 1) : []);
  routeLine.setLatLngs(routeLatLngs.slice(split));
}

// 地図を開いた時、端末の現在地が取れれば自分の位置もピンで出す。
// 取れない・許可されない時は静かに何もしない（エラー表示はしない）。
// 表示範囲は路線に合わせたままで、現在地へは寄せない。
function showMyLocation(request) {
  if (!navigator.geolocation || !map) return;
  navigator.geolocation.getCurrentPosition(position => {
    if (request.signal.aborted || !map) return;
    const { latitude, longitude } = position.coords;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    myLocationLayer?.remove();
    myLocationLayer = L.marker([latitude, longitude], { icon: mePinIcon() })
      .addTo(map).bindTooltip("現在地", { direction: "top", offset: [0, -10], className: "stop-label" });
  }, () => {}, { timeout: 10000, maximumAge: 60000 });
}

// 地図ライブラリ（Leaflet）は起動時には読まず、「地図を見る」を開いた
// 時だけ自前ホストのものを読み込む（外部CDNへの依存もなくなる）。
// 読み込み中の処理と成功した結果を共有し、失敗時は次回に再試行する。
let leafletPromise;
function ensureLeaflet() {
  if (window.L) return Promise.resolve(true);
  if (!leafletPromise) {
    leafletPromise = new Promise(resolve => {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = "/vendor/leaflet/leaflet.css";
      const script = document.createElement("script");
      script.src = "/vendor/leaflet/leaflet.js";
      const fail = () => {
        link.remove();
        script.remove();
        leafletPromise = undefined;
        resolve(false);
      };
      link.onload = () => document.head.append(script);
      link.onerror = fail;
      script.onload = () => {
        // 既定マーカー画像の参照先を自前ホストに固定する
        // （通常は divIcon しか使わないが、保険として）。
        if (!window.L) return fail();
        L.Icon.Default.mergeOptions({
          iconUrl: "/vendor/leaflet/images/marker-icon.png",
          iconRetinaUrl: "/vendor/leaflet/images/marker-icon-2x.png",
          shadowUrl: "/vendor/leaflet/images/marker-shadow.png",
        });
        resolve(true);
      };
      script.onerror = fail;
      document.head.append(link);
    });
  }
  return leafletPromise;
}

function isCurrentMapRequest(bus, request) {
  return routeRequest === request && !request.signal.aborted &&
    mapBusIndex === bus.index && activeBus?.index === bus.index;
}

function showRouteMap() {
  $("map").hidden = false;
  if (!map) {
    map = L.map("map");
    // 左下の旗＋Leaflet 表記（attribution の prefix）は出さない。
    // © OpenStreetMap のクレジットはタイル側の設定で残る。
    map.attributionControl.setPrefix("");
    // タイルは OSM 標準。色が淡く道路と川が読み取りやすいため、
    // 青い路線ラインやマーカーが埋もれにくい。
    // 路線ラインやマーカーはタイルとは別レイヤーなので影響を受けない。
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
    }).addTo(map);
    addStopLegend();
  }
}

function fitRouteBounds(bounds) {
  map.fitBounds(bounds, { padding: [25, 25], maxZoom: 16 });
}

function drawInitialRoute(points) {
  removeRoute();
  routeLatLngs = points;
  // 地図の道路色（赤・緑・紫）に埋もれないよう、白い縁取りを下に敷き、
  // 主ラインは実線の青にする。通過済み区間は別レイヤーでグレーに描く。
  routeCasing = L.polyline(points, { color: "#ffffff", weight: 10, opacity: 0.85 }).addTo(map);
  routePassedLine = L.polyline([], { color: "#8a8a8a", weight: 5 }).addTo(map);
  routeLine = L.polyline(points, { color: "#0b5fff", weight: 5 }).addTo(map);
  map.invalidateSize();
  fitRouteBounds(routeLine.getBounds());
  updateDetails();
}

async function loadMap(bus, request) {
  const leafletReady = await ensureLeaflet();
  if (!isCurrentMapRequest(bus, request)) return false;
  if (!leafletReady) return false;
  await ensureGeo();
  if (!isCurrentMapRequest(bus, request)) return false;
  const trip = data.trips?.[bus.index];
  if (!trip?.length) return false;
  const points = trip.map(([index]) => data.stops[index])
    .filter(stop => Number.isFinite(stop.lat) && Number.isFinite(stop.lon))
    .map(stop => [stop.lat, stop.lon]);
  if (!points.length) return false;
  showRouteMap();
  drawInitialRoute(points);
  showMyLocation(request);
  if (points.length < 2) return true;
  // Leaflet は緯度・経度、OSRM は経度・緯度の順。
  const coordinates = points.map(([lat, lon]) => `${lon},${lat}`).join(";");
  try {
    const response = await fetch(
      `https://router.project-osrm.org/route/v1/driving/${coordinates}?overview=full&geometries=geojson`,
      { signal: anySignal([request.signal, timeoutSignal(8000)]) },
    );
    if (!response.ok) throw new Error();
    const result = await response.json();
    const geometry = result.routes?.[0]?.geometry?.coordinates;
    if (!geometry?.length) throw new Error();
    if (!isCurrentMapRequest(bus, request)) return false;
    const geometryLatLngs = geometry.map(([lon, lat]) => [lat, lon]);
    routeLatLngs = geometryLatLngs;
    routeFollowsRoad = true;
    routeCasing?.setLatLngs(geometryLatLngs);
    updateDetails();
    fitRouteBounds(L.latLngBounds(geometryLatLngs));
  } catch {
    if (isCurrentMapRequest(bus, request)) {
      $("detail-status").hidden = false;
      $("detail-status").textContent = roadRouteFailure;
    }
  }
  return true;
}

$("share-bus").addEventListener("click", shareBusStatus);
$("simple-share-bus").addEventListener("click", shareBusStatus);

$("map-toggle").addEventListener("click", async () => {
  const mapEl = $("map");
  const toggle = $("map-toggle");
  if (!mapEl.hidden) {
    routeRequest?.abort();
    // 道路経路の取得を中断した場合は、同じバスでも次に開くときに再取得する。
    if (!routeFollowsRoad) mapBusIndex = null;
    const status = $("detail-status");
    if (status.textContent === roadRouteFailure) status.hidden = true;
    mapEl.hidden = true;
    // 雨雲レーダーも一緒に片付ける（重ねたまま閉じない）。
    clearDetailRainRadar();
    toggle.setAttribute("aria-label", "地図を見る");
    toggle.setAttribute("aria-expanded", "false");
    return;
  }
  if (!activeBus) return;
  if (mapBusIndex !== activeBus.index) {
    mapBusIndex = activeBus.index;
    routeRequest?.abort();
    const request = new AbortController();
    routeRequest = request;
    const bus = activeBus;
    let loaded;
    try {
      loaded = await loadMap(bus, request);
    } catch {
      loaded = false;
    }
    if (!isCurrentMapRequest(bus, request)) return;
    const status = $("detail-status");
    const failure = "地図を読み込めませんでした。";
    if (!loaded) {
      mapBusIndex = null;
      mapEl.hidden = true;
      status.textContent = failure;
      status.hidden = false;
      return;
    }
    if (status.textContent === failure) status.hidden = true;
  }
  mapEl.hidden = false;
  // 雨雲ボタンを出す（各地図を開く側で揃える）。
  $("map-radar-ui").hidden = false;
  toggle.setAttribute("aria-label", "地図を隠す");
  toggle.setAttribute("aria-expanded", "true");
  if (map) { map.invalidateSize(); updateDetails(); }
});

