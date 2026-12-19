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

// 候補・選択後・お気に入りで共通に使う表示ラベル。同梱施設の候補は
// 支店名や最寄りバス停の補足まで含む label を持つので、それを優先し、
// 同名施設を見分けられる形で揃える。label が無い候補（地名検索の
// 結果など）は従来どおり名前だけにする。
function placeLabelOf(place) {
  return place.label || placeShortLabel(place).main;
}

function nearestStopName(lat, lon) {
  if (!data?.stops) return null;
  let nearestStop = null;
  let nearestDistance = 500;
  for (const stop of data.stops) {
    const distance = distanceMeters(lat, lon, stop);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearestStop = stop;
    }
  }
  return nearestStop?.name ?? null;
}

function poiLabel(name, branch, lat, lon) {
  if (branch) return `${name} ${branch}`;
  const near = nearestStopName(lat, lon);
  return near ? `${name}（${near}近く）` : name;
}

// 区切り文字（ハイフン・中点・空白・長音など）の有無で照合が割れない
// よう、それらを落とした緩いキーを作る。「セブンイレブン」と
// 「セブン-イレブン」と「セブン−イレブン」を同じキーに寄せる。
function poiMatchKey(value) {
  return normalize(value).replace(/[\s\-‐‑‒–—―−・･ー]/g, "");
}

// 施設1件の照合キー群。表示名（名前＋店舗名）に加え、生成時に付けた
// 読み（漢字の名前をかなで探せるように）と、駅カテゴリは「〜駅」の
// 形（駅はデータ上「熊本」のように駅なしで収録されているため）。
function poiEntryKeys(category, name, branch, yomi) {
  const keys = [branch ? `${name} ${branch}` : name];
  if (yomi) keys.push(yomi);
  if (category === "station") keys.push(`${name}駅`);
  // 「ナミ」など短い名前も、像の接尾辞を外した完全一致で拾う。
  if (category === "sightseeing" && name.endsWith("像")) {
    keys.push(name.slice(0, -1));
    if (yomi?.endsWith("ぞう")) keys.push(yomi.slice(0, -2));
  }
  return keys;
}

// 施設データの照合用索引。エントリごとの緩いキーは検索のたびに作ると
// 全エントリ分の正規化が毎回走って無駄が大きいため、読み込んだデータ
// に紐づけて1回だけ作る。同名・同座標で複数カテゴリに載る施設は
// キーを寄せて1件にまとめる（どのカテゴリのキーでも当たるように）。
let poiSearchIndex = null;

function poiIndexFor(poiData) {
  function addUniqueKey(keys, key) {
    if (!keys.includes(key)) keys.push(key);
  }

  function entryMatchKeys(category, name, branch, yomi) {
    const looseKeys = poiEntryKeys(category, name, branch, yomi).map(poiMatchKey);
    // 元のキーを残し、学校名の正式表記と略称を相互に引けるようにする。
    // 読みは normalize で濁点が落ちた後の「こうとうかっこう」を使う。
    for (const matchKey of [...looseKeys]) {
      const alias = matchKey.replace(/高等学校|高校|こうとうかっこう|こうこう/g, part => ({
        "高等学校": "高校", "高校": "高等学校",
        "こうとうかっこう": "こうこう", "こうこう": "こうとうかっこう",
      })[part]);
      if (alias !== matchKey) addUniqueKey(looseKeys, alias);
    }
    return looseKeys;
  }

  if (poiSearchIndex?.source === poiData) return poiSearchIndex.entries;
  const entriesByLocation = new Map();
  for (const [category, entries] of Object.entries(poiData)) {
    if (!Array.isArray(entries)) continue;
    for (const [name, lat, lon, branch, yomi, address] of entries) {
      const salonAddress = category === "salon" ? address : undefined;
      const key = `${name}:${lat}:${lon}`;
      const looseKeys = entryMatchKeys(category, name, branch, yomi);
      const existing = entriesByLocation.get(key);
      if (existing) {
        for (const matchKey of looseKeys) {
          addUniqueKey(existing.looseKeys, matchKey);
        }
        if (!existing.branch && branch) existing.branch = branch;
        if (salonAddress && !existing.salonAddress) existing.salonAddress = salonAddress;
      } else {
        entriesByLocation.set(key, { name, lat, lon, branch: branch || undefined, looseKeys, salonAddress });
      }
    }
  }
  const indexEntries = [...entriesByLocation.values()];
  poiSearchIndex = { source: poiData, entries: indexEntries };
  return indexEntries;
}

// 照合の段付け。緩いキーで 完全(0)・前方(1)・部分(2) を判定し、
// キー群のうち一番良い段を返す。当たらなければ null。段の意味は
// バス停検索（stopMatchTier）と揃えてある。
function poiRankFor(looseKeys, looseNeedle) {
  let best = null;
  for (const loose of looseKeys) {
    const rank = loose === looseNeedle ? 0 : loose.startsWith(looseNeedle) ? 1
      : loose.includes(looseNeedle) ? 2 : null;
    if (rank !== null && (best === null || rank < best)) best = rank;
  }
  return best;
}

// 最寄りバス停の名前（距離の上限なし）。「地名 施設名」検索で、地名に
// 近い候補を前に出すための材料にする。座標が無いバス停は読み飛ばす。
function nearestStopNameWide(lat, lon) {
  if (!data?.stops) return null;
  let nearestStop = null;
  let nearestDistance = Infinity;
  for (const stop of data.stops) {
    if (!Number.isFinite(stop.lat) || !Number.isFinite(stop.lon)) continue;
    const distance = distanceMeters(lat, lon, stop);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearestStop = stop;
    }
  }
  return nearestStop?.name ?? null;
}

