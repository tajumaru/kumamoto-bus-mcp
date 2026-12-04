"use strict";
// 候補ボタンや説明文に出す短い場所名。Nominatim の display_name 全文
// （〜，町名，区，市，県，郵便番号，日本）は長すぎるため、主文は名前だけ、
// 副文は町名レベルまでに絞る。Overpass 由来の結果は名前しか持たない。
function placeShortLabel(place) {
  const main = (place.name || place.display_name || "").split(",")[0].trim();
  const address = place.address ?? {};
  const sub = [address.suburb, address.neighbourhood, address.quarter, address.city_district]
    .find(value => value && value !== main) ?? "";
  return { main, sub };
}

// 同梱の施設データ（poi.json）を名前で探す。バス停検索と同じ normalize
// で照合するので、ひらがな・カタカナの揺れは吸収される。ヒットが多すぎる
// 汎用語（「熊本」「病院」など）は施設探しではなく地名探しとみなし、
// 名前がちょうど一致するものがある場合だけ返す。それ以外は空を返し、
// 呼び出し側が従来の地名検索に進む。読み込み失敗時も空を返す。
// 「地名 施設名」の形は、施設名だけでも探す（従来のフォールバックと同じ）。
function nearestStopName(lat, lon) {
  if (!data?.stops) return null;
  let best = null;
  let bestDistance = 500;
  for (const stop of data.stops) {
    const d = distanceMeters(lat, lon, stop);
    if (d < bestDistance) { bestDistance = d; best = stop; }
  }
  return best?.name ?? null;
}

function poiLabel(name, branch, lat, lon) {
  if (branch) return `${name} ${branch}`;
  const near = nearestStopName(lat, lon);
  return near ? `${name}（${near}近く）` : name;
}

async function searchPoiPlaces(query) {
  let poiData;
  try { poiData = await loadPoiData(); } catch { return []; }
  const tokens = query.split(/\s+/).filter(Boolean);
  const terms = tokens.length > 1 ? [query, tokens[tokens.length - 1]] : [query];
  for (const term of terms) {
    const needle = normalize(term);
    if (!needle) continue;
    const matches = [];
    const seen = new Set();
    for (const entries of Object.values(poiData)) {
      for (const [name, lat, lon, branch] of entries) {
        const key = `${name}:${lat}:${lon}`;
        if (seen.has(key)) continue;
        const label = branch ? `${name} ${branch}` : name;
        const normalized = normalize(label);
        if (!normalized.includes(needle)) continue;
        seen.add(key);
        const rank = normalized === needle ? 0 : normalized.startsWith(needle) ? 1 : 2;
        matches.push({ name, lat, lon, branch, rank });
      }
    }
    const exact = matches.some(match => match.rank === 0);
    if (!matches.length || (matches.length > 10 && !exact)) continue;
    matches.sort((a, b) => a.rank - b.rank);
    // 表示名（最寄りバス停の補足）は poiLabel が全バス停を走査して
    // 作るため、返す最大10件に絞ってから作る。全エントリ分を作ると
    // 検索のたびに数秒固まる（実測: 約3,200件×全バス停走査）。
    return matches.slice(0, 10).map(({ rank, branch, ...place }) => ({
      ...place,
      matchTier: rank,
      display_name: poiLabel(place.name, branch, place.lat, place.lon),
    }));
  }
  return [];
}

// 行き先検索のバス停候補。同梱のバス停データを名前・読みで探し、
// 場所候補と同じ形 {name, lat, lon, display_name} で返す。地名検索
// （Nominatim / Overpass）は熊本周辺に範囲を絞っているため、博多・
// 大分・延岡など県外のバス停はそちらでは拾えない（範囲の外にある）。
// バス停検索と同じ索引（stopSearch）と段付け（stopMatchTier）を使い、
// 末尾の「駅」を落とした形でも探す（「博多駅」→「博多バスターミナル
// （高速）」のように、駅名とバス停名が少しずれる入力のため。駅は
// 漢字のまま照合されるので、落とす判定は漢字・かなの両方で行う）。
// 強い一致（完全・前方）が1件も無い時は空を返し、従来の地名検索に
// 進ませる。施設の種類の言葉（病院・駅など、カテゴリチップの文言）も
// 対象にしない（種類で探す時はチップと地名検索に任せる）。
async function searchStopPlaces(query) {
  if (!stopSearch?.length) return [];
  const raw = query.trim();
  if (Object.values(poiCategories).some(category => category.label === raw)) return [];
  const bases = [normalize(raw)];
  if (raw.endsWith("駅") && raw.length > 1) bases.push(normalize(raw.slice(0, -1)));
  if (bases[0].endsWith("えき") && bases[0].length > 2) bases.push(bases[0].slice(0, -2));
  const variants = [...new Set(bases.filter(Boolean))];
  if (!variants.length) return [];
  const byName = new Map();
  for (const variant of variants) {
    for (const entry of stopSearch) {
      if (!entry.search.includes(variant)) continue;
      const tier = stopMatchTier(entry, variant);
      const name = entry.stop.name;
      if (!byName.has(name) || tier < byName.get(name).tier) {
        byName.set(name, { stop: entry.stop, tier });
      }
    }
  }
  const matches = [...byName.values()];
  if (!matches.some(match => match.tier <= 1)) return [];
  // 座標は別ファイル（stops-geo.json）から後付けされる。行き先候補は
  // 座標が要るので、ここで読み込みを待つ（取れなければ候補なし）。
  await ensureGeo();
  return matches
    .filter(match => Number.isFinite(match.stop.lat) && Number.isFinite(match.stop.lon))
    .sort((a, b) => a.tier - b.tier)
    .slice(0, 5)
    .map(({ stop, tier }) => ({
      name: stop.name, display_name: stop.name, lat: stop.lat, lon: stop.lon, matchTier: tier,
    }));
}

