"use strict";
function distanceMeters(lat, lon, stop) {
  const rad = Math.PI / 180;
  const distance = Math.sin((stop.lat - lat) * rad / 2) ** 2 +
    Math.cos(lat * rad) * Math.cos(stop.lat * rad) * Math.sin((stop.lon - lon) * rad / 2) ** 2;
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(distance)));
}

function nearestMapPickStop(stops, lat, lon) {
  let nearest = null;
  for (const stop of stops) {
    if (!Number.isFinite(stop.lat) || !Number.isFinite(stop.lon)) continue;
    const distance = distanceMeters(lat, lon, stop);
    if (!nearest || distance < nearest.distance) nearest = { stop, distance };
  }
  return nearest;
}

// 地図ピッカーで出す近くの施設。ピンの位置から半径 300m 以内・近い順に
// 最大6件だけ（全部出すと画面がごちゃごちゃするため）。施設が無い場所
// では空を返し、ピッカーには何も出ない。
const mapPickFacilityRadius = 300;
const mapPickFacilityLimit = 6;

function nearbyMapPickFacilities(entries, lat, lon) {
  const found = [];
  for (const entry of entries ?? []) {
    if (!entry || !Number.isFinite(entry.lat) || !Number.isFinite(entry.lon)) continue;
    const distance = distanceMeters(lat, lon, entry);
    if (distance <= mapPickFacilityRadius) found.push({ entry, distance });
  }
  found.sort((a, b) => a.distance - b.distance);
  return found.slice(0, mapPickFacilityLimit);
}

// 徒歩の目安（分）。アプリ全体の流儀で、直線距離 ÷ 80m/分・切り上げ・
// 最小1分。地図ピッカーの歩く線のチップで使う。
function mapPickWalkMinutes(distance) {
  return Math.max(1, Math.ceil(distance / 80));
}

// 「お気に入りの場所」: 行き先として選んだ施設・地名を ☆ で登録し、
// 行き先から探すの先頭に小さく並べる。押すとその場所を選び直した
// 状態（近くのバス停と行き方）になる。保存はバス停のお気に入りと
// 同じ流儀で localStorage。登録が無い時は一切出さない。
const placeFavKey = "kumamoto-bus-place-favs";
let placeFavorites = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(placeFavKey));
    return Array.isArray(saved) ? saved.filter(e => e && typeof e.name === "string"
      && Number.isFinite(e.lat) && Number.isFinite(e.lon)) : [];
  } catch { return []; }
})();

function savePlaceFavorites() {
  try { localStorage.setItem(placeFavKey, JSON.stringify(placeFavorites)); } catch {}
}

