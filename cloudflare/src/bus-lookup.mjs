// public/js/data.js と同じ分割規則。異なるダイヤの索引を混ぜない。
const bucket = (i, total, count) => Math.floor(i * count / total);
async function loadChunks(read, kind, indices, total, count) {
  const buckets = new Set(indices.map(i => bucket(i, total, count)));
  const result = {};
  const wanted = new Set(indices);
  const pending = [...buckets];
  async function load() {
    while (pending.length) {
      const part = await read('/' + kind + '-chunks/' + kind + '-' + pending.pop() + '.json');
      if (kind === 'times') Object.assign(result, part.times);
      else for (const [key, calls] of Object.entries(part.trips)) {
        if (wanted.has(Number(key))) result[key] = calls;
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, load));
  return result;
}

const normalize = s => s.trim().normalize("NFKC").toLowerCase().replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 96));
const label = s => s.name + (s.pf ? ' ' + s.pf + '番' : '');
const agencyNames = { dentetsu: '熊本電鉄', kumabus: '熊本バス', sankobus: '産交バス', toshibus: '熊本都市バス' };
const missing = 'バス停・施設が見つかりません。熊本市とその周辺を含む収録地域のバスが対象です。バス停名の一部や読み、近くの施設の正式名で探し直してください。';
const meters = ([x, y], [u, v]) => Math.hypot((x - u) * 111000, (y - v) * 93400);
const placeId = p => 'poi:' + p[1] + ',' + p[2] + ':' + normalize(p[0]);
const placeLabel = p => p[0] + (p[3] ? ' ' + p[3] : '');
// 内部IDは利用者向け本文には出さず、機械処理用に structuredContent へ分離する。
const stopEntry = s => ({ id: s.id, name: s.name });
const placeEntry = p => ({ id: placeId(p), name: p[0] });
function structuredOf(stops = [], places = []) {
  const out = {};
  if (stops.length) out.stops = stops;
  if (places.length) out.places = places;
  return Object.keys(out).length ? out : undefined;
}

function page(items, offset) {
  const rows = items.slice(offset, offset + 20);
  const next = offset + rows.length;
  const more = next < items.length ? '。search_stopsで続きはoffset=' + next : '';
  return { rows, count: '全' + items.length + '件、残り' + Math.max(0, items.length - next) + '件' + more };
}

const stopAliases = new Map([
  [normalize('桜町BT'), '桜町バスターミナル'],
  [normalize('熊駅'), '熊本駅前'],
  [normalize('熊本駅'), '熊本駅前'],
]);