// 行き先検索の同梱候補は、施設とバス停の両方を探して一致の強さで
// 並べる。以前は施設→バス停の順に「先に見つけた方だけ」を返した
// ため、施設に弱い一致（部分一致）が1件でもあると、バス停名への
// 強い一致（完全・前方）があっても候補に出なかった（例:「すずか
// け台」で保育園だけが出て、バス停の「すずかけ台」が出ない）。
// 段の意味は両検索で揃えてある（0=完全、1=前方、2=部分）。同じ段
// では施設を先にし、従来の出方を崩さない。件数は各検索の上限の
// まま追加で絞らない（従来出ていた候補が並び替えで消えないよう）。
async function searchLocalPlaces(query) {
  // 片方の検索が失敗しても、もう片方の候補は出す（片方の失敗で
  // 同梱候補が全滅し、地名検索にも進めなくなるのを防ぐ）。
  const [poiResults, stopResults] = await Promise.all([
    searchPoiPlaces(query).catch(() => []),
    searchStopPlaces(query).catch(() => []),
  ]);
  const tagged = [
    ...poiResults.map(place => ({ place, tier: place.matchTier ?? 2, kind: 0 })),
    ...stopResults.map(place => ({ place, tier: place.matchTier ?? 2, kind: 1 })),
  ];
  tagged.sort((a, b) => a.tier - b.tier || a.kind - b.kind);
  return tagged.map(entry => entry.place);
}

// 同じ名前で座標がごく近い（100m以内）候補は、同じ施設の重複として
// 1つにまとめる（建物の way と入口の node が別々に返るケースなど）。
function dedupePlaces(places) {
  const kept = [];
  for (const place of places) {
    const main = placeShortLabel(place).main;
    const duplicate = kept.some(other =>
      placeShortLabel(other).main === main &&
      distanceMeters(Number(place.lat), Number(place.lon),
        { lat: Number(other.lat), lon: Number(other.lon) }) < 100);
    if (!duplicate) kept.push(place);
  }
  return kept;
}

// 同じ名前の候補が複数ある時だけ、各候補に判別用の補足を付ける。
// 住所（丁目レベルまで）で区別できればそれを使い、できなければ
// 最寄りのバス停と徒歩の目安にする。名前が1つだけの候補には何も
// 付けない（画面をごちゃごちゃさせない）。
function placeSupplements(places) {
  const groups = new Map();
  for (const place of places) {
    const main = placeShortLabel(place).main;
    if (!groups.has(main)) groups.set(main, []);
    groups.get(main).push(place);
  }
  const supplements = new Map();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const labels = group.map(placeDetailLabel);
    if (labels.every(label => label) && new Set(labels).size === group.length) {
      group.forEach((place, index) => supplements.set(place, labels[index]));
    } else {
      for (const place of group) {
        const label = nearestStopLabel(place);
        if (label) supplements.set(place, label);
      }
    }
  }
  return supplements;
}

// 判別用の住所ラベル。通常の補足より細かく、丁目レベルまで使う
// （例：町名だけでは区別できない同名施設を「向島2丁目」で分ける）。
// Nominatim の住所は地域で形が違うため、具体的なものから順に試す。
function placeDetailLabel(place) {
  const address = place.address ?? {};
  const main = placeShortLabel(place).main;
  const candidates = [];
  if (address.quarter && address.neighbourhood && address.neighbourhood !== address.quarter &&
      !address.neighbourhood.includes(address.quarter)) {
    candidates.push(address.quarter + address.neighbourhood);
  }
  candidates.push(address.neighbourhood, address.quarter, address.suburb, address.city_district);
  return candidates.find(value => value && value !== main) ?? "";
}