function placeFavoriteEntry(place) {
  const lat = Number(place.lat);
  const lon = Number(place.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { name: placeLabelOf(place), lat, lon };
}

// 同じ場所の判定：名前が同じで、座標が 100m 以内なら同一とみなす
// （検索経路によって座標が少しずれるため）。
function samePlaceFavorite(a, b) {
  return a.name === b.name && distanceMeters(a.lat, a.lon, b) < 100;
}

function isPlaceFavorite(place) {
  const entry = placeFavoriteEntry(place);
  return entry !== null && placeFavorites.some(other => samePlaceFavorite(other, entry));
}

function togglePlaceFavorite(place) {
  const entry = placeFavoriteEntry(place);
  if (!entry || !entry.name) return;
  if (placeFavorites.some(other => samePlaceFavorite(other, entry))) {
    placeFavorites = placeFavorites.filter(other => !samePlaceFavorite(other, entry));
  } else {
    placeFavorites = [entry, ...placeFavorites].slice(0, 10);
  }
  savePlaceFavorites();
  renderPlaceFavorites();
  updatePlaceFavoriteToggle();
}

function renderPlaceFavorites() {
  const box = $("place-favs");
  if (!box) return;
  box.replaceChildren();
  box.hidden = !placeFavorites.length;
  if (!placeFavorites.length) return;
  box.append(element("span", "お気に入りの場所", "place-favs-label"));
  for (const entry of placeFavorites) {
    const chip = button(entry.name, () => {
      if (!data) return;
      $("place-query").value = entry.name;
      showNearby({ name: entry.name, display_name: entry.name, lat: entry.lat, lon: entry.lon });
    });
    chip.classList.add("chip", "place-fav-chip");
    box.append(chip);
  }
}

// 場所を選んだ時だけ、候補リストの直下に「場所名＋☆＋地図ピン」の
// 塊を出す。どの場所への操作かを行ごとひも付けるため、塊の先頭に
// 選んだ場所の名前を置く。選んでいない間は塊ごと出さない。
function updatePlaceFavoriteToggle() {
  const box = $("place-actions");
  const place = routeDestination?.place;
  if (!place) {
    if (box) box.hidden = true;
    return;
  }
  box.hidden = false;
  $("place-actions-name").textContent = placeLabelOf(place);
  const saved = isPlaceFavorite(place);
  const toggle = $("place-fav-toggle");
  toggle.textContent = saved ? "★" : "☆";
  toggle.setAttribute("aria-pressed", saved ? "true" : "false");
  toggle.setAttribute("aria-label", saved
    ? "この場所をお気に入りから外す"
    : "この場所をお気に入りに登録");
}

$("place-fav-toggle")?.addEventListener("click", () => {
  const place = routeDestination?.place;
  if (place) togglePlaceFavorite(place);
});

function showNearby(place) {
  // 行き先が確定した時点で、待機中の検索（声で行き方など）は打ち切る
  // （監査ラウンド7・A3。後から古い検索結果が行き先を上書きしない）。
  placeRequest?.abort();
  // 行き先が決まったら当番医ブロックは隠す。ブロックは病院カテゴリを
  // 見ている間だけのもので、候補一覧（#places）の外の別要素にあるため
  // 候補を消す処理では消えない。地図ピッカーの確定はカテゴリチップ・
  // 検索・リセットのどれでもないので、入口ごとに隠すのではなく、全入口
  // が通るここで揃えて隠す（2026-12-06 実機報告：地図で選んだ後に
  // 当番医が出たまま）。取得の途中だった場合は上の打ち切りで
  // showDutyBlock 側が表示に戻らないことも確認済み。
  hideDutyBlock();
  // 場所が選び直されたら、前回の候補の選択中マークは落とす。候補ボタン
  // から選んだ時は、呼び出し側が showNearby の後に自分のマークを付け
  // 直すので、常に選択中は1つだけになる。お気に入りチップ等の別経路
  // で場所が変わった時も、古い候補にマークが残らない。
  for (const marked of $("places")?.querySelectorAll("button.is-selected") ?? []) {
    marked.classList.remove("is-selected");
    marked.setAttribute("aria-pressed", "false");
  }
  const nearest = data.stops.filter(stop => Number.isFinite(stop.lat) && Number.isFinite(stop.lon))
    .map(stop => ({ stop, distance: distanceMeters(Number(place.lat), Number(place.lon), stop) }))
    .sort((a, b) => a.distance - b.distance);
  const seenNames = new Set();
  const destinations = nearest.filter(({ stop }) => {
    if (seenNames.has(stop.name)) return false;
    seenNames.add(stop.name);
    return true;
  }).slice(0, 5);
  const ids = new Set(destinations.flatMap(({ stop }) => stopsByName.get(stop.name) ?? [stop.id]));
  // 徒歩圏の候補：提示した最寄り候補で見つからない時に使う予備の到着側
  // バス停群（場所から500m以内、同名は最寄りの距離）。幹線のバス停が
  // 少し離れた場所にあるケース（例：大津町役場→大津駅前）を拾うため。
  const walkByName = new Map();
  for (const { stop, distance } of nearest) {
    if (distance > 500) break;
    if (!walkByName.has(stop.name)) walkByName.set(stop.name, distance);
    if (walkByName.size >= 12) break;
  }
  const wideIds = new Set([...walkByName.keys()]
    .flatMap(name => stopsByName.get(name) ?? []));
  const list = $("nearby");
  list.replaceChildren();
  $("place-status").hidden = false;
  $("place-status").textContent = `${placeLabelOf(place)} 周辺のバス停。距離と徒歩時間は直線距離からの目安です。`;
  $("nearby-heading").hidden = false;
  destinations.forEach(({ stop, distance }, index) => {
    const item = button(`${stop.name} — 約${Math.round(distance)}m・徒歩 約${Math.max(1, Math.ceil(distance / 80))}分`,
      () => selectStop({ stopName: stop.name }));
    if (index === 0) item.prepend(element("span", "最寄り", "near-badge"));
    listItem(list, item);
  });
  routeDestination = {
    place,
    ids,
    wideIds,
    walkByName,
    stops: destinations,
  };
  routeOrigin = null;
  // 出発地パネルを出す。初期値は現在地（GPS の最寄りバス停）。
  $("route-panel").hidden = false;
  $("route-origin-form").hidden = true;
  $("route-origin-results").replaceChildren();
  $("route-origin-status").hidden = true;
  const selectedButton = $("route-origin-selected");
  const selectedName = selection
    ? stopsById.get(selection.stopId)?.name
      ?? (selection.stopName && selection.stopName !== "現在地付近のバス停" ? selection.stopName : undefined)
    : undefined;
  if (selectedName) {
    selectedButton.hidden = false;
    selectedButton.textContent = `いま見ている「${selectedName}」から出発`;
    selectedButton.onclick = () => setRouteOrigin({ name: selectedName, note: "いま見ているバス停" });
  } else {
    selectedButton.hidden = true;
    selectedButton.onclick = null;
  }
  $("route-origin-label").textContent = "出発地を探しています…";
  $("route-results").replaceChildren(
    element("p", "出発地が決まると、ここに行き方が出ます。", "muted"));
  setRouteOriginFromGeo();
  updatePlaceFavoriteToggle();
}

// 行き先の場所そのものを見る地図ポップアップ。詳細画面の地図（#map）
// とは別インスタンスで、タイルはそちらと同じ OSM 標準に揃える。
// 初期化は初めて開く時まで遅らせる（隠れた要素で作ると表示が崩れる）。
let placeMap, placeMapLayer;
let activeMapPick;
const mapPickName = "地図で選んだ場所";

function placeMapTileLayer() {
  return L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
  });
}