async function resolve(query, lite, read, search = false, offset = 0) {
  const { stops } = lite;
  let key = normalize(query);
  const id = stops.find(s => s.id === query);
  if (id && !search) return { matches: [id] };
  let exact = id ? [id] : stops.filter(s => normalize(s.name) === key);
  const { geo } = await read('/stops-geo.json');
  const hasGeo = s => Number.isFinite(geo[s.index]?.[0]) && Number.isFinite(geo[s.index]?.[1]);

  async function stopList(items, title) {
    const { rows, count } = page(items, offset);
    const { heads } = await read('/stops-routes.json');
    const times = await loadChunks(read, 'times', rows.map(s => s.index), stops.length, lite.chunkCount);
    const lines = rows.map(s => {
      const directions = new Set();
      for (const trips of Object.values(times[s.id] || {})) {
        for (const [, , head] of trips) if (heads[head]) directions.add(heads[head]);
      }
      const direction = [...directions].slice(0, 2).join('・') || '不明';
      const distance = s.distance === undefined ? '' : ' 約' + s.distance + 'm';
      return label(s) + distance + ' ' + agencyNames[s.agency] + '｜' + direction + '｜' + (hasGeo(s) ? geo[s.index].join(',') : '不明');
    });
    return { text: [title + count + (rows.length ? '（会社｜方面例｜緯度・経度）' : ''), ...lines].join('\n'), stops: rows };
  }

  const byId = key.startsWith('poi:');
  const found = id ? [] : Object.values(await read('/poi.json')).flat()
    .filter(p => byId ? placeId(p) === key : normalize(p[0]) === key);
  const places = [...new Map(found.map(p => [placeId(p), p])).values()];
  if (places.length > 1) {
    const { rows, count } = page(places, offset);
    const lines = rows.map(p => {
      const point = [p[1], p[2]];
      let nearest, distance = Infinity;
      for (const s of stops) {
        const d = meters(point, geo[s.index]);
        if (d < distance) {
          nearest = s;
          distance = d;
        }
      }
      return placeLabel(p) + ' 最寄り ' + nearest.name + ' 約' + Math.round(distance) + 'm';
    });
    const stopsInfo = exact.length ? await stopList(exact, '同名のバス停はバス停IDで選んでください。') : null;
    return { info: ['同名の施設が複数あります。施設IDで選んでください。' + count, ...lines].join('\n') +
        (stopsInfo ? '\n' + stopsInfo.text : ''),
      structured: structuredOf(stopsInfo ? stopsInfo.stops.map(stopEntry) : [], rows.map(placeEntry)) };
  }
  // 既存の施設検索を優先し、別名の参照先が消えた場合は元の入力で検索する。
  const alias = stopAliases.get(key);
  if (!exact.length && !places.length && alias) {
    const target = normalize(alias);
    exact = stops.filter(s => normalize(s.name) === target);
    if (exact.length) key = target;
  }
  const findCandidates = () => stops.filter(s => normalize(s.name).includes(key) || normalize(s.yomi || '').includes(key));
  let candidates;
  if (!search && !exact.length && !places.length && !byId && [...key].length >= 2) {
    // ページ分割や末尾を削った候補提示より前に、読みで一致した分も含めて全件を判定する。
    candidates = findCandidates();
    const name = candidates.length && normalize(candidates[0].name);
    if (name && name.startsWith(key) && candidates.every(s => normalize(s.name) === name)) exact = candidates;
  }
  // 同じターミナル内ののりばはまとめ、離れた地点は利用者に確認する。
  if (!id && !exact.every(hasGeo)) {
    const list = await stopList(exact, '位置を確認できないバス停があります。IDで選んでください。');
    return { info: list.text, structured: structuredOf(list.stops.map(stopEntry)) };
  }
  const apart = !id && exact.some(a => exact.some(b => meters(geo[a.index], geo[b.index]) >= 300));
  if (!search && exact.length && !apart) return { matches: exact };
  if (exact.length && (id || places.length || apart)) {
    const title = apart ? '同名のバス停が300m以上離れています。IDで選んでください。' : '';
    const facility = places.length ? '\n同名の施設もあります。名前だけならバス停を優先します。\n' + places.map(placeLabel).join('\n') : '';
    const list = await stopList(exact, title);
    return { info: list.text + facility,
      structured: structuredOf(list.stops.map(stopEntry), places.map(placeEntry)) };
  }
  if (places.length) {
    const p = places[0];
    const nearby = [];
    let nearest;
    for (const stop of stops) {
      const distance = meters(geo[stop.index], [p[1], p[2]]);
      if (!nearest || distance < nearest.distance) nearest = { stop, distance };
      if (Math.round(distance) <= 800) nearby.push({ ...stop, distance: Math.round(distance) });
    }
    nearby.sort((a, b) => a.distance - b.distance);
    if (!nearby.length) {
      const hint = nearest ? '参考：最寄りの収録バス停は' + label(nearest.stop) + '（直線約' + Math.round(nearest.distance) + 'm）です。' : '';
      return { info: placeLabel(p) + 'の800m以内に収録されたバス停がありません。' + hint,
        structured: structuredOf([], [placeEntry(p)]) };
    }
    if (!search) return { matches: nearby, place: p };
    const list = await stopList(nearby, placeLabel(p) + 'からの直線距離（800m以内）');
    return { info: list.text, structured: structuredOf(list.stops.map(stopEntry), [placeEntry(p)]) };
  }
  if (byId) return { info: missing };
  candidates ??= findCandidates();
  // 路線数の多い（主要な）バス停を前に出し、目当てが最初の20件に入りやすくする（呼び直しの節約）。
  const rank = s => {
    const name = normalize(s.name), yomi = normalize(s.yomi || '');
    return name.startsWith(key) ? 0 : yomi.startsWith(key) ? 1 : name.includes(key) ? 2 : 3;
  };
  if (candidates.length > 20) {
    const { stopRoutes } = await read('/stops-routes.json');
    const popularity = s => (stopRoutes[s.index] || []).length;
    candidates.sort((a, b) => popularity(b) - popularity(a) || rank(a) - rank(b) ||
      normalize(a.name).length - normalize(b.name).length || a.index - b.index);
  }
  if (!candidates.length && key.length >= 4) {
    const prefix = key.slice(0, -1);
    candidates.push(...stops.filter(s => normalize(s.name).startsWith(prefix) || normalize(s.yomi || '').startsWith(prefix)));
  }
  if (!candidates.length) return { info: missing };
  const list = await stopList([...new Set([...exact, ...candidates])], search ? '' : missing + '正式名またはIDを指定してください。候補 ');
  return { info: list.text, structured: structuredOf(list.stops.map(stopEntry)) };
}

