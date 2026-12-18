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

function nearestMapPickFacility(entries, lat, lon, radius) {
  let nearest = null;
  let bestDistance = Infinity;
  for (const entry of entries || []) {
    if (!entry || !Number.isFinite(entry.lat) || !Number.isFinite(entry.lon)) continue;
    const distance = distanceMeters(lat, lon, entry);
    if (distance <= radius && distance < bestDistance) {
      nearest = entry;
      bestDistance = distance;
    }
  }
  return nearest;
}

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

// 密集タップの補助：タップした施設の近く（半径 80m 以内）に他の施設も
// ある場所では、ピンとラベルが重なって狙い撃ちが難しいため、一覧から
// 名前で選ばせる。ここが2件以上返した時だけシートを出し、1件だけの
// 場所は従来どおりタップで即選びにする。
const mapPickClusterRadius = 80;

function clusteredMapPickFacilities(entries, lat, lon) {
  const found = [];
  for (const entry of entries ?? []) {
    if (!entry || !Number.isFinite(entry.lat) || !Number.isFinite(entry.lon)) continue;
    const distance = distanceMeters(lat, lon, entry);
    if (distance <= mapPickClusterRadius) found.push({ entry, distance });
  }
  found.sort((a, b) => a.distance - b.distance);
  return found.slice(0, mapPickFacilityLimit);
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
  const entry = { name: placeLabelOf(place), lat, lon };
  if (place.mapPick) entry.mapPick = true;
  if (place.publicFacility === true) entry.publicFacility = true;
  return entry;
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
  const emptyStatus = $("bottom-favorites-status");
  if (emptyStatus) emptyStatus.hidden = !box.hidden;
  if (!placeFavorites.length) return;
  box.append(element("span", "お気に入りの場所", "place-favs-label"));
  for (const entry of placeFavorites) {
    const chip = button(entry.name, () => {
      if (!data) return;
      const fromFavoritesView = showHomeView();
      if (fromFavoritesView) selectBottomTab($("bottom-home"));
      $("place-query").value = entry.name;
      const place = { name: entry.name, display_name: entry.name, lat: entry.lat, lon: entry.lon,
        ...(entry.mapPick ? { mapPick: true } : {}) };
      if (entry.publicFacility === true) {
        place.publicFacility = true;
        showNearby(place, { publicFacility: true });
      } else showNearby(place);
      if (fromFavoritesView) $("route-panel").scrollIntoView({ block: "start" });
    });
    chip.classList.add("chip", "place-fav-chip");
    box.append(chip);
  }
}

// 場所を選んだ時だけ、①のまとまりの中に行き先カード（行き先ラベル
// ＋場所名＋☆＋地図ピン）を出す。行き先は画面で一番大事な要素なので
// カードで一番強く見せ、☆と地図はカード右にそろえる。選んでいない
// 間はカードごと出さない。
function updatePlaceFavoriteToggle() {
  const box = $("place-actions");
  const place = routeDestination?.place;
  if (!place) {
    if (box) box.hidden = true;
    return;
  }
  box.hidden = false;
  // 名前と「（○○近く）」の補足を分けて出す。1つに繋げると長い
  // 名前が括弧の途中で折れて読みにくい（実機報告 2026-12-12）。
  const parts = placeLabelParts(place);
  $("place-actions-name").textContent = parts.main;
  const near = $("place-actions-near");
  near.textContent = parts.near;
  near.hidden = !parts.near;
  const toggle = $("place-fav-toggle");
  const map = $("place-map-open");
  toggle.hidden = !!routeDestination.privateHome;
  if (map) map.hidden = toggle.hidden;
  if (toggle.hidden) return;
  const saved = isPlaceFavorite(place);
  toggle.textContent = saved ? "★" : "☆";
  toggle.setAttribute("aria-pressed", saved ? "true" : "false");
  toggle.setAttribute("aria-label", saved
    ? "この場所をお気に入りから外す"
    : "この場所をお気に入りに登録");
}

$("place-fav-toggle")?.addEventListener("click", () => {
  const place = routeDestination?.place;
  if (place && !routeDestination.privateHome) togglePlaceFavorite(place);
});