async function openMapPick(trigger, previous) {
  const modal = $("place-map-modal");
  const bar = $("place-map-pick-bar");
  if (!bar || !modal.hidden) return;
  const status = $("place-map-status");
  const nearestLabel = $("place-map-nearest");
  const confirm = $("place-map-confirm");
  const close = $("place-map-close");
  $("place-map-title").textContent = "行き先を地図で選ぶ";
  status.hidden = true;
  status.textContent = "";
  nearestLabel.textContent = "地図を読み込んでいます…";
  nearestLabel.title = nearestLabel.textContent;
  confirm.disabled = true;
  bar.hidden = false;
  close.textContent = "やめる";
  modal.hidden = false;
  document.body.style.overflow = "hidden";
  close.focus();

  const pick = { trigger };
  activeMapPick = pick;
  const ready = await ensureLeaflet();
  if (activeMapPick !== pick) return;
  if (!ready) {
    nearestLabel.textContent = "地図を読み込めませんでした。";
    nearestLabel.title = nearestLabel.textContent;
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
  const initial = previous ? [Number(previous.lat), Number(previous.lon)] : [32.8032, 130.7058];
  const marker = L.marker(initial, {
    draggable: true,
    title: mapPickName,
    icon: L.divIcon({
      className: "",
      html: '<svg width="30" height="40" viewBox="0 0 34 44" aria-hidden="true"><path d="M17 1a16 16 0 0 0-16 16c0 11.5 16 26 16 26s16-14.5 16-26A16 16 0 0 0 17 1z" fill="var(--accent)" stroke="#26251f" stroke-width="1.5"/><circle cx="17" cy="16.5" r="6.5" fill="#26251f"/></svg>',
      iconSize: [30, 40],
      iconAnchor: [15, 39],
    }),
  }).addTo(group);

  placeMap.invalidateSize({ pan: false });
  if (previous) placeMap.setView(initial, 16);
  else placeMap.fitBounds([[32.789, 130.688], [32.805, 130.707]], { padding: [20, 24], maxZoom: 16 });
  placeMapLayer = group.addTo(placeMap);

  // 近くの施設ピン。poi.json の全カテゴリから、ピンの 300m 以内・
  // 近い順に最大6件だけを小さく出す（バス停ピンより控えめな見た目）。
  // タップするとその施設を行き先として選んだ状態になる。施設データが
  // 読めない・近くに施設が無い時は今までどおり何も出ない。
  const facilityGroup = L.layerGroup().addTo(group);
  let facilityEntries = null;
  let facilitySignature = "";
  let pickedFacility = null;
  let facilityTapAt = 0;
  const updateFacilities = () => {
    if (!facilityEntries) return;
    const { lat, lng } = marker.getLatLng();
    const found = nearbyMapPickFacilities(facilityEntries, lat, lng);
    const signature = found.map(({ entry }) => `${entry.name}:${entry.lat}:${entry.lon}`).join("|");
    if (signature === facilitySignature) return;
    facilitySignature = signature;
    facilityGroup.clearLayers();
    for (const { entry } of found) {
      // 地図上のラベルは短く（名前＋店舗名まで）。最寄りバス停の補足は
      // 一覧表示用の流儀で、地図では位置そのものが目印になるため付けない。
      const label = entry.branch ? `${entry.name} ${entry.branch}` : entry.name;
      L.marker([entry.lat, entry.lon], {
        title: label,
        icon: L.divIcon({
          className: "",
          html: '<div class="map-poi-pin"></div>',
          iconSize: [13, 13],
          iconAnchor: [6.5, 6.5],
        }),
      }).addTo(facilityGroup).bindTooltip(element("span", label), {
        permanent: true, direction: "top", offset: [0, -8], className: "map-poi-label",
      }).on("click", () => {
        // 施設タップが地図クリック（ピン移動）として届く場合に備え、
        // 直後の movePin を1回だけ見送るための時刻印。
        facilityTapAt = performance.now();
        markChanged();
        pickedFacility = { name: entry.name, label, lat: entry.lat, lon: entry.lon };
        marker.setLatLng([entry.lat, entry.lon]);
      });
    }
  };
  void loadPoiData().then(poiData => {
    if (activeMapPick !== pick) return;
    facilityEntries = poiIndexFor(poiData);
    updateFacilities();
  }).catch(() => {});

  // ピン（または選んだ施設）から最寄りのバス停までの歩く線。行き方
  // 案内の地図と同じ OSRM 徒歩ルート（resolveWalkLatLngs）で引き、
  // 取れるまでは直線の破線を出し、取れなければ破線のまま＋その旨を
  // 出す（行き方案内と同じ扱い）。線は1本だけ。色は濃いオレンジ
  // （#cf3a00）＋白の縁取りで、行き方案内の徒歩線と揃える。線は
  // ラベル類より上の pane に描く（バス停が近い場面で、線が施設
  // ラベルの下に隠れないため。プレビューで確認済みの見せ方）。
  if (!placeMap.getPane("mapWalkPane")) {
    placeMap.createPane("mapWalkPane");
    placeMap.getPane("mapWalkPane").style.zIndex = 660;
  }
  const walkGroup = L.layerGroup().addTo(group);
  let walkCasing = null;
  let walkLine = null;
  let walkStopMarker = null;
  let walkKey = "";
  let walkTimer = null;
  let walkNotice = false;
  const setWalkNotice = shown => {
    if (walkNotice === shown) return;
    walkNotice = shown;
    status.hidden = !shown;
    status.textContent = shown ? "徒歩の道なりを取得できないため、直線で表示しています。" : "";
  };
  const drawWalkLine = (latlngs, road) => {
    // 実線側は dashArray: null を明示する（setStyle は前の値を引き
    // 継ぐため、破線→実線の差し替えで破線が残ってしまう）。
    const options = road
      ? { pane: "mapWalkPane", color: "#cf3a00", weight: 4, opacity: 0.95, dashArray: null }
      : { pane: "mapWalkPane", color: "#cf3a00", weight: 4, opacity: 0.9, dashArray: "6 8" };
    if (!walkLine) {
      walkCasing = L.polyline(latlngs,
        { pane: "mapWalkPane", color: "#ffffff", weight: 7, opacity: 0.85 }).addTo(walkGroup);
      walkLine = L.polyline(latlngs, options).addTo(walkGroup);
    } else {
      walkCasing.setLatLngs(latlngs);
      walkLine.setLatLngs(latlngs);
      walkLine.setStyle(options);
    }
  };
  const updateWalk = (nearest, lat, lng) => {
    if (!nearest) {
      if (walkTimer) { clearTimeout(walkTimer); walkTimer = null; }
      walkGroup.clearLayers();
      walkCasing = null;
      walkLine = null;
      walkStopMarker = null;
      walkKey = "";
      setWalkNotice(false);
      return;
    }
    const from = [lat, lng];
    const to = [nearest.stop.lat, nearest.stop.lon];
    // 終点のバス停ピンと、線の終点の下に出す「徒歩 約○分」のチップ。
    // 施設ラベルは施設ピンの上に出るため、チップはバス停の下に置き、
    // 重なった時も徒歩の目印が読めるよう手前に出す。
    if (!walkStopMarker) {
      walkStopMarker = L.marker(to, { icon: stopPinIcon(""), interactive: false })
        .addTo(walkGroup)
        .bindTooltip("", { permanent: true, direction: "bottom", offset: [0, 10], opacity: 1, className: "map-walk-label" });
    } else {
      walkStopMarker.setLatLng(to);
    }
    const chip = `${WALK_ICON_SVG}徒歩 約${mapPickWalkMinutes(nearest.distance)}分`;
    if (walkStopMarker.getTooltip()?.getContent() !== chip) {
      walkStopMarker.setTooltipContent(chip);
    }
    walkStopMarker.getTooltip()?.bringToFront();
    const key = `${lat}:${lng}:${nearest.stop.lat}:${nearest.stop.lon}`;
    if (key === walkKey) return;
    walkKey = key;
    drawWalkLine([from, to], false);
    if (walkTimer) clearTimeout(walkTimer);
    walkTimer = setTimeout(() => {
      walkTimer = null;
      void resolveWalkLatLngs({ from, to }).then(resolved => {
        // ピッカーが閉じた・ピンがさらに動いた後の応答は捨てる。
        if (!resolved || activeMapPick !== pick || walkKey !== key) return;
        if (resolved.road) {
          drawWalkLine(resolved.latlngs, true);
          setWalkNotice(false);
        } else {
          setWalkNotice(true);
        }
      });
    }, 350);
  };

  const updateNearest = () => {
    const { lat, lng } = marker.getLatLng();
    const nearest = nearestMapPickStop(data?.stops ?? [], lat, lng);
    // 施設ピンで選んだ時は、ピンの位置がその施設と一致している間だけ
    // 施設を行き先にする。ピンを動かせば通常の「地図で選んだ場所」に戻る。
    const facility = pickedFacility && pickedFacility.lat === lat && pickedFacility.lon === lng
      ? pickedFacility : null;
    const label = !nearest
      ? "バス停の位置情報を利用できません。"
      : facility
        ? `「${facility.label}」を選んでいます。最寄りのバス停：${nearest.stop.name}（約${Math.round(nearest.distance)}m）`
        : `最寄りのバス停：${nearest.stop.name}（約${Math.round(nearest.distance)}m）`;
    // 表示は CSS で1行に省略されるため、全文は title にも入れておく。
    if (nearestLabel.textContent !== label) {
      nearestLabel.textContent = label;
      nearestLabel.title = label;
    }
    confirm.disabled = !nearest;
    pick.place = !nearest ? null
      : facility ? { name: facility.name, label: facility.label, lat, lon: lng }
        : { name: mapPickName, lat, lon: lng };
    updateFacilities();
    updateWalk(nearest, lat, lng);
  };
  let mapChanged = false;
  const markChanged = () => { mapChanged = true; };
  const movePin = event => {
    if (performance.now() - facilityTapAt < 50) return;
    markChanged();
    pickedFacility = null;
    marker.setLatLng(event.latlng);
  };
  marker.on("dragstart", () => { markChanged(); pickedFacility = null; }).on("move", updateNearest);
  placeMap.on("click", movePin).on("movestart", markChanged);
  pick.cleanup = () => {
    if (walkTimer) { clearTimeout(walkTimer); walkTimer = null; }
    placeMap.off("click", movePin).off("movestart", markChanged);
    group.remove();
  };
  updateNearest();
  // 起動時に読み込みが始まっている場合は、その座標が入った後に表示を更新する。
  void geoPromise?.then(() => {
    if (activeMapPick === pick) updateNearest();
  });
  void currentPosition().then(position => {
    if (!position || activeMapPick !== pick) return;
    const { lat, lon } = position;
    L.marker([lat, lon], { icon: mePinIcon(), interactive: false, keyboard: false }).addTo(group);
    if (previous || mapChanged) return;
    placeMap.setView([lat, lon], 16);
    marker.setLatLng([lat - Math.sign(lat || 1) * 0.0005, lon]);
  });
}

async function openPlaceMap() {
  const destination = routeDestination;
  if (!destination) return;
  const place = destination.place;
  const lat = Number(place.lat);
  const lon = Number(place.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
  if (place.name === mapPickName) return openMapPick($("place-map-open"), place);
  $("place-map-title").textContent = `${placeLabelOf(place)} の地図`;
  const status = $("place-map-status");
  status.hidden = true;
  status.textContent = "";
  $("place-map-modal").hidden = false;
  document.body.style.overflow = "hidden";
  if (!await ensureLeaflet()) {
    status.hidden = false;
    status.textContent = "地図を読み込めませんでした。";
    return;
  }
  // 読み込み中に閉じられていたら、隠れた要素で地図を作らない。
  if ($("place-map-modal").hidden) return;
  await ensureGeo();
  if ($("place-map-modal").hidden) return;
  if (!placeMap) {
    placeMap = L.map("place-map");
    // 左下の旗＋Leaflet 表記（prefix）は出さない。OSM のクレジットは残す。
    placeMap.attributionControl.setPrefix("");
    placeMapTileLayer().addTo(placeMap);
  }
  placeMapLayer?.remove();
  const group = L.layerGroup();
  const bounds = [[lat, lon]];
  // 行き先：しずくピンの先端を場所の座標に合わせ、上に「行き先」
  // バッジを重ねる（どちらも熊本城ブラック＋金）。
  L.marker([lat, lon], {
    icon: L.divIcon({
      className: "",
      html: '<div class="place-pin-wrap"><span class="place-pin">行き先</span><span class="place-pin-mark"></span></div>',
      iconSize: [40, 54],
      iconAnchor: [20, 54],
    }),
  }).addTo(group).bindTooltip(element("span", placeLabelOf(place)),
    { permanent: true, direction: "bottom", offset: [0, 8], className: "stop-label" });
  // 一覧に出ている最寄りバス停（詳細画面の地図と同じピン＋名前）。
  for (const { stop } of destination.stops ?? []) {
    if (!Number.isFinite(stop.lat) || !Number.isFinite(stop.lon)) continue;
    L.marker([stop.lat, stop.lon], { icon: stopPinIcon("") })
      .addTo(group).bindTooltip(element("span", stop.name),
        { permanent: true, direction: "top", offset: [0, -9], className: "stop-label" });
    bounds.push([stop.lat, stop.lon]);
  }
  // 現在地：分かっていれば重ね、無ければ開いたついでに取りに行く
  // （取れない・許可されない時は静かに何もしない）。
  const addMe = (position) => {
    L.marker([position.lat, position.lon], { icon: mePinIcon() })
      .addTo(group).bindTooltip("現在地", { direction: "top", offset: [0, -10], className: "stop-label" });
    bounds.push([position.lat, position.lon]);
  };
  if (lastPosition && Date.now() - lastPosition.at < 300000) {
    addMe(lastPosition);
  } else {
    void currentPosition().then(position => {
      if (!position || placeMapLayer !== group || $("place-map-modal").hidden) return;
      addMe(position);
      placeMap.fitBounds(L.latLngBounds(bounds), { padding: [35, 35], maxZoom: 16 });
    });
  }
  placeMapLayer = group.addTo(placeMap);
  placeMap.invalidateSize();
  placeMap.fitBounds(L.latLngBounds(bounds), { padding: [35, 35], maxZoom: 16 });
}

// 当番医を地図で見る（カードの地図バッチから1施設ずつ開く）。
// 場所の地図と同じモーダル・同じ地図インスタンスを使い回し、
// レイヤーだけ差し替える（新しい地図実装は作らない）。ピンは
// 白地に赤十字（当番医と一目で分かる形）。
// ピンを押すと施設名と科目・時間がポップアップで出て、「行き方を
// 見る」で地図を閉じ、その施設を選んだ状態（showNearby）へ進む。
// 現在地も場所の地図と同じ流儀で重ねる。
function dutyPinIcon() {
  return pinIcon("map-pin-duty", 23);
}

async function openDutyMap(mapItems) {
  const targets = (mapItems ?? []).filter(({ place }) =>
    place && Number.isFinite(place.lat) && Number.isFinite(place.lon));
  if (!targets.length) return;
  $("place-map-title").textContent = "当番医の地図";
  const status = $("place-map-status");
  status.hidden = true;
  status.textContent = "";
  $("place-map-modal").hidden = false;
  document.body.style.overflow = "hidden";
  if (!await ensureLeaflet()) {
    status.hidden = false;
    status.textContent = "地図を読み込めませんでした。";
    return;
  }
  // 読み込み中に閉じられていたら、隠れた要素で地図を作らない。
  if ($("place-map-modal").hidden) return;
  if (!placeMap) {
    placeMap = L.map("place-map");
    // 左下の旗＋Leaflet 表記（prefix）は出さない。OSM のクレジットは残す。
    placeMap.attributionControl.setPrefix("");
    placeMapTileLayer().addTo(placeMap);
  }
  placeMapLayer?.remove();
  const group = L.layerGroup();
  const bounds = [];
  for (const { entry, place } of targets) {
    const popup = element("div", undefined, "duty-popup");
    popup.append(
      element("p", entry.name, "duty-popup-name"),
      element("p", `${entry.subject}・${entry.hours}`, "duty-popup-sub"),
    );
    const go = button("行き方を見る", () => {
      closePlaceMap();
      showNearby({
        name: entry.name, label: entry.name, display_name: entry.name,
        lat: place.lat, lon: place.lon,
      });
    });
    go.classList.add("duty-popup-go");
    popup.append(go);
    L.marker([place.lat, place.lon], { icon: dutyPinIcon() })
      .addTo(group).bindPopup(popup);
    bounds.push([place.lat, place.lon]);
  }
  // 現在地：分かっていれば重ね、無ければ開いたついでに取りに行く
  // （取れない・許可されない時は静かに何もしない）。
  const addMe = (position) => {
    L.marker([position.lat, position.lon], { icon: mePinIcon() })
      .addTo(group).bindTooltip("現在地", { direction: "top", offset: [0, -10], className: "stop-label" });
    bounds.push([position.lat, position.lon]);
  };
  if (lastPosition && Date.now() - lastPosition.at < 300000) {
    addMe(lastPosition);
  } else {
    void currentPosition().then(position => {
      if (!position || placeMapLayer !== group || $("place-map-modal").hidden) return;
      addMe(position);
      placeMap.fitBounds(L.latLngBounds(bounds), { padding: [35, 35], maxZoom: 16 });
    });
  }
  placeMapLayer = group.addTo(placeMap);
  placeMap.invalidateSize();
  placeMap.fitBounds(L.latLngBounds(bounds), { padding: [35, 35], maxZoom: 16 });
}

function closePlaceMap() {
  $("place-map-modal").hidden = true;
  document.body.style.overflow = "";
  const pick = activeMapPick;
  if (!pick) return;
  activeMapPick = null;
  pick.cleanup?.();
  $("place-map-pick-bar").hidden = true;
  $("place-map-close").textContent = "閉じる";
  pick.trigger.focus();
}

$("place-map-pick")?.addEventListener("click", event => {
  void openMapPick(event.currentTarget);
});
$("place-map-confirm")?.addEventListener("click", () => {
  const place = activeMapPick?.place;
  if (!place) return;
  closePlaceMap();
  showNearby(place);
});
$("place-map-open").addEventListener("click", openPlaceMap);
$("place-map-close").addEventListener("click", closePlaceMap);
$("place-map-modal").addEventListener("click", event => {
  if (event.target === event.currentTarget) closePlaceMap();
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !$("place-map-modal").hidden) closePlaceMap();
});