function running(group, day) {
  return !group.rem.includes(day.key) && (group.add.includes(day.key) ||
    (day.key >= group.start && day.key <= group.end && group.mask[day.weekday] === '1'));
}

// 内閣府の祝日・休日（振替休日・国民の休日を含む）。収録年を延ばす際に更新する。
// https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html
// tools/build-holidays.mjs で生成
const holidays = new Set([
  "20250101", "20250113", "20250211", "20250223", "20250224", "20250320",
  "20250429", "20250503", "20250504", "20250505", "20250506", "20250721",
  "20250811", "20250915", "20250923", "20251013", "20251103", "20251123",
  "20251124",
  "20260101", "20260112", "20260211", "20260223", "20260320", "20260429",
  "20260503", "20260504", "20260505", "20260506", "20260720", "20260811",
  "20260921", "20260922", "20260923", "20261012", "20261103", "20261123",
  "20270101", "20270111", "20270211", "20270223", "20270321", "20270322",
  "20270429", "20270503", "20270504", "20270505", "20270719", "20270811",
  "20270920", "20270923", "20271011", "20271103", "20271123",
  "20280101", "20280110", "20280211", "20280223", "20280320", "20280429",
  "20280503", "20280504", "20280505", "20280717", "20280811", "20280918",
  "20280922", "20281009", "20281103", "20281123",
]);

function covers(g, key) {
  return (g.start <= key && key <= g.end) || g.add.includes(key) || g.rem.includes(key);
}

// 曜日区分で絞る前の暦日で調べ、全社未収録の日も拾う。
function coverageGaps(dates, groups) {
  const format = key => Number(key.slice(4, 6)) + '月' + Number(key.slice(6)) + '日';
  let gaps = '', first, last;
  for (let t = dates[0].start; t <= dates.at(-1).start; t += 86400) {
    const key = timestamp(t).slice(0, 10).replaceAll('-', '');
    if (!groups.some(g => covers(g, key))) {
      first ??= key;
      last = key;
    } else if (first) {
      gaps += '（' + format(first) + (first === last ? '' : '〜' + format(last)) + 'は収録なし）';
      first = undefined;
    }
  }
  return gaps;
}

function calendar(now, groups, type, specified) {
  const midnight = Math.floor((now + 32400) / 86400) * 86400 - 32400;
  const days = [];
  let first = type ? 0 : -1, last = type ? 21 : 7;
  if (specified) {
    const iso = specified.slice(0, 4) + '-' + specified.slice(4, 6) + '-' + specified.slice(6);
    first = last = (Date.parse(iso + 'T00:00:00+09:00') / 1000 - midnight) / 86400;
    if (!Number.isInteger(first) || first < 0) return [];
  }
  for (let n = first; n <= last; n++) {
    const start = midnight + n * 86400;
    const date = new Date((start + 32400) * 1000);
    const weekday = (date.getUTCDay() + 6) % 7;
    const key = date.toISOString().slice(0, 10).replaceAll('-', '');
    const holiday = holidays.has(key);
    const category = holiday || weekday === 6 ? '日祝' : weekday === 5 ? '土曜' : '平日';
    if (specified ? key !== specified : type && category !== type) continue;
    // 祝日も実際の運行は各社の曜日設定と追加・運休指定に従う。
    const covered = new Set(groups.filter(g => covers(g, key)).map(g => g.slug));
    if (covered.size) days.push({ start, weekday, key, category, covered, label: holiday ? '祝' : '月火水木金土日'[weekday] });
  }
  return days;
}