// 住所を持たない候補（poi.json 由来など）の判別用ラベル。アプリ内の
// バス停データから最寄りのバス停と、そこまでの徒歩の目安を出す。
function nearestStopLabel(place) {
  if (!data) return "";
  let best = null;
  for (const stop of data.stops) {
    if (!Number.isFinite(stop.lat) || !Number.isFinite(stop.lon)) continue;
    const distance = distanceMeters(Number(place.lat), Number(place.lon), stop);
    if (!best || distance < best.distance) best = { name: stop.name, distance };
  }
  if (!best) return "";
  return `最寄り：${best.name}バス停・徒歩 約${Math.max(1, Math.ceil(best.distance / 80))}分`;
}

// 地名・施設名の検索ヘルパー。Nominatim の利用ポリシーに沿い、リクエスト
// 間隔は1秒以上あける（waitPlaceSlot）。Overpass は POST でまとめて問い
// 合わせ、結果は呼び出し側でキャッシュする。
async function fetchNominatim(query, signal) {
  const params = new URLSearchParams({
    q: query, format: "jsonv2", limit: "5", countrycodes: "jp", addressdetails: "1",
    viewbox: "130.15,33.22,131.38,32.35", bounded: "1", "accept-language": "ja",
  });
  const response = await fetch(`https://nominatim.openstreetmap.org/search?${params}`,
    { signal: anySignal([signal, timeoutSignal(8000)]) });
  if (!response.ok) throw new Error();
  return response.json();
}

async function waitPlaceSlot() {
  const wait = 1000 - (performance.now() - placeLastRequest);
  if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
  placeLastRequest = performance.now();
}

// Overpass の公開インスタンスは混雑や障害で応答しないことがあるため、
// 本家が失敗したらミラーへ切り替える（どちらも同じ POST API）。
const overpassEndpoints = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];

async function overpassQuery(ql, signal, timeoutMs = 20000) {
  let lastError;
  for (const endpoint of overpassEndpoints) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ data: ql }),
        signal: anySignal([signal, timeoutSignal(timeoutMs)]),
      });
      if (!response.ok) throw new Error();
      return await response.json();
    } catch (error) {
      if (signal.aborted) throw error;
      lastError = error;
    }
  }
  throw lastError ?? new Error();
}

// Overpass の要素を、地名検索の結果と同じ {lat, lon, display_name} に揃える。
function overpassPlaces(json) {
  const places = [];
  for (const el of json?.elements ?? []) {
    const name = el.tags?.name;
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (name && Number.isFinite(lat) && Number.isFinite(lon)) {
      places.push({ lat, lon, display_name: name });
    }
  }
  return places;
}