// 「地名 施設名」の形で施設名だけが当たった時、地名の手がかりに合う
// 候補を前に出す。まず店舗名で判定し（走査なし）、当たらなければ
// 最寄りバス停名で判定する（全バス停走査なので先頭から最大30件
// まで）。どちらにも合う候補が無ければ並びは変えない。
function applyPoiPlaceHints(matches, hints) {
  if (matches.length < 2) return;
  const looseHints = hints.map(hint => poiMatchKey(hint)).filter(Boolean);
  if (!looseHints.length) return;
  let stopLookupCount = 0;
  for (const match of matches) {
    const branchKey = match.branch ? poiMatchKey(match.branch) : "";
    if (branchKey && looseHints.some(hint => branchKey.includes(hint))) {
      match.hint = true;
      continue;
    }
    if (stopLookupCount >= 30) continue;
    stopLookupCount++;
    const stopName = nearestStopNameWide(match.lat, match.lon);
    if (stopName && looseHints.some(hint => poiMatchKey(stopName).includes(hint))) {
      match.hint = true;
    }
  }
  // 並びは ヒント > 段 > 現在地からの距離（距離は searchPoiPlaces が
  // 現在地を持っている時だけ付ける。無い候補同士は従来どおり元の順）。
  matches.sort((a, b) => (b.hint ? 1 : 0) - (a.hint ? 1 : 0) || a.rank - b.rank ||
    (a.distance ?? Infinity) - (b.distance ?? Infinity));
  for (const match of matches) delete match.hint;
}