// 同じ便は一行にまとめ、毎週同じなら曜日だけ、例外があれば実際の運行日を表示。
function serviceLabel(days, service) {
  if (service.length === days.length) return '';
  const excluded = days.filter(d => !service.includes(d));
  const labels = new Set(service.map(d => d.label));
  const regular = days.every(d => labels.has(d.label) === service.includes(d));
  if (regular && !labels.has('祝')) return '【' + [...labels].join('・') + '】';
  const format = dates => dates.map(d => d.key + '(' + d.label + ')').join('・');
  return excluded.length < service.length ? '【' + format(excluded) + 'を除く】' : '【' + format(service) + 'のみ】';
}

const pad = n => String(n).padStart(2, '0');
const clock = m => pad(Math.floor(m / 60)) + ':' + pad(m % 60);
function timestamp(seconds) {
  return new Date((seconds + 32400) * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

// 検索期間外で終了した会社も含め、運行日・運休の例外指定まで確認する。
function coverageNotice(agencies, groups, now) {
  const limit = timestamp(now + 7 * 86400).slice(0, 10).replaceAll('-', '');
  const notes = [];
  for (const agency of agencies) {
    let last = '';
    for (const group of groups) {
      if (group.slug !== agency) continue;
      if (group.end > last) last = group.end;
      for (const key of [...group.add, ...group.rem]) if (key > last) last = key;
    }
    if (last >= limit) continue;
    const company = agencyNames[agency] || agency;
    const date = last && last.slice(0, 4) + '年' + Number(last.slice(4, 6)) + '月' + Number(last.slice(6)) + '日より後の';
    notes.push(company + 'は' + date + '時刻表データがありません。');
  }
  return notes.join('');
}

async function realtime(env, read) {
  try {
    const store = env.RT_STORE.get(env.RT_STORE.idFromName('global'));
    // swr=1: 手元の写しがあれば取り込みの完了を待たずに受け取る
    // （初回の取り込み待ちを避ける）。対応表の読み込みも並行させる。
    const [res, map] = await Promise.all([
      store.fetch(new Request('https://rt.internal/api/rt?swr=1')),
      read('/trip-map.json'),
    ]);
    if (!res.ok || res.headers.get('X-RT-Stale')) return null;
    const { trips } = await res.json();
    const { entries } = map;
    return { trips, entries };
  } catch {
    return null;
  }
}

// 車両位置の更新時刻ではなく TripUpdate 自体の時刻で鮮度を判断する。
function fresh(live, now) {
  return live && live.delayAt <= now && live.delayAt >= now - 180;
}

function prediction(rt, bus, now) {
  for (const [id, sequences] of rt?.entries[bus.trip] || []) {
    const live = rt.trips?.[id];
    if (!fresh(live, now) || live.delayDate !== bus.day.key) continue;
    const seq = sequences?.[bus.position] ?? bus.position + 1;
    const raw = bus.stop.id.split(':')[1];
    const bySeq = live.sequence?.[seq];
    const byStop = live.stops?.[raw];
    const event = bySeq && (!bySeq.stopId || bySeq.stopId === raw) ? bySeq :
      (byStop?.seq == null || byStop.seq === seq ? byStop : null);
    // 到着情報だけの停留所では停車時間を判断できない。
    const delay = event ? event.depDelay : live.delay;
    const at = event?.dep ?? (Number.isFinite(delay) ? bus.scheduled + delay : NaN);
    if (Number.isFinite(at)) {
      const seconds = at - bus.scheduled;
      const length = Math.abs(seconds);
      let status = '定刻通り';
      if (length >= 60) status = Math.round(length / 60) + '分' + (seconds > 0 ? '遅れ' : '早い');
      else if (length > 0) status = length + '秒' + (seconds > 0 ? '遅れ' : '早着');
      return { at, status: status + '（運行情報 ' + timestamp(live.delayAt) + '）' };
    }
  }
  return { at: bus.scheduled };
}

// 循環便では同じ乗車地点に戻る前の区間だけを案内する。
function alight(calls, position, targets, origins, times, group, trip) {
  let closest;
  for (let i = position + 1; i < calls.length; i++) {
    const [index, minute, noDrop] = calls[i];
    if (noDrop !== 1 && targets.has(index)) {
      const candidate = targets.get(index);
      if (candidate.distance == null) return candidate;
      if (!origins.has(index) && (!closest || candidate.distance < closest.distance)) closest = candidate;
    }
    const origin = origins.get(index);
    if (origin && minute > calls[position][1] &&
        times[origin.id][group]?.some(row => row[3] === trip && row[0] === minute)) break;
  }
  return closest;
}

export async function lookup(env, url, name, args, now) {
  if ([args.query, args.stop, args.destination].some(value => value && /市電|路面電車/.test(value))) {
    return { text: '熊本のバス専用です。市電（路面電車）は案内できません。バスを調べる場合はバス停名や施設名を指定してください。' };
  }
  let version;
  // 1回の呼び出しの中では、同じファイルは1回だけ読む（版の照合は
  // 最初の読み込みで行う）。以前は一部のファイルだけが対象で、
  // stops-routes.json などが二重に取得されていた。
  const shared = new Map();
  function read(path) {
    if (!shared.has(path)) shared.set(path, load(path));
    return shared.get(path);
  }
  async function load(path) {
    const response = await env.ASSETS.fetch(new Request(new URL(path, url)));
    if (!response.ok) throw new Error(path);
    const data = await response.json();
    // 運賃表は版を dataVersion で持つため、汎用の version 照合から外し、運賃側で照合する。
    if (version && path !== '/poi.json' && !path.startsWith('/fares') && data.version !== version) throw new Error('version');
    return data;
  }
  const lite = await read('/stops-lite.json');
  version = lite.version;
  // 後で必ず要る索引は、バス停の解決と並行して先読みし、初回の
  // 順番待ちを減らす。先読みの失敗は、実際に使う所で改めて投げる。
  for (const path of ['/stops-geo.json', '/stops-routes.json', '/poi.json']) read(path).catch(() => {});
  // 運賃は GTFS の運賃表から「金額が1つに定まるペアだけ」を収録した
  // fares-index / fares-buckets を引く（Web 版の fareTo と同じ引き方）。
  // 版が時刻表と食い違う表や、確定しないペアでは何も出さない（推測で出さない）。
  let fareIndexPromise = null;
  const fareBuckets = new Map();
  function loadFareIndex() {
    fareIndexPromise ??= (async () => {
      try {
        const index = await read('/fares-index.json');
        return index?.zones && !(index.dataVersion && version && index.dataVersion !== version) ? index : null;
      } catch { return null; }
    })();
    return fareIndexPromise;
  }
  async function farePrice(route, origin, drop) {
    const index = await loadFareIndex();
    if (!index) return undefined;
    const oz = index.zones[origin.index], dz = index.zones[drop.index];
    if (!(oz >= 0) || !(dz >= 0)) return undefined;
    const number = oz % index.bucketCount;
    if (!fareBuckets.has(number)) {
      fareBuckets.set(number, (async () => {
        try {
          const bucketData = await read('/fares-buckets/fares-' + number + '.json');
          return bucketData?.dataVersion === index.dataVersion ? bucketData : null;
        } catch { return null; }
      })());
    }
    const bucketData = await fareBuckets.get(number);
    if (!bucketData) return undefined;
    const over = bucketData.over?.[route]?.[oz];
    if (over && dz in over) return over[dz] > 0 ? over[dz] : undefined;
    return bucketData.base?.[oz]?.[dz];
  }
  const stops = lite.stops;
  stops.forEach((s, index) => { s.index = index; });
  if (name === 'search_stops') {
    const found = await resolve(args.query, lite, read, true, args.offset);
    return { text: found.info, structured: found.structured };
  }
  const origin = await resolve(args.stop, lite, read);
  if (!origin.matches) return { text: origin.info, structured: origin.structured };
  const origins = new Map(origin.matches.map(s => [s.index, s]));
  let targets, destPlace;
  if (args.destination) {
    const dest = await resolve(args.destination, lite, read);
    if (!dest.matches) return { text: dest.info, structured: dest.structured };
    targets = new Map(dest.matches.map(s => [s.index, s]));
    destPlace = dest.place;
  }
  // 解決したバス停・施設のIDは structuredContent で保持する。バス停は本文に実際に載る分だけに絞り、トークンの無駄を避ける。
  const byEntry = stops => {
    const unique = [...new Map(stops.map(s => [s.id, s])).values()];
    return unique.length === 1 ? [{ id: unique[0].id }] : unique.map(stopEntry);
  };
  const resolvedPlaces = [origin.place, destPlace].filter(Boolean).map(placeEntry);
  const originStructured = structuredOf(byEntry(origin.matches), resolvedPlaces);

  const { groups, routes, heads, stopRoutes } = await read('/stops-routes.json');
  const agencies = new Set(origin.matches.map(s => s.agency));
  const days = calendar(now, groups.filter(g => agencies.has(g.slug)), args.day, args.date);
  const notice = name === 'timetable' ? '' : coverageNotice(agencies, groups, now);
  const incomplete = '確認できた範囲では該当がありませんでした。' + notice;
  if (!days.length && notice) return { text: incomplete, structured: originStructured };
  if (!days.length && args.date) return { text: args.date + 'の時刻表データがありません。', structured: originStructured };
  if (!days.length) return { text: '対象日の時刻表データがありません。', structured: originStructured };
  const times = await loadChunks(read, 'times', [...origins.keys()], stops.length, lite.chunkCount);
  const allowed = targets && new Set([...targets.keys()].flatMap(i => stopRoutes[i]));
  // 時刻表は時間帯で絞って返す（応答のトークン節約）。hour 指定時はその前後1時間、無指定時は今の時台の前後1時間。
  let ttWindow = null, center = args.hour;
  if (name === 'timetable') {
    if (center === undefined) {
      center = new Date((now + 32400) * 1000).getUTCHours();
      if (center < 4) center += 24;
    }
    ttWindow = [Math.max(0, center - 1), Math.min(29, center + 1)];
  }
  const rows = [];
  for (const stop of origins.values()) {
    for (const [group, departures] of Object.entries(times[stop.id])) {
      const service = days.filter(day => running(groups[group], day));
      if (!service.length) continue;
      const note = args.day ? serviceLabel(days, service) : '';
      for (const [minute, route, head, trip] of departures) {
        if (allowed && !allowed.has(route)) continue;
        if (!ttWindow && args.hour !== undefined && Math.floor(minute / 60) !== args.hour) continue;
        const line = routes[route].split('：')[0] + ' ' + heads[head] + '行';
        rows.push({ minute, line, route, trip, stop, service, group, note });
      }
    }
  }
  if (name === 'timetable') {
    const coverage = [];
    for (const agency of agencies) {
      const dates = days.filter(d => d.covered.has(agency));
      const period = args.date && dates.length ? args.date : dates.length ? dates[0].key + '〜' + dates.at(-1).key +
        coverageGaps(dates, groups.filter(g => g.slug === agency)) : '収録なし';
      coverage.push((agencyNames[agency] || agency) + ' ' + period);
    }
    rows.sort((a, b) => a.minute - b.minute);
    // 同じ時刻・系統・バス停の行は、運行日を合わせて1行にまとめる（日付違いの繰り返しを消す）。
    const byKey = new Map();
    for (const r of rows) {
      const key = r.minute + '|' + r.line + '|' + r.stop.index;
      const prev = byKey.get(key);
      if (!prev) byKey.set(key, { ...r, daysSet: new Set(r.service) });
      else for (const d of r.service) prev.daysSet.add(d);
    }
    const ttAll = [...byKey.values()].map(r => {
      const service = days.filter(d => r.daysSet.has(d));
      return { ...r, note: serviceLabel(days, service) };
    });
    let shown = ttAll.filter(r => {
      const h = Math.floor(r.minute / 60);
      return h >= ttWindow[0] && h <= ttWindow[1];
    });
    let fallback = false;
    if (!shown.length && ttAll.length) {
      // 窓の中に便が無い時は行き止まりにせず、窓の中心に近い便を少しだけ出す。
      const centerMin = (ttWindow[0] + ttWindow[1] + 1) * 30;
      shown = [...ttAll].sort((a, b) => Math.abs(a.minute - centerMin) - Math.abs(b.minute - centerMin))
        .slice(0, 10).sort((a, b) => a.minute - b.minute);
      fallback = true;
    }
    const start = args.offset || 0;
    const page = shown.slice(start, start + 150);
    // 同名の別のりばは停留所名だけを見出しにまとめ、番号は各行に残す。
    const first = page[0]?.stop;
    const sameStop = first && page.every(r => r.stop.id === first.id);
    const sameName = first && page.every(r => r.stop.name === first.name);
    const commonStop = sameStop ? label(first) : sameName ? first.name : '';
    const commonNote = page.length && page.every(r => r.note === page[0].note) ? page[0].note : '';
    const result = page.map(r => {
      const tomorrow = r.minute >= 1440 ? '（＝翌日' + clock(r.minute - 1440).slice(1) + '）' : '';
      const boarding = sameStop ? '' : sameName ? (r.stop.pf ? ' ' + r.stop.pf + '番' : '') : ' ' + label(r.stop);
      return clock(r.minute) + tomorrow + ' ' + r.line + boarding + (commonNote ? '' : r.note);
    });
    const next = start + page.length;
    if (next < shown.length) result.push('続きは hour=' + center + ' offset=' + next + ' を指定してください');
    if (start > 0 && !page.length) result.push('これ以上、続きの便はありません');
    const title = args.date ? args.date + ' ' + days[0].category : args.day;
    const heading = title + '（' + coverage.join('、') + '）' +
      (args.date ? '' : '期間内の運行日を統合・') + '終日' + ttAll.length + '件' +
      (commonStop ? ' ' + commonStop : '') + commonNote;
    const counts = fallback ? '指定の時間帯は0件・近い時間帯から' + shown.length + '件' : 'この時間帯は' + shown.length + '件';
    const note = ttWindow[0] + '〜' + ttWindow[1] + '時台：' + counts + '。' +
      (ttAll.length ? '他の時間帯は hour（0〜29）で指定してください' : args.date ? '別の日付（date）を試してください' : '別の曜日区分（day）を試してください');
    return { text: heading + '\n' + note + '\n' + (result.join('\n') || '該当便なし'),
      structured: structuredOf(byEntry(page.map(r => r.stop)), resolvedPlaces) };
  }
  const rt = await realtime(env, read);
  const direct = name === 'direct_routes';
  const pending = new Map();
  const trips = {};
  if (direct) {
    // 更新のある便は現在時刻を下限にして先に予測し、時刻表順の打ち切りから守る。
    for (const row of rows) {
      const live = rt?.entries[row.trip]?.some(([id]) => {
        const update = rt.trips?.[id];
        return fresh(update, now) && row.service.some(day => day.key === update.delayDate);
      });
      const earliest = live ? now - 2 * 3600 : now;
      row.service = row.service.filter(d => d.start + row.minute * 60 >= earliest);
      const day = row.service[0];
      row.first = day ? (live ? now : day.start + row.minute * 60) : Infinity;
      if (!day) continue;
      const key = bucket(row.trip, lite.tripCount, lite.tripChunkCount);
      if (!pending.has(key)) pending.set(key, []);
      pending.get(key).push(row.trip);
    }
    rows.sort((a, b) => a.first - b.first);
  } else {
    // 運行情報で順番が変わる可能性がある。
    const needed = rows.filter(r => targets || rt?.entries[r.trip]?.some(([id]) => rt.trips?.[id]));
    Object.assign(trips, await loadChunks(read, 'trips', needed.map(r => r.trip), lite.tripCount, lite.tripChunkCount));
  }
  const buses = [];
  for (const row of rows) {
    const { trip, stop, minute, group } = row;
    if (direct) {
      if (row.first === Infinity || (buses.length >= 5 && row.first > buses[4].at)) break;
      const key = bucket(trip, lite.tripCount, lite.tripChunkCount);
      if (pending.has(key)) {
        Object.assign(trips, await loadChunks(read, 'trips', pending.get(key), lite.tripCount, lite.tripChunkCount));
        pending.delete(key);
      }
    }
    const calls = trips[trip];
    const position = calls?.findIndex(([i, t]) => i === stop.index && t === minute);
    if (position === -1 || (targets && !calls)) continue;
    const drop = targets && alight(calls, position, targets, origins, times, group, trip);
    if (targets && !drop) continue;
    for (const day of row.service) {
      const scheduled = day.start + minute * 60;
      const { at, status } = prediction(rt, { trip, stop, position, scheduled, day }, now);
      if (at < now) continue;
      buses.push({ at, scheduled, status, stop, line: row.line, route: row.route, drop });
    }
    if (direct && buses.length >= 5) {
      buses.sort((a, b) => a.at - b.at);
      buses.length = 5;
    }
  }
  buses.sort((a, b) => a.at - b.at);
  if (!buses.length && notice) return { text: incomplete, structured: originStructured };
  if (!buses.length && days.at(-1).start + 86400 <= now) return { text: '対象日の時刻表データがありません。', structured: originStructured };
  const range = '検索期限 ' + days.at(-1).key + '営業日まで';
  if (!buses.length) return { text: range + (targets ? 'に直通便はありません。出発地の近く、または到着地の近くの別のバス停に広げてみますか？' : 'に該当便はありません。'), structured: originStructured };
  const shown = buses.slice(0, 5);
  // 運賃は直通便（降車バス停が決まっている便）だけに、確定できる場合のみ付ける。
  const fares = direct
    ? await Promise.all(shown.map(b => b.drop ? farePrice(b.route, b.stop, b.drop).catch(() => undefined) : undefined))
    : [];
  // 全便の運賃が同じ額で確定する時は、先頭にも1行でまとめる。各行の末尾の
  // 運賃だけでは、ChatGPT のまとめの回答で落ちやすいため。一部でも確定
  // しない便や額の違う便がある時は付けない（誤ったまとめを出さない）。
  const fareSummary = direct && shown.length > 0 && fares.length === shown.length &&
    fares.every(f => f != null) && fares.every(f => f === fares[0]) ? fares[0] : null;
  const distances = new Map();
  const scheduled = shown.map(b => timestamp(b.scheduled));
  const sameDate = scheduled.every(t => t.slice(0, 10) === scheduled[0].slice(0, 10));
  const lines = shown.map((b, i) => {
    if (b.stop.distance != null) distances.set(b.stop.id, [label(b.stop), b.stop.distance]);
    const minutes = Math.ceil((b.at - now) / 60);
    const estimate = b.status ? ' 見込み ' + timestamp(b.at) + ' あと' + minutes + '分 ' + b.status
      : ' 予定まで' + minutes + '分・遅れ不明';
    const drop = b.drop ? ' → 降車 ' + label(b.drop) + (b.drop.distance == null ? '' : '（施設まで直線約' + b.drop.distance + 'm）') : '';
    const fare = fares[i] ? ' 運賃 ' + fares[i] + '円' : '';
    const departure = sameDate && i > 0 ? '同日' + scheduled[i].slice(10) : scheduled[i];
    return '予定 ' + departure + ' 乗車 ' + label(b.stop) + ' ' + b.line + drop + estimate + fare;
  });
  if (distances.size) {
    const stops = [...distances.values()].map(([stop, distance]) => stop + ' 約' + distance + 'm');
    lines.push('施設からの直線距離：' + stops.join('、') + '。徒歩時間は含みません。');
  }
  return { text: (fareSummary != null ? '運賃は全便' + fareSummary + '円\n' : '') + lines.join('\n') + (notice ? '\n一覧はデータがある範囲の分です。' + notice : ''),
    structured: structuredOf(byEntry(buses.slice(0, 5).flatMap(b => b.drop ? [b.stop, b.drop] : [b.stop])), resolvedPlaces) };
}