// 通信失敗や中断は例外のまま呼び出し側へ伝える。「本当に0件」と失敗を
// 区別できないと、失敗時の空結果がキャッシュに残ってしまうため、ここで
// [] に潰さない（呼び出し側が失敗として扱い、キャッシュしない）。
async function overpassNameSearch(name, signal) {
  const pattern = name.replace(/[.*+?^${}()|[\]\\"]/g, "\\$&");
  if (!pattern) return [];
  const ql = `[out:json][timeout:20];nwr["name"~"${pattern}"](32.35,130.15,33.22,131.38);out center 10;`;
  return overpassPlaces(await overpassQuery(ql, signal));
}

// 近くの施設（カテゴリ）検索。施設データは時刻表と同じく静的データ
// （poi.json、tools/build-poi.py が OSM から生成して同梱）から端末内で
// 探す。実行時に Overpass へ問い合わせると応答が遅く不安定で
// 「探しています…」のまま固まることがあったため、実行時の問い合わせは
// やめた。現在地（取れなければ今見ているバス停付近）を中心に、近い順に
// 最大10件・半径10km以内を #places に出す。
// 施設を選んだら一覧は畳んで、通常の「場所→近くのバス停→経路」に接続する。
// カテゴリと OSM タグの対応（poi.json 側で集約済み）：
//   hospital = 病院＋診療所、school = 小・中・高・幼稚園・保育園・大学等、
//   mall = ショッピングモール・デパート類。
const poiCategories = {
  hospital: { label: "病院" },
  supermarket: { label: "スーパー" },
  convenience: { label: "コンビニ" },
  pharmacy: { label: "薬局" },
  station: { label: "駅" },
  school: { label: "学校" },
  mall: { label: "商業施設" },
};
let poiDataPromise = null;

function loadPoiData() {
  if (!poiDataPromise) {
    // 初回だけ取得して使い回す。失敗したら次回また試せるよう戻す。
    poiDataPromise = getJson("./poi.json").catch(error => {
      poiDataPromise = null;
      throw error;
    });
  }
  return poiDataPromise;
}
let lastPosition = null;

function currentPosition() {
  if (lastPosition && Date.now() - lastPosition.at < 300000) {
    return Promise.resolve(lastPosition);
  }
  if (!navigator.geolocation) return Promise.resolve(null);
  return new Promise(resolve => {
    navigator.geolocation.getCurrentPosition(position => {
      lastPosition = {
        lat: position.coords.latitude, lon: position.coords.longitude, at: Date.now(),
      };
      resolve(lastPosition);
    }, () => resolve(null), { timeout: 10000, maximumAge: 60000 });
  });
}

function distanceLabel(distance) {
  return distance >= 1000 ? `約${(distance / 1000).toFixed(1)}km` : `約${Math.round(distance)}m`;
}

// カテゴリ検索の候補から、同じ施設の重複（同名＋座標が50m以内）
// だけを落として近い順に最大 limit 件返す。同一判定に表示ラベルや
// 距離の丸め表示を使うと、別地点の同名店舗まで消えてしまう
// （レビュー第5弾・低8）。
function dedupePoiResults(sorted, limit = 10) {
  const results = [];
  for (const poi of sorted) {
    if (results.some(other => other.name === poi.name &&
      distanceMeters(poi.lat, poi.lon, other) <= 50)) continue;
    results.push(poi);
    if (results.length >= limit) break;
  }
  return results;
}

async function searchPoiCategory(key) {
  const category = poiCategories[key];
  if (!category || !data) return;
  const status = $("place-status");
  status.hidden = false;
  const places = $("places");
  places.replaceChildren();
  $("nearby").replaceChildren();
  $("nearby-heading").hidden = true;
  $("place-actions").hidden = true;
  $("route-panel").hidden = true;
  routeDestination = null;
  routeOrigin = null;
  placeRequest?.abort();
  const request = new AbortController();
  placeRequest = request;
  status.textContent = "現在地を確認しています…";
  let center = await currentPosition();
  let centerNote = "現在地";
  if (!center && selection?.stopId) {
    const stop = stopsById.get(selection.stopId);
    if (stop && Number.isFinite(stop.lat) && Number.isFinite(stop.lon)) {
      center = { lat: stop.lat, lon: stop.lon };
      centerNote = `「${stop.name}」付近`;
    }
  }
  if (request.signal.aborted) return;
  if (!center) {
    status.textContent = "現在地が分からないため、近くの施設を探せませんでした。位置情報を許可するか、地名で検索してください。";
    return;
  }
  status.textContent = `近くの${category.label}を探しています…`;
  try {
    const poiData = await loadPoiData();
    if (request.signal.aborted) return;
    const sorted = (poiData[key] ?? [])
      .map(([name, lat, lon, branch]) => ({
        name, lat, lon, branch, distance: distanceMeters(center.lat, center.lon, { lat, lon }),
      }))
      .filter(poi => poi.distance <= 10000)
      .sort((a, b) => a.distance - b.distance);
    // 同一判定は dedupePoiResults（同名＋近接座標）。データ側でも
    // tools/build-poi.py の dedupe が同名・近接を寄せているので、
    // ここは残った場合の保険。
    // 表示名（最寄りバス停の補足）は poiLabel が全バス停を走査して
    // 作るため、最終候補（最大10件）に絞ってから作る。カテゴリ全件
    // （学校は約2,000件）に作ると開くたびに数秒固まる。
    const results = dedupePoiResults(sorted)
      .map(({ branch, ...poi }) => ({
        ...poi,
        display_name: poiLabel(poi.name, branch, poi.lat, poi.lon),
      }));
    if (!results.length) {
      status.textContent = `${centerNote}の半径10km以内に${category.label}が見つかりませんでした。施設名が分かれば、上の入力欄からも探せます。`;
      return;
    }
    status.textContent = `${centerNote}の近くの${category.label}です。行き先を選んでください。`;
    for (const poi of results) {
      // 表示名も距離表示も同じ別店舗が並ぶ時は、メートル表記を足して
      // 区別できるようにする（レビュー第5弾・低8）。
      const ambiguous = results.some(other => other !== poi &&
        other.display_name === poi.display_name &&
        distanceLabel(other.distance) === distanceLabel(poi.distance));
      const label = ambiguous
        ? `${poi.display_name} — ${distanceLabel(poi.distance)}（${Math.round(poi.distance).toLocaleString("ja-JP")}m）`
        : `${poi.display_name} — ${distanceLabel(poi.distance)}`;
      listItem(places, button(label, () => {
        places.replaceChildren();
        showNearby(poi);
      }));
    }
  } catch {
    if (!request.signal.aborted) {
      status.textContent = "施設データを読み込めませんでした。ページを再読み込みしてください。";
    }
  }
}

for (const chip of document.querySelectorAll("[data-poi]")) {
  chip.addEventListener("click", () => searchPoiCategory(chip.dataset.poi));
}