function showNearby(place, { fromMapPick = false, privateHome = false, publicFacility = false } = {}) {
  if (publicFacility === true) place = { ...place, publicFacility: true };
  if (privateHome) place = { ...place, name: place.label };
  // 行き先が確定した時点で、待機中の検索（声で行き方など）は打ち切る
  // （監査ラウンド7・A3。後から古い検索結果が行き先を上書きしない）。
  placeRequest?.abort();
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
  // 行き先の名前は①の行き先カード（名前＋「への行き方です」）が担う。
  // 地図ピッカーからの確定は、ピンの周辺のバス停一覧（そのバス停を
  // 起点にした表示）ではなく、現在地から出発してピンの近くのバス停
  // で降りる行き方案内を主役にする（本人の指摘 2026-12-06）。一覧は
  // 出さず、下の行き方パネルだけを出す。出発地はこの後の
  // setRouteOriginFromGeo が現在地で決め、取れない時は通常の起点
  // 選び（バス停名で選ぶ）に落ちる。この時は状態文を重ねず隠す。
  // 通常の選択では、状態文は周辺バス停一覧の注記だけにする。
  const status = $("place-status");
  if (fromMapPick) {
    status.hidden = true;
    status.textContent = "";
    clearStatusError(status);
  } else {
    status.hidden = false;
    clearStatusError(status);
    status.textContent = "距離と徒歩時間は直線距離からの目安です。";
  }
  $("nearby-heading").hidden = fromMapPick;
  if (!fromMapPick) {
    destinations.forEach(({ stop, distance }, index) => {
      const item = button(`${stop.name} — 約${Math.round(distance)}m・徒歩 約${Math.max(1, Math.ceil(distance / 80))}分`,
        () => selectStop({ stopName: stop.name }));
      if (index === 0) item.prepend(element("span", "最寄り", "near-badge"));
      listItem(list, item);
    });
  }
  routeDestination = {
    place,
    privateHome,
    publicFacility,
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
let placeMapRequest = 0;

function openPlaceMapModal() {
  $("place-map-modal").hidden = false;
  lockBodyScroll();
  // 雨雲レーダーは前の地図で重ねたままにしない（開く側で出し直す）。
  hideRainRadarUi();
  // 冠水の洪水タイルと地図下の付け足し（凡例・一覧）も前の地図の
  // ままにしない（開く側で出し直す）。
  removeKansuiTileLayers();
  const extra = $("place-map-extra");
  if (extra) {
    extra.hidden = true;
    extra.replaceChildren();
  }
  return ++placeMapRequest;
}
const mapPickName = "地図で選んだ場所";

function placeMapTileLayer() {
  return L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
  });
}

// 共有モーダルの地図インスタンスは初回だけ作る。開く側ごとに
// 初期化を書くと流儀がずれていくため、ここに寄せる。
function ensurePlaceMap() {
  if (placeMap) return;
  placeMap = L.map("place-map");
  // 左下の旗＋Leaflet 表記（prefix）は出さない。OSM のクレジットは残す。
  placeMap.attributionControl.setPrefix("");
  placeMapTileLayer().addTo(placeMap);
}

// build-poi.py の EXTRA_PLACES に収録した麦わらの一味像と同期。
const pirateStatueNames = new Set([
  "ルフィ像", "サンジ像", "ゾロ像", "ウソップ像", "チョッパー像",
  "ブルック像", "フランキー像", "ナミ像", "ロビン像", "ジンベエ像",
]);