// 同梱の施設データ（poi.json）を名前で探す。照合は区切り文字を落とした
// 緩いキー（poiMatchKey）で行い、表記ゆれ（ハイフンの有無など）や、
// 生成時に付けた読み（漢字の名前をかなで探す）、駅の「〜駅」の形でも
// 当たるようにする。ヒットが多すぎる汎用語（「熊本」「病院」など）は
// 施設探しではなく地名探しとみなし、名前がちょうど一致するものがある
// 場合だけ返す。それ以外は空を返し、呼び出し側が従来の地名検索に
// 進む。読み込み失敗時も空を返す。
// 「地名 施設名」の形は、施設名だけでも探し、地名に近い候補を前に
// 出す（applyPoiPlaceHints）。
async function searchPoiPlaces(query) {
  function collectMatches(looseNeedle) {
    // 作品名の完全一致を、地図でも使う麦わらの一味像10体の共通別名にする。
    const matchesPirateGroup = looseNeedle === poiMatchKey("ワンピース");
    const matches = [];
    for (const entry of poiIndexFor(poiData)) {
      const rank = matchesPirateGroup && pirateStatueNames.has(entry.name)
        ? 0 : poiRankFor(entry.looseKeys, looseNeedle);
      if (rank === null) continue;
      matches.push({
        name: entry.name, lat: entry.lat, lon: entry.lon, branch: entry.branch, rank,
        ...(entry.salonAddress && { salonAddress: entry.salonAddress }),
      });
    }
    return matches;
  }

  let poiData;
  try { poiData = await loadPoiData(); } catch { return []; }
  const tokens = query.split(/\s+/).filter(Boolean);
  const terms = tokens.length > 1 ? [query, tokens[tokens.length - 1]] : [query];
  for (const term of terms) {
    const looseNeedle = poiMatchKey(term);
    if (!looseNeedle) continue;
    const matches = collectMatches(looseNeedle);
    const hasExactMatch = matches.some(match => match.rank === 0);
    if (!matches.length || (matches.length > 10 && !hasExactMatch)) continue;
    matches.sort((a, b) => a.rank - b.rank);
    // 現在地が分かっていれば、同じ段の中では近い順に寄せる（段の
    // 強さ自体は崩さない：名前が強く合う遠い店が、弱い一致の近所の
    // 店に負けることはない）。位置はアプリが既に持っている最後の
    // もの（5分以内）だけを使い、新しい取得はしない。切り出しテスト
    // の環境には lastPosition が無いので typeof で守り、その場合は
    // 従来の並びのままにする。
    const center = typeof lastPosition !== "undefined" && lastPosition &&
      Date.now() - lastPosition.at < 300000 ? lastPosition : null;
    if (center) {
      for (const match of matches) {
        match.distance = distanceMeters(center.lat, center.lon, match);
      }
      matches.sort((a, b) => a.rank - b.rank || a.distance - b.distance);
    }
    // 「地名 施設名」の形（最後の語で当たった）なら、地名に近い候補を
    // 前に出す。地名を捨てて別地域の店舗が先頭に来るのを防ぐ。
    if (term !== query && tokens.length > 1) {
      applyPoiPlaceHints(matches, tokens.slice(0, -1));
    }
    // 表示名（最寄りバス停の補足）は poiLabel が全バス停を走査して
    // 作るため、返す最大10件に絞ってから作る。全エントリ分を作ると
    // 検索のたびに数秒固まる（実測: 約3,200件×全バス停走査）。
    // label は候補・選択後で共通に使う表示名（支店名・補足つき）。
    return matches.slice(0, 10).map(({ rank, distance, ...place }) => {
      const label = poiLabel(place.name, place.branch, place.lat, place.lon);
      return { ...place, matchTier: rank, label, display_name: label, publicFacility: true };
    });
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
  function bestMatchesByName(variants) {
    // 名前ごとに最も強い段だけを残すが、その段に当たるバス停は全部
    // 残す（監査ラウンド7・A6）。以前は名前につき索引の先頭1件だけに
    // 畳んでいたため、別の地区にある同名のバス停が候補から消え、音声
    // の自動確定でも別の地点が選ばれ得た。同一地点かどうかは座標が
    // 付いてから下で判定する。
    const byName = new Map();
    for (const variant of variants) {
      for (const entry of stopSearch) {
        if (!entry.search.includes(variant)) continue;
        const tier = stopMatchTier(entry, variant);
        const name = entry.stop.name;
        const group = byName.get(name);
        if (!group || tier < group.tier) {
          byName.set(name, { tier, stops: [entry.stop] });
        } else if (tier === group.tier && !group.stops.includes(entry.stop)) {
          group.stops.push(entry.stop);
        }
      }
    }
    return [...byName.values()]
      .flatMap(group => group.stops.map(stop => ({ stop, tier: group.tier })));
  }

  function distinctStopLocations(located) {
    // 同名でも座標が離れたバス停は別の候補として残し、同一地点だけを
    // 1件にまとめる（A6）。同一地点の判定は「近いもの同士が連なる
    // 範囲」で行う：バスターミナルの乗り場群のように、端同士は100m
    // を超えても乗り場の連なりで1地点になるものがあるため。
    const distinctMatches = [];
    const clustered = new Set();
    for (const match of located) {
      if (clustered.has(match)) continue;
      distinctMatches.push(match);
      clustered.add(match);
      let frontier = [match];
      while (frontier.length) {
        const nextFrontier = [];
        for (const other of located) {
          if (clustered.has(other) || other.stop.name !== match.stop.name) continue;
          if (frontier.some(near => distanceMeters(other.stop.lat, other.stop.lon, near.stop) < 100)) {
            clustered.add(other);
            nextFrontier.push(other);
          }
        }
        frontier = nextFrontier;
      }
    }
    return distinctMatches;
  }

  if (!stopSearch?.length) return [];
  const trimmedQuery = query.trim();
  if (Object.values(poiCategories).some(category => category.label === trimmedQuery)) return [];
  const queryForms = [normalize(trimmedQuery)];
  if (trimmedQuery.endsWith("駅") && trimmedQuery.length > 1) queryForms.push(normalize(trimmedQuery.slice(0, -1)));
  if (queryForms[0].endsWith("えき") && queryForms[0].length > 2) queryForms.push(queryForms[0].slice(0, -2));
  const variants = [...new Set(queryForms.filter(Boolean))];
  if (!variants.length) return [];
  const matches = bestMatchesByName(variants);
  if (!matches.some(match => match.tier <= 1)) return [];
  // 座標は別ファイル（stops-geo.json）から後付けされる。行き先候補は
  // 座標が要るので、ここで読み込みを待つ（取れなければ候補なし）。
  await ensureGeo();
  // 施設候補と同じく、現在地が分かっていれば同じ段の中では近い順に
  // 寄せる（段の強さは崩さない）。位置はアプリが既に持っている最後
  // のもの（5分以内）だけを使い、新しい取得はしない。切り出しテスト
  // の環境には lastPosition が無いので typeof で守る。
  const center = typeof lastPosition !== "undefined" && lastPosition &&
    Date.now() - lastPosition.at < 300000 ? lastPosition : null;
  const located = matches
    .filter(match => Number.isFinite(match.stop.lat) && Number.isFinite(match.stop.lon))
    .sort((a, b) => a.tier - b.tier || (center
      ? distanceMeters(center.lat, center.lon, a.stop) -
        distanceMeters(center.lat, center.lon, b.stop)
      : 0));
  return distinctStopLocations(located)
    .slice(0, 5)
    .map(({ stop, tier }) => ({
      name: stop.name, label: stop.name, display_name: stop.name,
      lat: stop.lat, lon: stop.lon, matchTier: tier,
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

// 候補の名前を取り出す。同梱候補は name を持ち、地名検索の結果は
// 表示名の主文が名前になる。
function placeNameOf(place) {
  return place.name || placeShortLabel(place).main;
}

// 施設名の「同じ場所」判定に使うキーを作る。指定の肩書き（特別史跡
// など）を落とした形（plain）と、施設種別の言い換え（神社・大明神
// など）を落とした芯（core）の2つを返す。肩書きや種別の違いだけで
// 別々に収録された同じ場所（例：熊本城と特別史跡 熊本城、熊本城
// 稲荷大明神と熊本城稲荷神社）を見分ける材料にする。
function placeNameKeys(name) {
  const prefixes = ["特別史跡", "特別天然記念物", "国指定史跡", "国史跡",
    "史跡", "国宝", "重要文化財", "天然記念物"];
  const suffixes = ["大明神", "神宮", "大社", "神社"];
  let plain = String(name ?? "").normalize("NFKC").replace(/[\s　・･]/g, "");
  for (const prefix of prefixes) {
    if (plain.startsWith(prefix) && plain.length > prefix.length) {
      plain = plain.slice(prefix.length);
      break;
    }
  }
  let core = null;
  for (const suffix of suffixes) {
    if (plain.endsWith(suffix) && plain.length > suffix.length) {
      core = plain.slice(0, -suffix.length);
      break;
    }
  }
  return { plain, core };
}

// 名前同士が同じ場所を指すかの判定。肩書きを落として一致するか、
// 種別の言い換えを落とした芯が一致する時だけ true。芯は短すぎると
// 別の施設まで巻き込むため、長さの下限を置く。
function samePlaceByName(nameA, nameB) {
  if (!nameA || !nameB) return false;
  const a = placeNameKeys(nameA);
  const b = placeNameKeys(nameB);
  if (a.plain === b.plain && a.plain.length >= 2) return true;
  if (a.core !== null && a.core === b.core && a.core.length >= 3) return true;
  return false;
}

// 統合した候補の代表はどちらが相応しいか。肩書きの無い形を優先し、
// 次に短い名前を優先する（熊本城 > 特別史跡 熊本城、熊本城稲荷神社
// > 熊本城稲荷大明神）。振り分けが付く候補同士は比べない前提。
function placePreferredOver(place, other) {
  const keyOf = name => {
    const raw = String(name ?? "").normalize("NFKC").replace(/[\s　・･]/g, "");
    const { plain } = placeNameKeys(name);
    return [plain === raw ? 0 : 1, plain.length];
  };
  const a = keyOf(placeNameOf(place));
  const b = keyOf(placeNameOf(other));
  return a[0] !== b[0] ? a[0] < b[0] : a[1] < b[1];
}

// 同じ名前で座標がごく近い（100m以内）候補は、同じ施設の重複として
// 1つにまとめる（建物の way と入口の node が別々に返るケースなど）。
// 加えて、肩書きや種別の言い換えだけで名前が違う同じ場所も、座標が
// 近い（150m以内）時だけ1つにまとめる。支店名などの振り分けが付く
// 候補は別店舗かもしれないため対象にしない。統合の位置は先に来た
// 候補のまま（並び順は変えない）で、代表だけ相応しい方に差し替える。
function dedupePlaces(places) {
  const kept = [];
  for (const place of places) {
    const main = placeLabelOf(place);
    const lat = Number(place.lat);
    const lon = Number(place.lon);
    let index = kept.findIndex(other =>
      placeLabelOf(other) === main &&
      distanceMeters(lat, lon, { lat: Number(other.lat), lon: Number(other.lon) }) < 100);
    if (index < 0 && !place.branch) {
      index = kept.findIndex(other =>
        !other.branch &&
        samePlaceByName(placeNameOf(place), placeNameOf(other)) &&
        distanceMeters(lat, lon, { lat: Number(other.lat), lon: Number(other.lon) }) <= 150);
      if (index >= 0 && placePreferredOver(place, kept[index])) kept[index] = place;
    }
    if (index < 0) kept.push(place);
  }
  return kept;
}

// 候補チップの表示を、名前と「（○○近く）」の補足に分ける。補足が
// 長い時は、停留所名のかっこ書き（「市役所前（熊本）」の「（熊本）」
// など）を落として短くし、チップが1行に収まるようにする。
function placeLabelParts(place) {
  const label = placeLabelOf(place);
  // 末尾の「（…近く）」を開く括弧を、入れ子のかっこ書きと釣り合う
  // 位置から探す（「（市役所前（熊本）近く）」の外側の括弧）。
  let depth = 0;
  let open = -1;
  for (let i = label.length - 1; i > 0; i--) {
    if (label[i] === "）") depth++;
    else if (label[i] === "（") {
      depth--;
      if (depth === 0) { open = i; break; }
    }
  }
  if (open > 0 && label.endsWith("近く）")) {
    const inner = label.slice(open + 1, -1).replace(/（[^）]*）/g, "");
    if (inner) return { main: label.slice(0, open), near: `（${inner}）` };
  }
  return { main: label, near: "" };
}

// 同じ名前の候補が複数ある時だけ、各候補に判別用の補足を付ける。
// 住所（丁目レベルまで）で区別できればそれを使い、できなければ
// 最寄りのバス停と徒歩の目安にする。名前が1つだけの候補には何も
// 付けない（画面をごちゃごちゃさせない）。
function placeSupplements(places) {
  const groups = new Map();
  for (const place of places) {
    const main = placeLabelOf(place);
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

// オンライン地名検索全体の制限時間を表す signal。個別の問い合わせは
// それぞれに制限時間を持つが（Nominatim 8秒・Overpass 20秒）、直列に
// つなぐと合計が約1分になり「検索しています…」のまま固まったように
// 見えるため、呼び出し側はこの signal を全段に渡して全体を打ち切る。
// 制限時間で止まったかどうかは、元の signal が無事でこちらだけが
// abort しているかで判定する。
function placeSearchSignal(signal, limitMs = 15000) {
  return anySignal([signal, timeoutSignal(limitMs)]);
}

// 通信や本文の読み取りが中断後も保留された場合も、検索側の待機を終える。
async function withPlaceSearchAbort(signal, search) {
  const abortError = new DOMException("地名検索を中断しました。", "AbortError");
  if (signal.aborted) throw abortError;
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(abortError);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([aborted, search()]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

// 同梱候補の検索に締切を付ける（監査ラウンド7・A4）。同梱データの
// 読み込み（施設は最大45秒、座標は再試行込みで約27秒かかり得る）を
// 無制限に待つと、オンライン検索の15秒枠が始まる前に利用者が
// 待たされ続ける。締切を過ぎたら null を返し、呼び出し側は候補なし
// として次の段（オンライン検索）へ進む。裏で続く読み込み自体は
// キャッシュに残るため、次回の検索では効く。
function withLocalDeadline(promise, limitMs = 10000) {
  return Promise.race([
    promise,
    new Promise(resolve => setTimeout(() => resolve(null), limitMs)),
  ]);
}

// 行政区域の境界そのもの（区・市町村など）は行き先の候補にしない。
// Nominatim は区域名の検索で境界（category=boundary）を返し、その
// 代表点は区域のだいたいの中心でしかなく、選んでも意味がない。
// 実際に熊本市の5区（中央区・東区・南区・北区・西区）が候補ボタン
// として並び、近くのバス停一覧の上を5行も埋めた（2026-12-08 実機
// 報告）。本人の「区の絞り込みを消す」決定により、区域は候補から
// 外す。施設・駅・バス停など実際の場所は従来どおり候補に残る。
function isAdminAreaResult(place) {
  return (place?.category ?? place?.class) === "boundary";
}

async function fetchNominatim(query, signal) {
  const params = new URLSearchParams({
    q: query, format: "jsonv2", limit: "5", countrycodes: "jp", addressdetails: "1",
    viewbox: "130.15,33.22,131.38,32.35", bounded: "1", "accept-language": "ja",
  });
  const response = await fetch(`https://nominatim.openstreetmap.org/search?${params}`,
    { signal: anySignal([signal, timeoutSignal(8000)]) });
  if (!response.ok) throw new Error();
  const results = await response.json();
  return Array.isArray(results) ? results.filter(place => !isAdminAreaResult(place)) : results;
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
// 行政区域の境界リレーション（boundary=administrative）は、Nominatim
// 側と同じ理由で行き先の候補にしない（isAdminAreaResult 参照）。
function overpassPlaces(json) {
  const places = [];
  for (const el of json?.elements ?? []) {
    if (el.tags?.boundary === "administrative" || el.tags?.type === "boundary") continue;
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
  salon: { label: "美容室" },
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

// 業種の言葉 → カテゴリ（設計書A1）。行き先検索は名前検索のみで、
// 「バーバー」は無関係な候補になり、「理容室」「温泉」「病院」は
// 0件だった（カテゴリのチップからしか辿れない）。検索語の全体が
// この対応表の言葉と一致した時だけ、そのカテゴリの一覧（近い順）
// を出す。名前の一部に含まれるだけでは効かせない（「高野病院」
// 「熊本市役所」「ホテル日航熊本」のような名前検索を邪魔しない）。
// キーは poi.json のキー（チップ対象は poiCategories と同じ）。
const poiCategoryWords = {
  "バーバー": "salon", "理容室": "salon", "理容": "salon", "床屋": "salon",
  "美容室": "salon", "美容院": "salon", "ヘアサロン": "salon",
  "温泉": "onsen", "銭湯": "onsen", "サウナ": "onsen", "日帰り温泉": "onsen",
  "病院": "hospital", "クリニック": "hospital", "医院": "hospital",
  "郵便局": "postoffice",
  "図書館": "museum", "美術館": "museum", "博物館": "museum",
  "公園": "park", "神社": "worship", "お寺": "worship",
  "映画館": "cinema", "ホテル": "hotel", "旅館": "hotel",
  "空港": "airport", "市役所": "public", "役場": "public",
  "スーパー": "supermarket", "コンビニ": "convenience", "薬局": "pharmacy",
  "駅": "station", "学校": "school", "商業施設": "mall",
  "銀行": "bank", "ぎんこう": "bank",
  "歯科": "dentist", "歯医者": "dentist", "歯科医院": "dentist",
  "ドラッグストア": "drugstore",
  "衣料品店": "clothes", "衣料品": "clothes",
  "100円ショップ": "variety",
  "パン屋": "bakery", "ケーキ屋": "bakery",
  "消防署": "public",
};

// 検索語が業種の言葉なら { word, key } を返す。声の「近くの温泉」
// の形（voicePlaceQuery は「近くの」を落とさない）にも効くよう、
// 先頭の「近くの」は外して判定し、外した言葉を word として返す
// （案内文に使うため）。
function poiCategoryWordMatch(query) {
  const raw = String(query ?? "").trim();
  if (Object.prototype.hasOwnProperty.call(poiCategoryWords, raw)) {
    return { word: raw, key: poiCategoryWords[raw] };
  }
  if (raw.startsWith("近くの")) {
    const word = raw.slice(3);
    if (Object.prototype.hasOwnProperty.call(poiCategoryWords, word)) {
      return { word, key: poiCategoryWords[word] };
    }
  }
  return null;
}

function poiCategoryKeyForQuery(query) {
  return poiCategoryWordMatch(query)?.key ?? null;
}

// カテゴリ検索の中心。現在地が取れなければ、今見ているバス停付近。
// どちらも取れなければ null。
async function poiCategoryCenter() {
  const position = await currentPosition();
  if (position) return { center: position, centerNote: "現在地" };
  if (selection?.stopId) {
    const stop = stopsById.get(selection.stopId);
    if (stop && Number.isFinite(stop.lat) && Number.isFinite(stop.lon)) {
      return {
        center: { lat: stop.lat, lon: stop.lon },
        centerNote: `「${stop.name}」付近`,
      };
    }
  }
  return null;
}

// カテゴリの施設を中心から近い順に最大10件（半径10km以内）で返す。
// 施設データが読めない時は例外にする（呼び出し側が失敗として扱う）。
// signal が中断済みなら、読み込み直後の重い計算（距離・並べ替え・
// 表示名の生成）を始めずに空を返す（古い検索の計算を走らせない）。
async function poiCategoryResults(key, center, signal) {
  const poiData = await loadPoiData();
  if (signal?.aborted) return [];
  const sorted = (poiData[key] ?? [])
    .map(([name, lat, lon, branch, , address]) => ({
      name, lat, lon, branch,
      ...(key === "salon" && address && { salonAddress: address }),
      distance: distanceMeters(center.lat, center.lon, { lat, lon }),
    }))
    .filter(poi => poi.distance <= 10000)
    .sort((a, b) => a.distance - b.distance);
  // 同一判定は dedupePoiResults（同名＋近接座標）。データ側でも
  // tools/build-poi.py の dedupe が同名・近接を寄せているので、
  // ここは残った場合の保険。
  // 表示名（最寄りバス停の補足）は poiLabel が全バス停を走査して
  // 作るため、最終候補（最大10件）に絞ってから作る。カテゴリ全件
  // （学校は約2,000件）に作ると開くたびに数秒固まる。
  return dedupePoiResults(sorted)
    .map(({ branch, ...poi }) => {
      const label = poiLabel(poi.name, branch, poi.lat, poi.lon);
      return { ...poi, label, display_name: label };
    });
}

function appendSalonAddress(item, place) {
  if (place.salonAddress) {
    item.append(element("span", place.salonAddress, "place-salon-address"));
  }
}

// カテゴリ候補のボタン列（チップ・業種ワード共通の見せ方）。
// 表示名も距離表示も同じ別店舗が並ぶ時は、メートル表記を足して
// 区別できるようにする（レビュー第5弾・低8）。
function appendPoiCategoryItems(places, results, onPick) {
  for (const poi of results) {
    const ambiguous = results.some(other => other !== poi &&
      other.display_name === poi.display_name &&
      distanceLabel(other.distance) === distanceLabel(poi.distance));
    const label = ambiguous
      ? `${poi.display_name} — ${distanceLabel(poi.distance)}（${Math.round(poi.distance).toLocaleString("ja-JP")}m）`
      : `${poi.display_name} — ${distanceLabel(poi.distance)}`;
    const item = button(label, () => onPick(poi, item));
    appendSalonAddress(item, poi);
    listItem(places, item);
  }
}

// 店名の完全一致とカテゴリ一覧の合成（設計書A1）。完全一致を先に
// 置き（名前で探した人を邪魔しない）、完全一致と同じ施設になる
// カテゴリ候補（同名＋座標100m以内）は落として二重に出さない。
function mergeCategoryWordResults(exact, categoryResults) {
  const rest = categoryResults.filter(poi => !exact.some(place =>
    place.name === poi.name &&
    distanceMeters(Number(place.lat), Number(place.lon), poi) < 100));
  return [...exact, ...rest];
}

// 当番日の病院検索は、当日分を案内できる場合だけ通常一覧を省く。
async function hasDutyToday(key) {
  if (key !== "hospital" || !isDutyDay()) return false;
  const duty = await loadDutyData().catch(() => null);
  if (dutyDateRelation(duty?.date) !== "today" ||
    (!duty.medical?.length && !duty.dental?.length)) return false;
  if (dutyEntryData !== duty) await paintDutyEntry();
  return dutyEntryData === duty;
}

function showDutySearchNotice(status) {
  status.replaceChildren(
    "今日は日曜・祝日のため、通常の病院は休診のところがほとんどです。診療している当番医をご覧ください。",
    button("当番医を見る", openDutyEntry),
  );
}

// 業種の言葉での検索（設計書A1）のカテゴリ側の材料を用意する。
// 中心とカテゴリ一覧が用意できれば { kind: "list", centerNote,
// results }、中心が取れなければ { kind: "noCenter" }、施設データが
// 読めなければ { kind: "failed" } を返す。完全一致がある時に材料が
// 無い場合の扱いは呼び出し側が決める。
async function categoryWordPlaces(key, request) {
  const dutyToday = hasDutyToday(key);
  const found = await poiCategoryCenter();
  if (request.signal.aborted) return { kind: "aborted" };
  if (!found) return { kind: "noCenter" };
  const dutyOnly = await dutyToday;
  if (request.signal.aborted) return { kind: "aborted" };
  if (dutyOnly) return { kind: "dutyOnly", centerNote: found.centerNote };
  let results;
  try {
    results = await poiCategoryResults(key, found.center, request.signal);
  } catch {
    return { kind: "failed" };
  }
  if (request.signal.aborted) return { kind: "aborted" };
  return { kind: "list", centerNote: found.centerNote, results };
}

// かんたんモードの声用：業種の言葉のカテゴリ一覧（近い順）を候補
// の形で返す。中心が取れない・施設データが読めない時は空にし、
// 呼び出し側は従来の候補のまま進む（声の流れを止めない）。
async function categoryWordCandidates(key) {
  const found = await poiCategoryCenter().catch(() => null);
  if (!found) return [];
  try {
    return await poiCategoryResults(key, found.center);
  } catch {
    return [];
  }
}

async function searchPoiCategory(key) {
  const category = poiCategories[key];
  if (!category || !data) return;
  const status = $("place-status");
  status.hidden = false;
  clearStatusError(status);
  const places = $("places");
  places.replaceChildren();
  $("nearby").replaceChildren();
  $("nearby-heading").hidden = true;
  $("place-actions").hidden = true;
  $("route-panel").hidden = true;
  routeDestination = null;
  routeOrigin = null;
  const request = beginPlaceSearch();
  status.textContent = "現在地を確認しています…";
  const dutyToday = hasDutyToday(key);
  const found = await poiCategoryCenter();
  if (request.signal.aborted) return;
  if (!found) {
    showStatusError(status, "現在地が分からないため、近くの施設を探せませんでした。位置情報を許可するか、地名で検索してください。", true);
    return;
  }
  status.textContent = `近くの${category.label}を探しています…`;
  try {
    const dutyOnly = await dutyToday;
    if (request.signal.aborted) return;
    if (dutyOnly) {
      showDutySearchNotice(status);
      return;
    }
    const results = await poiCategoryResults(key, found.center, request.signal);
    if (request.signal.aborted) return;
    if (!results.length) {
      showStatusError(status, `${found.centerNote}の半径10km以内に${category.label}が見つかりませんでした。施設名が分かれば、上の入力欄からも探せます。`, true);
      return;
    }
    status.textContent = `${found.centerNote}の近くの${category.label}です。行き先を選んでください。`;
    appendPoiCategoryItems(places, results, poi => {
      places.replaceChildren();
      showNearby(poi, { publicFacility: true });
    });
  } catch {
    if (!request.signal.aborted) {
      showStatusError(status, "施設データを読み込めませんでした。ページを再読み込みしてください。", true);
    }
  }
}

const poiCatsToggle = $("poi-cats-toggle");
poiCatsToggle.addEventListener("click", () => {
  const chips = $("poi-cats");
  chips.hidden = !chips.hidden;
  poiCatsToggle.setAttribute("aria-expanded", String(!chips.hidden));
});

for (const chip of document.querySelectorAll("[data-poi]")) {
  chip.addEventListener("click", () => searchPoiCategory(chip.dataset.poi));
}

// ===== 休日当番医（熊本市） =====
const dutySources = [
  { label: "熊本市医師会", url: "https://kumamoto-city-medical.com/on_duty.php" },
  { label: "熊本県歯科医師会", url: "https://www.kuma8020.com/touban/" },
];
let dutyDataPromise = null;
let dutySubjectFilter = "";
let dutyEntryPaint = 0;

function isDutyDay() {
  const now = Date.now() / 1000;
  const midnight = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  const day = serviceDay(midnight);
  return day.weekday === 6 || jpHolidays.has(day.key);
}

// 今日と明日の日付キー（YYYY-MM-DD）。当番医の対象日（/api/duty が
// 返した date）と比べるために使う。
function dutyDayKeys() {
  const now = Date.now() / 1000;
  const midnight = Math.floor((now + jst) / daySeconds) * daySeconds - jst;
  const dashed = key => `${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6, 8)}`;
  return {
    today: dashed(serviceDay(midnight).key),
    tomorrow: dashed(serviceDay(midnight + daySeconds).key),
  };
}

// 対象日と今日との関係。"today"（当日）／"tomorrow"（翌日）／
// "later"（それより先）／"past"（過去＝古いデータ）。
function dutyDateRelation(dateKey) {
  if (!dateKey) return "past";
  const { today, tomorrow } = dutyDayKeys();
  if (dateKey === today) return "today";
  if (dateKey === tomorrow) return "tomorrow";
  return dateKey < today ? "past" : "later";
}

// 対象日の月・日・曜日（月曜はじまりの番号）。日付だけの話なので、
// 曜日は UTC で求めて端末のタイムゾーンに寄せない。
function dutyDateParts(dateKey) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const weekday = (new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7;
  return { month, day, weekday };
}

// 「12月6日（日）」の形。曜日の字はヘッダーと同じ dowChars を使う。
function dutyDateLabel(dateKey) {
  const { month, day, weekday } = dutyDateParts(dateKey);
  return `${month}月${day}日（${dowChars[weekday]}）`;
}

// 対象日の曜日の色クラス。ヘッダーの曜日色分け（dowColorClass）と
// 同じ規則・同じ祝日表で決める（日曜・祝日=赤系、土曜=青系、平日は
// クラスなし）。色の値自体は CSS の .dow-* が持ち、ここでは作らない。
function dutyDowColorClass(dateKey) {
  const { weekday } = dutyDateParts(dateKey);
  return dowColorClass({ key: dateKey.replaceAll("-", ""), weekday });
}

// 見出しの組み立て（DOMの子要素列）。日付を出す形では曜日の字だけを
// 色分けした span にし、帯の曜日ラベルと同じ見え方に揃える。
function dutyHeadingChildren(dateKey) {
  const { month, day, weekday } = dutyDateParts(dateKey);
  return [
    `${month}月${day}日（`,
    element("span", dowChars[weekday], dutyDowColorClass(dateKey)),
    "）の当番医（熊本市）",
  ];
}

function loadDutyData() {
  const today = dutyDayKeys().today;
  if (!dutyDataPromise || loadDutyData.fetchedDay !== today) {
    // 同じ日の取得結果だけ使い回す。失敗したら次回また試せるよう戻す。
    const request = getJson("/api/duty").catch(error => {
      if (dutyDataPromise === request) dutyDataPromise = null;
      throw error;
    });
    dutyDataPromise = request;
    loadDutyData.fetchedDay = today;
  }
  return dutyDataPromise;
}

// 科目の絞り込み。主要科目だけに絞り、チップを増やさない。医科の
// 科目は医師会ページの略号（内・小・外…）で判定し、歯科は種別で見る。
const dutySubjectFilters = [
  { key: "", label: "すべて" },
  { key: "内科", label: "内科" },
  { key: "小児科", label: "小児科" },
  { key: "外科", label: "外科" },
  { key: "歯科", label: "歯科" },
];

function dutySubjectMatches(entry, filter) {
  if (!filter) return true;
  if (filter === "歯科") return entry.kind === "dental";
  if (entry.kind === "dental") return false;
  const mark = { "内科": "内", "小児科": "小", "外科": "外" }[filter];
  return mark ? entry.subject.includes(mark) : true;
}

// 地図に出せる当番医か：座標がある施設だけ。座標が無い施設は
// 地図には出さず、一覧だけに出す。地図は通常モードのカードの
// 地図バッチから1施設ずつ開く（ブロック一括のボタンは置かない）。
// かんたんモードには設計原則により入れない：ピンのタップや地図
// の移動は「声や大きなボタンで完結」の基準に合わず、一覧の大きな
// 施設名ボタンから行き方へ進む流れで足りる。
function dutyMappable(place) {
  return Boolean(place) && Number.isFinite(place.lat) && Number.isFinite(place.lon);
}

// 当番医の施設名を同梱の施設データ（病院カテゴリ）と照合して座標を
// 得る。緩いキー（poiMatchKey）の完全一致を本命とし、無ければ前方
// 一致（表記の揺れ）まで許す。歯科医院も病院カテゴリに混ざっている。
function dutyPlaceFor(entry, poiData) {
  const needle = poiMatchKey(entry.name);
  if (!needle) return null;
  let prefixHit = null;
  for (const [name, lat, lon, branch] of poiData?.hospital ?? []) {
    const keys = [poiMatchKey(name)];
    if (branch) keys.push(poiMatchKey(`${name} ${branch}`));
    if (keys.includes(needle)) return { name, lat, lon };
    if (!prefixHit && needle.length >= 4 &&
      keys.some(key => key.startsWith(needle) || needle.startsWith(key))) {
      prefixHit = { name, lat, lon };
    }
  }
  return prefixHit;
}

// 当番医の一覧に座標を付け、現在地が分かれば近い順に並べる（座標が
// 無い施設は元の順序のまま後ろに残す）。place が null の施設は住所
// だけの一覧表示になる。座標は同梱データとの名前照合を本命とし、
// 無ければ Worker が住所から付けた座標（entry.lat/lon）を使う
// （当番医の小さな診療所は同梱データにほぼ載っていないため）。
async function dutyItems(duty = null) {
  if (duty === null) duty = await loadDutyData();
  let poiData = null;
  try { poiData = await loadPoiData(); } catch { poiData = null; }
  const items = [
    ...(duty.medical ?? []).map(entry => ({ ...entry, kind: "medical" })),
    ...(duty.dental ?? []).map(entry => ({ ...entry, kind: "dental" })),
  ].map(entry => {
    const place = (poiData ? dutyPlaceFor(entry, poiData) : null) ??
      (Number.isFinite(entry.lat) && Number.isFinite(entry.lon)
        ? { name: entry.name, lat: entry.lat, lon: entry.lon } : null);
    return { entry, place };
  });
  const center = lastPosition && Date.now() - lastPosition.at < 300000 ? lastPosition : null;
  if (center) {
    for (const item of items) {
      if (item.place) item.distance = distanceMeters(center.lat, center.lon, item.place);
    }
    items.sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity));
  }
  return items;
}

function dutySourceLine() {
  const line = element("p", "出典：", "duty-source");
  dutySources.forEach((source, index) => {
    if (index) line.append("／");
    const link = element("a", source.label);
    link.href = source.url;
    link.target = "_blank";
    link.rel = "noopener";
    line.append(link);
  });
  return line;
}

// かんたんモードで当番医を出す対象日か。出すのは今日か明日の
// 時だけ。それより先の当番日と、過去のデータ（日付をまたいだ
// キャッシュなど）は出さない。
function dutyInShowWindow(dateKey) {
  const relation = dutyDateRelation(dateKey);
  return relation === "today" || relation === "tomorrow";
}

let dutyEntryData = null;

// 当日の当番医が全部受付を終えたか。受付時間（hours）の後ろの時刻
// （終了時刻）を見て、その日いちばん遅い終了を過ぎたら true。
// 時刻が読めない施設が1件でもあれば、隠さない側に倒す。
function dutyReceptionEnded(duty, nowMs = Date.now()) {
  if (dutyDateRelation(duty?.date) !== "today") return false;
  const entries = [...(duty?.medical ?? []), ...(duty?.dental ?? [])];
  if (!entries.length) return false;
  let latestEndMinutes = -1;
  for (const entry of entries) {
    const times = String(entry?.hours ?? "").match(/\d{1,2}:\d{2}/g);
    if (!times?.length) return false;
    const [startHour, startMinute] = times[0].split(":").map(Number);
    const [endHour, endMinute] = times[times.length - 1].split(":").map(Number);
    let endMinutes = endHour * 60 + endMinute;
    // 終了時刻が開始時刻以前なら翌日の受付終了として扱う。
    if (endMinutes <= startHour * 60 + startMinute) endMinutes += 24 * 60;
    if (endMinutes > latestEndMinutes) latestEndMinutes = endMinutes;
  }
  const nowMinutes = Math.floor(((nowMs / 1000 + jst) % daySeconds) / 60);
  return nowMinutes >= latestEndMinutes;
}

async function paintDutyEntry() {
  const entry = $("duty-entry");
  if (!entry) return;
  const paint = ++dutyEntryPaint;
  dutyEntryData = null;
  entry.hidden = simpleMode;
  if (simpleMode) return;

  // 読み込み中も同じボタンの場所を確保する。
  const label = $("duty-entry-label");
  label.textContent = "当番医を読み込み中です。";
  entry.disabled = true;

  const duty = await loadDutyData().catch(() => null);
  if (paint !== dutyEntryPaint) return;
  if (simpleMode || dutyDateRelation(duty?.date) === "past" ||
      (!duty.medical?.length && !duty.dental?.length) || dutyReceptionEnded(duty)) {
    entry.hidden = true;
    return;
  }

  dutyEntryData = duty;
  label.textContent = `${dutyDateLabel(duty.date)}の当番医`;
  entry.disabled = false;
}

async function openDutyEntry() {
  if (simpleMode) return;
  const duty = dutyEntryData;
  if (!duty) return;
  if (dutyDateRelation(duty.date) === "past") {
    void paintDutyEntry();
    return;
  }
  const list = $("duty-view-list");
  const loading = element("p", "当番医を読み込み中です。", "duty-note");
  loading.setAttribute("role", "status");
  list.replaceChildren(loading);
  $("duty-title").replaceChildren(...dutyHeadingChildren(duty.date));
  openDutyView();
  const items = await dutyItems(duty);
  if (list.firstChild !== loading || $("duty-view").hidden) return;
  dutySubjectFilter = "";
  paintDutyList(list, items);
}

$("duty-entry")?.addEventListener("click", openDutyEntry);
document.addEventListener("DOMContentLoaded", paintDutyEntry);

function selectDutyDestination(place) {
  showHomeView();
  if (!data) return;
  showNearby(place);
  $("route-panel").scrollIntoView({ block: "start" });
}

function paintDutyList(block, items) {
  block.replaceChildren();
  block.append(element("p",
    "当番医は変更になることがあります。受診前に電話で確認してください。", "duty-caution"));
  const chips = element("div", undefined, "duty-chips");
  for (const filter of dutySubjectFilters) {
    const chip = button(filter.label, () => {
      dutySubjectFilter = filter.key;
      paintDutyList(block, items);
    }, dutySubjectFilter === filter.key ? "true" : "false");
    chip.classList.add("chip");
    chips.append(chip);
  }
  block.append(chips);
  const list = element("div", undefined, "duty-list");
  const shown = items.filter(({ entry }) => dutySubjectMatches(entry, dutySubjectFilter));
  if (!shown.length) {
    list.append(element("p", "この科目の当番医はありません。", "duty-note"));
  }
  for (const { entry, place, distance } of shown) {
    list.append(dutyEntryNode(entry, place, distance, false));
  }
  block.append(list, dutySourceLine());
}

// 当番医1件の表示。座標があればボタンにして、通常モードは場所の
// 流れ（showNearby）、かんたんモードは大きな行き方表示へつなぐ。
// 座標が無ければ住所だけの静かな表示にする。電話番号（医科は詳細
// ページ経由、歯科は当番表に記載）があれば電話リンクを添え、
// 施設からのお知らせがあればその下に出す。両モードとも施設名・
// 科目・時間・距離・住所・お知らせ・電話を1枚のカードにまとめ、
// 電話はカード内のボタンにする（承認済みプレビュー準拠）。
// 通常モードは施設名の横に地図バッチも置き、その施設だけを地図
// で見られる（ブロック一括の地図ボタンは置かない）。
// かんたんモードは同じカードの考え方で、文字とボタンを大きくする。
function dutyEntryNode(entry, place, distance, simple) {
  function headingNodes() {
    const details = [`${entry.subject}・${entry.hours}`];
    if (Number.isFinite(distance)) details.push(distanceLabel(distance));
    const head = [element("span", entry.name, simple ? "simple-duty-name" : "duty-name")];
    if (simple) {
      if (entry.address) details.push(entry.address);
      head.push(element("span", details.join("・"), "simple-duty-sub"));
    } else {
      head.push(element("span", details.join("・"), "duty-sub"));
      head.push(element("span", entry.address, "duty-addr"));
    }
    return head;
  }

  function phoneLink() {
    const link = element("a", undefined,
      simple ? "simple-duty-tel" : "duty-tel");
    // 番号の途中では折り返さない（かんたんモードの大きい文字では
    // 「電話する」と番号の間でだけ折れるようにする）。
    link.append("電話する ", element("span", entry.phone, "tel-num"));
    link.href = `tel:${entry.phone.replace(/-/g, "")}`;
    return link;
  }

  const card = element("div", undefined, simple ? "simple-duty-entry" : "duty-entry");
  const head = headingNodes();
  if (place) {
    const target = { name: entry.name, label: entry.name, display_name: entry.name, lat: place.lat, lon: place.lon };
    const destinationButton = button("", () => {
      if (simple) void simpleVoiceShowPlace(target, ++simpleVoiceRequest);
      else selectDutyDestination(target);
    });
    destinationButton.append(...head);
    if (simple) {
      destinationButton.classList.add("simple-duty-open-btn");
      card.append(destinationButton);
    } else if (dutyMappable(place)) {
      // 通常モードは施設名の横に地図バッチ（.icon-btn）を置き、その
      // 施設だけを地図に出す。バッチは見出しボタンと兄弟にして
      // （ボタンの中にボタンは入れられない）、伝播も止めるので、
      // カード全体のタップ＝行き方の挙動は壊れない。
      const row = element("div", undefined, "duty-head-row");
      row.append(destinationButton);
      const mapButton = button("", event => {
        event.stopPropagation();
        openDutyMap([{ entry, place }]);
      });
      mapButton.classList.add("icon-btn", "duty-map-btn");
      mapButton.setAttribute("aria-label", `${entry.name}の地図を見る`);
      mapButton.innerHTML = '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-7-5.6-7-11a7 7 0 0 1 14 0c0 5.4-7 11-7 11Z"/><circle cx="12" cy="10" r="2.6"/></svg>';
      row.append(mapButton);
      card.append(row);
    } else {
      card.append(destinationButton);
    }
  } else {
    card.append(...head);
  }
  const tel = entry.phone ? phoneLink() : null;
  const notice = entry.notice
    ? element("p", entry.notice, simple ? "simple-duty-notice" : "duty-notice") : null;
  // カード内は両モードとも「お知らせ→電話ボタン」の順（プレビュー準拠）。
  for (const node of [notice, tel]) {
    if (node) card.append(node);
  }
  return card;
}