async function openMapPick(trigger, previous, onPick) {
  const modal = $("place-map-modal");
  const bar = $("place-map-pick-bar");
  if (!bar || !modal.hidden) return;
  const status = $("place-map-status");
  const nearestLabel = $("place-map-nearest");
  const confirm = $("place-map-confirm");
  const close = $("place-map-close");
  $("place-map-title").textContent = onPick ? "自宅を地図で選ぶ" : "行き先を地図で選ぶ";
  if (onPick) {
    modal.classList.add("home-place-map");
    $("home-place-modal").inert = true;
  }
  confirm.textContent = onPick ? "ここを自宅にする" : "ここを行き先にする";
  status.hidden = !!onPick;
  status.textContent = onPick ? "" : "降りてからの図は、施設のピンを選んで徒歩区間があるときに見られます。地図を直接タップした場所では出ません。";
  nearestLabel.textContent = "地図を読み込んでいます…";
  nearestLabel.title = nearestLabel.textContent;
  confirm.disabled = true;
  bar.hidden = false;
  close.textContent = "やめる";
  const request = openPlaceMapModal();
  close.focus();

  const pick = { trigger, onPick };
  activeMapPick = pick;
  const ready = await ensureLeaflet();
  if (request !== placeMapRequest) return;
  if (!ready) {
    nearestLabel.textContent = "地図を読み込めませんでした。";
    nearestLabel.title = nearestLabel.textContent;
    return;
  }

  ensurePlaceMap();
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
  // 雨雲ボタンを出す（各地図を開く側で揃える）。
  $("place-map-radar-ui").hidden = false;

  // 近くの施設ピン。poi.json の全カテゴリから、ピンの 300m 以内・
  // 近い順に最大6件だけを小さく出す（バス停ピンより控えめな見た目）。
  // タップするとその施設を行き先として選んだ状態になる。施設データが
  // 読めない・近くに施設が無い時は今までどおり何も出ない。
  const facilityGroup = L.layerGroup().addTo(group);
  let facilityEntries = null;
  let facilitySignature = "";
  let pickedFacility = null;
  let facilityClick;
  // 施設を選んだ時の共通処理（ピンのタップ・密集時の一覧のどちらから
  // でも同じ結果にする）。
  const pickFacility = entry => {
    const label = entry.branch ? `${entry.name} ${entry.branch}` : entry.name;
    pickedFacility = { name: entry.name, label, lat: entry.lat, lon: entry.lon };
    marker.setLatLng([entry.lat, entry.lon]);
  };
  // 密集時の一覧シート（地図下の付け足し置き場に出す）。普段は出さず、
  // 密集したピンのタップでだけ開く。行は名前と距離だけに絞る。
  let clusterSheetOpen = false;
  const closeClusterSheet = () => {
    if (!clusterSheetOpen) return;
    clusterSheetOpen = false;
    const extra = $("place-map-extra");
    extra.hidden = true;
    extra.replaceChildren();
  };
  const showClusterSheet = cluster => {
    const extra = $("place-map-extra");
    extra.replaceChildren();
    const sheet = element("div", undefined, "mappick-sheet");
    const head = element("div", undefined, "mappick-sheet-head");
    head.append(element("p", "この近くの施設", "mappick-sheet-title"));
    const closeButton = element("button", "閉じる", "mappick-sheet-close");
    closeButton.type = "button";
    closeButton.addEventListener("click", closeClusterSheet);
    head.append(closeButton);
    sheet.append(head);
    const list = element("div", undefined, "mappick-sheet-list");
    for (const { entry, distance } of cluster) {
      const label = entry.branch ? `${entry.name} ${entry.branch}` : entry.name;
      const row = element("button", undefined, "mappick-row");
      row.type = "button";
      row.append(
        element("span", label, "mappick-row-name"),
        element("span", `約${Math.round(distance)}m`, "mappick-row-dist"));
      row.addEventListener("click", () => {
        closeClusterSheet();
        markChanged();
        pickFacility(entry);
      });
      list.append(row);
    }
    sheet.append(list);
    extra.append(sheet);
    extra.hidden = false;
    clusterSheetOpen = true;
  };
  const updateFacilities = () => {
    if (!facilityEntries) return;
    const { lat, lng } = marker.getLatLng();
    const found = nearbyMapPickFacilities(facilityEntries, lat, lng);
    const signature = found.map(({ entry }) => `${entry.name}:${entry.lat}:${entry.lon}`).join("|");
    if (signature === facilitySignature) return;
    facilitySignature = signature;
    // ピンの顔ぶれが変わるなら、開いていた一覧は古いので畳む。
    closeClusterSheet();
    facilityGroup.clearLayers();
    for (const { entry } of found) {
      // 地図上のラベルは短く（名前＋店舗名まで）。最寄りバス停の補足は
      // 一覧表示用の流儀で、地図では位置そのものが目印になるため付けない。
      const label = entry.branch ? `${entry.name} ${entry.branch}` : entry.name;
      const isPirateStatue = pirateStatueNames.has(entry.name);
      const pinClass = isPirateStatue ? "map-pin-pirate" : "map-poi-pin";
      const pinSize = isPirateStatue ? 26 : 13;
      L.marker([entry.lat, entry.lon], {
        title: label,
        icon: L.divIcon({
          className: "",
          html: `<div class="${pinClass}"></div>`,
          iconSize: [pinSize, pinSize],
          iconAnchor: [pinSize / 2, pinSize / 2],
        }),
      }).addTo(facilityGroup).bindTooltip(element("span", label), {
        permanent: true, direction: "top", offset: [0, -pinSize / 2 - 1.5], className: "map-poi-label",
      }).on("click", event => {
        // 地図に伝播した同じクリックだけを見送る。
        facilityClick = event.originalEvent;
        markChanged();
        // 近くに他の施設もある密集地では、ピンとラベルが重なって
        // 狙い撃ちが難しいため、一覧から名前で選ばせる。1件だけの
        // 場所は従来どおりタップで即選び。
        const cluster = clusteredMapPickFacilities(facilityEntries, entry.lat, entry.lon);
        if (cluster.length >= 2) {
          showClusterSheet(cluster);
          return;
        }
        closeClusterSheet();
        pickFacility(entry);
      });
    }
  };
  void loadPoiData().then(poiData => {
    if (request !== placeMapRequest) return;
    facilityEntries = poiIndexFor(poiData);
    if (!dragging) updateFacilities();
  }).catch(() => {});

  let dragging = false;
  const updateNearest = () => {
    if (dragging) return;
    const { lat, lng } = marker.getLatLng();
    const nearest = nearestMapPickStop(data?.stops ?? [], lat, lng);
    // タップや吸着で選んだ施設とピンの位置が一致している間だけ
    // 施設を行き先にする。ピンを動かせば通常の「地図で選んだ場所」に戻る。
    const facility = pickedFacility && pickedFacility.lat === lat && pickedFacility.lon === lng
      ? pickedFacility : null;
    // ピンに一番近いバス停を降車候補として表示する。
    const label = !nearest
      ? onPick ? "地図をタップして場所を選んでください。" : "バス停の位置情報を利用できません。"
      : `降りるバス停（候補）：${nearest.stop.name}`;
    // 表示は CSS で1行に省略されるため、全文は title にも入れておく。
    if (nearestLabel.textContent !== label) {
      nearestLabel.textContent = label;
      nearestLabel.title = label;
    }
    confirm.disabled = !onPick && !nearest;
    pick.place = confirm.disabled ? null
      : facility ? { name: facility.name, label: facility.label, lat, lon: lng }
        : { name: mapPickName, lat, lon: lng, mapPick: true };
    pick.publicFacility = !!facility;
    updateFacilities();
  };
  let mapChanged = false;
  const markChanged = () => { mapChanged = true; };
  const snapToFacility = ({ lat, lng }) => {
    const entry = nearestMapPickFacility(facilityEntries, lat, lng, 50);
    if (!entry) return false;
    pickFacility(entry);
    return true;
  };
  const movePin = event => {
    const fromFacility = facilityClick && event.originalEvent === facilityClick;
    facilityClick = undefined;
    if (fromFacility) return;
    closeClusterSheet();
    markChanged();
    pickedFacility = null;
    if (!snapToFacility(event.latlng)) marker.setLatLng(event.latlng);
  };
  marker.on("dragstart", () => {
    dragging = true;
    confirm.disabled = true;
    closeClusterSheet();
    markChanged();
    pickedFacility = null;
  }).on("move", updateNearest).on("dragend", () => {
    dragging = false;
    if (!snapToFacility(marker.getLatLng())) updateNearest();
  });
  placeMap.on("click", movePin).on("movestart", markChanged);
  // 施設一覧の開閉でも地図の高さが変わるので、Leaflet の表示範囲を更新する。
  const resize = typeof ResizeObserver === "function"
    ? new ResizeObserver(() => placeMap.invalidateSize()) : null;
  resize?.observe($("place-map"));
  pick.cleanup = () => {
    resize?.disconnect();
    placeMap.off("click", movePin).off("movestart", markChanged);
    group.remove();
  };
  updateNearest();
  // 起動時に読み込みが始まっている場合は、その座標が入った後に表示を更新する。
  void ensureGeo()?.then(() => {
    if (request === placeMapRequest) updateNearest();
  });
  void currentPosition().then(position => {
    if (!position || request !== placeMapRequest) return;
    const { lat, lon } = position;
    L.marker([lat, lon], { icon: mePinIcon(), interactive: false, keyboard: false }).addTo(group);
    if (previous || mapChanged) return;
    placeMap.setView([lat, lon], 16);
    marker.setLatLng([lat - Math.sign(lat || 1) * 0.0005, lon]);
  });
}

async function openPlaceMap() {
  const destination = routeDestination;
  if (!destination || destination.privateHome) return;
  const place = destination.place;
  const lat = Number(place.lat);
  const lon = Number(place.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
  if (place.mapPick || place.name === mapPickName) return openMapPick($("place-map-open"), place);
  $("place-map-title").textContent = `${placeLabelOf(place)} の地図`;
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
  ensurePlaceMap();
  placeMapLayer?.remove();
  const group = L.layerGroup();
  const bounds = [[lat, lon]];
  // 行き先の印の上に「行き先」バッジを重ねる。
  const pinClass = pirateStatueNames.has(place.name) ? "place-pin-pirate map-pin-pirate" : "place-pin-mark";
  L.marker([lat, lon], {
    icon: L.divIcon({
      className: "",
      html: `<div class="place-pin-wrap"><span class="place-pin">行き先</span><span class="${pinClass}"></span></div>`,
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
      if (!position || request !== placeMapRequest) return;
      addMe(position);
      placeMap.fitBounds(L.latLngBounds(bounds), { padding: [35, 35], maxZoom: 16 });
    });
  }
  placeMapLayer = group.addTo(placeMap);
  placeMap.invalidateSize();
  placeMap.fitBounds(L.latLngBounds(bounds), { padding: [35, 35], maxZoom: 16 });
  // 雨雲ボタンを出す（各地図を開く側で揃える）。
  $("place-map-radar-ui").hidden = false;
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
  const bounds = [];
  for (const { entry, place } of targets) {
    const popup = element("div", undefined, "duty-popup");
    popup.append(
      element("p", entry.name, "duty-popup-name"),
      element("p", `${entry.subject}・${entry.hours}`, "duty-popup-sub"),
    );
    const go = button("行き方を見る", () => {
      closePlaceMap();
      selectDutyDestination({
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
      if (!position || request !== placeMapRequest) return;
      addMe(position);
      placeMap.fitBounds(L.latLngBounds(bounds), { padding: [35, 35], maxZoom: 16 });
    });
  }
  placeMapLayer = group.addTo(placeMap);
  placeMap.invalidateSize();
  placeMap.fitBounds(L.latLngBounds(bounds), { padding: [35, 35], maxZoom: 16 });
  // 雨雲ボタンを出す（各地図を開く側で揃える）。
  $("place-map-radar-ui").hidden = false;
}

// 避難所を地図で見る（入口の一覧、または各カードの地図バッチ
// から開く。バッチから開いた時はその避難所を中心に出す）。当番医の地図と同じ
// モーダル・同じ地図インスタンスを使い回し、レイヤーだけ差し
// 替える。ピンは緑の丸に白い家形（避難所と一目で分かる形）。
// 開設中の避難所だけを対象に、開始時刻と混雑を
// ポップアップに出す。現在地も当番医の地図と同じ流儀で重ねる。
function shelterPinIcon() {
  return pinIcon("map-pin-shelter", 26);
}

async function openShelterMap(mapItems, focusItem = null) {
  const targets = (mapItems ?? []).filter(item =>
    item && Number.isFinite(item.lat) && Number.isFinite(item.lon));
  if (!targets.length) return;
  // カードの地図バッチから開いた時は、その避難所を中心に出す
  // （ピンは全件のまま、寄せる先だけ変える）。対象が一覧に
  // 無ければ通常の全体表示に倒す。
  const focus = focusItem && targets.some(item =>
    item.name === focusItem.name && item.lat === focusItem.lat && item.lon === focusItem.lon)
    ? focusItem : null;
  $("place-map-title").textContent = "開設中の避難所の地図";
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
  const bounds = [];
  let focusMarker = null;
  for (const item of targets) {
    const popup = element("div", undefined, "duty-popup");
    popup.append(element("p", item.name, "duty-popup-name"));
    const sub = [];
    const started = typeof shelterStartedLabel === "function" ? shelterStartedLabel(item.startedAt) : "";
    if (started) sub.push(`${started}から開設`);
    if (item.crowded) sub.push(`混雑：${item.crowded}`);
    if (sub.length) popup.append(element("p", sub.join("　"), "duty-popup-sub"));
    popup.append(element("p", item.address, "duty-popup-sub"));
    const marker = L.marker([item.lat, item.lon], { icon: shelterPinIcon() })
      .addTo(group).bindPopup(popup);
    if (focus && item.name === focus.name && item.lat === focus.lat && item.lon === focus.lon) {
      focusMarker = marker;
    }
    bounds.push([item.lat, item.lon]);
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
      if (!position || request !== placeMapRequest) return;
      addMe(position);
      // 中心を決めた開き方では、現在地が取れても表示範囲を
      // 動かさない（中心が避難所から外れてしまうため）。
      if (!focus) placeMap.fitBounds(L.latLngBounds(bounds), { padding: [35, 35], maxZoom: 16 });
    });
  }
  placeMapLayer = group.addTo(placeMap);
  placeMap.invalidateSize();
  if (focusMarker) {
    placeMap.setView([focus.lat, focus.lon], 16);
    focusMarker.openPopup();
  } else {
    placeMap.fitBounds(L.latLngBounds(bounds), { padding: [35, 35], maxZoom: 16 });
  }
  // 雨雲ボタンを出す（各地図を開く側で揃える）。
  $("place-map-radar-ui").hidden = false;
}

// 冠水に注意の場所を地図で見る（入口カード・かんたんモードの
// ボタンから開く）。設計書：~/workspace/your_files/busdoko-kansui/
// design.md。地図に出すのはハザードマップポータルの洪水浸水想定
// 区域（想定最大規模）の公式タイルだけ（ピンは置かない、自前の
// 面も道の線も描かない）。タイルは同梱せず実行時に公式URLから
// 読み込む（雨雲レーダーと同じ方式）。冠水想定箇所は地図の下の
// 一覧で名前・住所を出し、行を押すと地図をその場所に寄せる。
// 雨雲レーダーは第1弾では重ねない（場所だけに分ける）。
const kansuiTileUrls = [
  "https://disaportaldata.gsi.go.jp/raster/01_flood_l2_shinsuishin_data/{z}/{x}/{y}.png",
  "https://disaportaldata.gsi.go.jp/raster/01_flood_l2_shinsuishin_pref_data/43/{z}/{x}/{y}.png",
];
// 凡例はハザードマップポータルの洪水（想定最大規模）の色分け
// そのまま（公式の凡例PDFと実タイルの色で照合済み）。
const kansuiLegendItems = [
  ["#F7F5A9", "0.5m未満"],
  ["#FFD8C0", "0.5m〜3.0m"],
  ["#FFB7B7", "3.0m〜5.0m"],
  ["#FF9191", "5.0m〜10.0m"],
  ["#F285C9", "10.0m〜20.0m"],
  ["#DC7ADC", "20.0m以上"],
];
let kansuiTileLayers = [];

function removeKansuiTileLayers() {
  if (typeof placeMap !== "undefined" && placeMap) {
    for (const layer of kansuiTileLayers) placeMap.removeLayer(layer);
  }
  kansuiTileLayers = [];
}

async function openKansuiMap(spots) {
  const targets = (spots ?? []).filter(item =>
    item && Number.isFinite(item.lat) && Number.isFinite(item.lon));
  if (!targets.length) return;
  $("place-map-title").textContent = "冠水に注意の場所";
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
  // ピンは置かないので中身は空のグループ（差し替えの作法だけ揃える）。
  placeMapLayer = L.layerGroup().addTo(placeMap);
  // 洪水浸水想定区域の公式タイル（統合版＋熊本県版）を重ねる。
  // 出典は Leaflet の出典欄にも出す（利用条件の指定どおり）。
  let tilesLoaded = 0;
  let tilesErrored = 0;
  for (const url of kansuiTileUrls) {
    const layer = L.tileLayer(url, {
      maxZoom: 17,
      opacity: 0.8,
      attribution: "出典：ハザードマップポータルサイト",
    });
    layer.on("tileload", () => { tilesLoaded += 1; });
    layer.on("tileerror", () => { tilesErrored += 1; });
    layer.addTo(placeMap);
    kansuiTileLayers.push(layer);
  }
  placeMap.invalidateSize();
  placeMap.fitBounds(
    L.latLngBounds(targets.map(item => [item.lat, item.lon])),
    { padding: [30, 30], maxZoom: 14 });
  // タイルが1枚も読めなかった時だけ、地図だけ出してその旨を
  // 小さく添える（データの無い場所の404は失敗に数えないため、
  // 読めたタイルが1枚でもあれば何も言わない）。
  setTimeout(() => {
    if (request !== placeMapRequest) return;
    if (tilesLoaded === 0 && tilesErrored > 0) {
      status.hidden = false;
      status.textContent = "浸水が想定される区域のデータを読み込めませんでした。地図だけを表示しています。";
    }
  }, 3000);
  // 地図の下に、凡例・注意書き・出典・冠水想定箇所の一覧を常時出す。
  const extra = $("place-map-extra");
  extra.replaceChildren();
  extra.append(element("p",
    "地図の色は、川の氾濫で浸水が想定される区域（想定最大規模）です。アンダーパスの冠水想定箇所とは別の公式データです。",
    "kansui-map-caption"));
  const legend = element("div", undefined, "kansui-legend");
  legend.append(element("p", "想定される浸水の深さ", "kansui-legend-title"));
  const legendRow = element("div", undefined, "kansui-legend-row");
  for (const [color, label] of kansuiLegendItems) {
    const item = element("span", undefined, "kansui-legend-item");
    const swatch = element("span", undefined, "kansui-legend-swatch");
    swatch.style.background = color;
    item.append(swatch, document.createTextNode(label));
    legendRow.append(item);
  }
  legend.append(legendRow);
  extra.append(legend);
  extra.append(element("p",
    "大雨のときに水が溜まりやすい場所（アンダーパスなど）です。いま冠水している、という情報ではありません。",
    "kansui-note-text"));
  extra.append(element("p", "冠水した道・アンダーパスには入らないでください。", "kansui-note-text"));
  extra.append(element("p", "出典（地図）：ハザードマップポータルサイト", "kansui-source"));
  const sorted = [...targets].sort((a, b) =>
    String(a.ward ?? "").localeCompare(String(b.ward ?? ""), "ja")
    || String(a.name ?? "").localeCompare(String(b.name ?? ""), "ja"));
  extra.append(element("p", `冠水想定箇所（熊本市内 ${sorted.length}件）`, "kansui-list-title"));
  const list = element("div", undefined, "kansui-list");
  for (const spot of sorted) {
    const row = element("button", undefined, "kansui-row");
    row.type = "button";
    row.append(
      element("span", spot.name, "kansui-row-name"),
      element("span", spot.address, "kansui-row-address"));
    row.addEventListener("click", () => {
      placeMap.setView([spot.lat, spot.lon], 16);
    });
    list.append(row);
  }
  extra.append(list);
  extra.append(element("p",
    typeof kansuiData !== "undefined" && kansuiData?.source
      ? `出典（冠水想定箇所）：${kansuiData.source}`
      : "出典（冠水想定箇所）：国土交通省九州地方整備局『道路防災情報Webマップ』冠水想定箇所（熊本市内）",
    "kansui-source"));
  extra.hidden = false;
}

function closePlaceMap() {
  ++placeMapRequest;
  const modal = $("place-map-modal");
  modal.hidden = true;
  modal.classList.remove("home-place-map");
  unlockBodyScroll();
  // 雨雲レーダーも一緒に片付ける（重ねたまま閉じない）。
  hideRainRadarUi();
  // 冠水の洪水タイルと地図下の付け足しも一緒に片付ける。
  removeKansuiTileLayers();
  const extra = $("place-map-extra");
  if (extra) {
    extra.hidden = true;
    extra.replaceChildren();
  }
  const pick = activeMapPick;
  if (!pick) return;
  activeMapPick = null;
  pick.cleanup?.();
  if (pick.onPick) {
    $("home-place-modal").inert = false;
  }
  $("place-map-pick-bar").hidden = true;
  $("place-map-close").textContent = "閉じる";
  pick.trigger.focus();
}

$("place-map-pick")?.addEventListener("click", event => {
  void openMapPick(event.currentTarget);
});
$("place-map-confirm")?.addEventListener("click", () => {
  const pick = activeMapPick;
  if (!pick?.place) return;
  closePlaceMap();
  if (pick.onPick) pick.onPick(pick.place);
  else showNearby(pick.place, { fromMapPick: true, publicFacility: pick.publicFacility });
});
$("place-map-open").addEventListener("click", openPlaceMap);
$("place-map-close").addEventListener("click", closePlaceMap);
$("place-map-modal").addEventListener("click", event => {
  if (event.target === event.currentTarget) closePlaceMap();
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !$("place-map-modal").hidden) closePlaceMap();
});

