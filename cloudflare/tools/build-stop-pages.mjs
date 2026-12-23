import { mkdir, readFile, writeFile } from "node:fs/promises";

const publicDir = new URL("../public/", import.meta.url);
const origin = "https://norukuma.com";
const originalSlugs = [
  "tsumachi-suji",
  "sakuramachi-bus-terminal",
  "shiyakusho-mae",
  "suidocho",
  "kumamoto-eki-mae",
  "suizenji-eki-dori",
  "kuhonji-kosaten",
  "miso-tenjin",
  "kotsukyoku-mae",
  "suizenji-koen-mae",
];

// 対象の読みに現れる仮名だけを変換し、未知の読みはエラーにする。
const kana = {
  あ: "a", い: "i", う: "u", え: "e", お: "o", か: "ka", き: "ki", く: "ku",
  け: "ke", こ: "ko", さ: "sa", し: "shi", す: "su", せ: "se", そ: "so",
  た: "ta", ち: "chi", つ: "tsu", て: "te", と: "to", な: "na", に: "ni",
  ね: "ne", の: "no", は: "ha", ひ: "hi", ふ: "fu", ほ: "ho", ま: "ma",
  み: "mi", む: "mu", め: "me", も: "mo", や: "ya", ゆ: "yu", よ: "yo",
  ら: "ra", り: "ri", る: "ru", ろ: "ro", わ: "wa", ん: "n",
  が: "ga", ぎ: "gi", ぐ: "gu", げ: "ge", ご: "go", ざ: "za", じ: "ji",
  ず: "zu", ぜ: "ze", ぞ: "zo", だ: "da", づ: "zu", で: "de", ど: "do",
  ば: "ba", ぶ: "bu", ぼ: "bo", ぽ: "po",
  きゅ: "kyu", きょ: "kyo", ぎょ: "gyo", しゃ: "sha", しゅ: "shu", しょ: "sho",
  じゃ: "ja", じょ: "jo", ちょ: "cho", びょ: "byo", ー: "", "・": "-",
};
const baseReading = reading => reading.normalize("NFKC").split("(")[0];
const readingAliases = {
  "tsumachi-suji": "torichosuji",
  "sakuramachi-bus-terminal": "sakuramachibasutaminaru",
  "suizenji-eki-dori": "suizenjiekitori",
};

function readingSlug(reading) {
  const parts = baseReading(reading).match(/.[ゃゅょ]|./gu) ?? [];
  return parts.map((part, index) => {
    if (part === "っ") {
      const next = kana[parts[index + 1]];
      if (!next || !/^[bcdfghjkmnprstvwxyz]/.test(next)) {
        throw new Error(`促音を変換できません: ${reading}`);
      }
      return next.startsWith("ch") ? "t" : next[0];
    }
    if (!Object.hasOwn(kana, part)) throw new Error(`仮名を変換できません: ${reading} (${part})`);
    return kana[part];
  }).join("").replace(/ou|oo/g, "o").replaceAll("uu", "u").replace(/mae$|iriguchi$/, "-$&");
}

function runsOn(group, day, weekday) {
  return !group.rem.includes(day) && (group.add.includes(day) ||
    (group.start <= day && day <= group.end && group.mask[weekday] === "1"));
}

function serviceDate(date) {
  return { key: date.toISOString().slice(0, 10).replaceAll("-", ""), weekday: (date.getUTCDay() + 6) % 7 };
}

function timeLabel(minutes) {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

function representativeGroups(groups) {
  const bounds = Object.values(groups).flatMap(group => [group.start, group.end, ...group.add]).filter(Boolean).sort();
  if (!bounds.length) throw new Error("運行日が見つかりません");
  const end = bounds.at(-1);
  const start = bounds[0].replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
  const patterns = [new Map(), new Map(), new Map()];
  for (const date = new Date(start); ; date.setUTCDate(date.getUTCDate() + 1)) {
    const { key, weekday } = serviceDate(date);
    if (key > end) break;
    const active = Object.keys(groups).filter(index => runsOn(groups[index], key, weekday));
    if (!active.length) continue;
    const type = weekday < 5 ? 0 : weekday - 4;
    const regular = active.some(index => {
      const mask = groups[index].mask;
      return type === 0 ? /^[01]{5}00$/.test(mask) : mask[weekday] === "1";
    });
    if (!regular) continue;
    const signature = active.join(",");
    const pattern = patterns[type].get(signature) ?? {
      active, count: 0, operators: new Set(active.map(index => groups[index].slug)).size,
    };
    pattern.count++;
    patterns[type].set(signature, pattern);
  }
  // 事業者が最もそろう日を優先し、その中で最もよくある運行パターンを使う。
  return patterns.map(pattern => [...pattern.values()]
    .sort((a, b) => b.operators - a.operators || b.count - a.count)[0]?.active ?? []);
}

function liveBoard() {
  const { groups, departures, heads, stopIds, feedTrips } = JSON.parse(document.getElementById("stop-data").textContent);
  const board = document.getElementById("stop-board");
  const daySeconds = 86400;
  const jst = 9 * 3600;
  let trips = {};
  let pending = false;

  function departuresOn(start) {
    const { key, weekday } = serviceDate(new Date((start + jst) * 1000));
    return Object.entries(departures).filter(([index]) => runsOn(groups[index], key, weekday))
      .flatMap(([, rows]) => rows.map(([minute, head, stop, tripIdx]) => ({
        minute, head: heads[head], stopId: stopIds[stop], feedTripIds: feedTrips[tripIdx],
        day: key, scheduled: start + minute * 60,
      })));
  }

  function predict(bus, now) {
    for (const id of bus.feedTripIds) {
      const trip = Object.hasOwn(trips, id) ? trips[id] : undefined;
      if (!trip || (trip.date && trip.date !== bus.day) || !(trip.delayAt > 0) || now - trip.delayAt > 180) continue;
      const rawId = bus.stopId.slice(bus.stopId.indexOf(":") + 1);
      const event = trip.stops?.[rawId];
      if (Number.isFinite(event?.dep)) return event.dep;
      const delay = event?.delay ?? trip.delay;
      if (Number.isFinite(delay)) return bus.scheduled + delay;
    }
    return null;
  }

  function candidates(now, midnight) {
    return [...departuresOn(midnight - daySeconds), ...departuresOn(midnight)]
      .map(bus => ({ ...bus, predicted: predict(bus, now) }))
      .filter(bus => bus.predicted === null ? bus.scheduled > now - 3600 : bus.predicted >= now)
      .sort((a, b) => (a.predicted ?? a.scheduled) - (b.predicted ?? b.scheduled));
  }

  function render(rows, now, midnight) {
    if (!rows.length) {
      const tomorrow = departuresOn(midnight + daySeconds).sort((a, b) => a.minute - b.minute)[0];
      board.textContent = tomorrow
        ? `本日の運行は終了しました。翌日の始発は ${timeLabel(tomorrow.minute)}（${tomorrow.head}方面）です。`
        : "本日の運行は終了しました。翌日の始発は時刻表でご確認ください。";
      return;
    }
    const element = (tag, className = "", label = "") => {
      const node = document.createElement(tag);
      node.className = className;
      node.textContent = label;
      return node;
    };
    const next = element("div", "next");
    const following = element("div", "following");
    for (const [index, bus] of rows.slice(0, 3).entries()) {
      const time = timeLabel(bus.minute);
      const wait = bus.predicted === null ? null : Math.max(0, Math.ceil((bus.predicted - now) / 60));
      const head = `${bus.head}方面`;
      if (index === 0) {
        const departure = element("div", "departure");
        departure.append(element("span", wait === null ? "time" : "min", String(wait ?? time)));
        if (wait !== null) departure.append(element("span", "unit", "分"));
        const destination = element("div", "dest");
        destination.append(element("b", "", head), element("span", "", wait === null ? "定刻" : `${time} 発`));
        next.append(departure, destination);
      } else {
        const item = element("div", "following-bus");
        item.append(
          element("span", "", index === 1 ? "そのつぎ " : "さらに "),
          element("b", "", wait === null ? `定刻 ${time}` : `${wait}分`),
          element("br"),
          element("span", "", head),
        );
        following.append(item);
      }
    }
    if (rows.length > 1) board.replaceChildren(next, following);
    else board.replaceChildren(next);
  }

  const midnightInJapan = now => Math.floor((now + jst) / daySeconds) * daySeconds - jst;

  async function refresh() {
    if (document.hidden || pending) return;
    const now = Date.now() / 1000;
    const midnight = midnightInJapan(now);
    const rows = candidates(now, midnight);
    render(rows, now, midnight);
    const ids = [...new Set(rows.filter((bus, index) => index < 8 || bus.scheduled < now && bus.predicted === null)
      .flatMap(bus => bus.feedTripIds))];
    if (!ids.length) return;
    pending = true;
    try {
      const batches = [];
      for (let offset = 0; offset < ids.length; offset += 300) {
        batches.push(ids.slice(offset, offset + 300));
      }
      const snapshots = await Promise.all(batches.map(async batch => {
        const response = await fetch(`/api/rt?trips=${batch.map(encodeURIComponent).join(",")}`, {
          signal: AbortSignal.timeout(12000),
        });
        if (!response.ok || response.headers.has("X-RT-Stale")) throw new Error("予測を取得できません");
        return (await response.json()).trips;
      }));
      trips = Object.assign({}, ...snapshots);
    } catch {
      trips = {};
    } finally {
      pending = false;
    }
    const updated = Date.now() / 1000;
    if (!document.hidden) {
      const currentMidnight = midnightInJapan(updated);
      render(candidates(updated, currentMidnight), updated, currentMidnight);
    }
  }

  document.addEventListener("visibilitychange", refresh);
  setInterval(refresh, 30000);
  refresh();
}

const escapeHtml = value => String(value).replace(/[&<>"']/g, char =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const jsonForHtml = value => JSON.stringify(value).replaceAll("<", "\\u003c");
const readJson = async path => JSON.parse(await readFile(new URL(path, publicDir), "utf8"));
const [data, poi, tripMap] = await Promise.all(["data.json", "poi.json", "trip-map.json"].map(readJson));
if (data.version !== tripMap.version) throw new Error("時刻表と便の対応表の版が一致しません");

const manifest = JSON.parse(await readFile(new URL("stop-pages.json", import.meta.url), "utf8"));
if (new Set(manifest.map(stop => stop.slug)).size !== manifest.length ||
    new Set(manifest.map(stop => stop.name)).size !== manifest.length) {
  throw new Error("停留所名または URL が重複しています");
}
const targets = manifest.map(target => {
  const { name, slug, yomi } = target;
  if (!/^[a-z]+(?:-[a-z]+)*$/.test(slug)) throw new Error(`停留所 URL が無効です: ${slug}`);
  const expected = readingAliases[slug] ?? slug.replaceAll("-", "");
  if (readingSlug(yomi).replaceAll("-", "") !== expected) {
    throw new Error(`停留所の読みが URL と一致しません: ${name} (${yomi}, ${slug})`);
  }
  const stops = data.stops.filter(stop => stop.name === name);
  if (!stops.length) throw new Error(`停留所が見つかりません: ${name}`);
  for (const stop of stops) {
    if (!stop.yomi || baseReading(stop.yomi) !== baseReading(yomi)) {
      throw new Error(`停留所の読みが確定リストと一致しません: ${name} (${stop.yomi}, ${yomi})`);
    }
  }
  return { ...target, stops };
});

// 既存ページでは近隣リンクの候補と同距離時の順序を維持する。
const originalTargets = originalSlugs.map(slug => targets.find(stop => stop.slug === slug));

function distance(from, lat, lon) {
  const radians = Math.PI / 180;
  return Math.sin((lat - from.lat) * radians / 2) ** 2 +
    Math.cos(lat * radians) * Math.cos(from.lat * radians) *
    Math.sin((lon - from.lon) * radians / 2) ** 2;
}

function summarize(rows) {
  const sorted = rows.sort((a, b) => a[0] - b[0]);
  const counts = new Map();
  for (const [, head] of sorted) counts.set(head, (counts.get(head) ?? 0) + 1);
  return {
    first: sorted.length ? timeLabel(sorted[0][0]) : "運行なし",
    last: sorted.length ? timeLabel(sorted.at(-1)[0]) : "運行なし",
    heads: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 8),
  };
}

const stopStyles = `<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif; background: #171410; color: #f5efe2; max-width: 42rem; margin-inline: auto; overflow-wrap: anywhere; }
  .band { position: relative; background: #0d0b08; padding: 18px 20px; overflow: hidden; }
  .band img { position: absolute; right: -30px; top: -18px; width: 210px; height: auto; }
  .brand { font-size: 12px; letter-spacing: .18em; color: #c9a86a; font-weight: 700; position: relative; }
  .stopname { font-size: clamp(32px, 11.3vw, 44px); font-weight: 800; margin-top: 26px; position: relative; }
  .yomi { font-size: 15px; color: #b8ab90; margin-top: 2px; position: relative; }
  .fac { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 14px; position: relative; }
  .fac span { font-size: 12px; border: 1px solid #4a4232; border-radius: 999px; padding: 4px 10px; color: #d9cdb2; background: rgba(255,255,255,.04); }
  .hero { margin: 14px 14px 0; background: #fdfaf2; color: #1d1912; border-radius: 18px; padding: 18px 18px 14px; }
  .hero .lbl { font-size: 13px; font-weight: 700; color: #6b5d3f; }
  .next { display: flex; align-items: baseline; gap: 10px; margin-top: 6px; }
  .next .min { font-size: 64px; font-weight: 800; line-height: 1; }
  .next .unit { font-size: 20px; font-weight: 700; }
  .next .dest { margin-left: auto; text-align: right; }
  .next .dest b { font-size: 19px; display: block; }
  .next .dest span { font-size: 12px; color: #6b5d3f; }
  .following { display: flex; gap: 8px; margin-top: 12px; }
  .following-bus { flex: 1; background: #f1ead8; border-radius: 10px; padding: 8px 10px; font-size: 13px; }
  .following b { font-size: 16px; }
  .card { margin: 12px 14px 0; background: #211d16; border: 1px solid #3a342a; border-radius: 18px; padding: 16px 18px; }
  .card h2 { font-size: 15px; color: #c9a86a; letter-spacing: .08em; margin-bottom: 10px; }
  .row { display: flex; justify-content: space-between; padding: 7px 0; border-bottom: 1px solid #322c22; font-size: 15px; }
  .row:last-child { border-bottom: none; }
  .row .cnt { color: #b8ab90; font-size: 13px; }
  .tt { display: flex; gap: 8px; }
  .tt > div { flex: 1; text-align: center; background: #2a251c; border-radius: 12px; padding: 10px 4px; }
  .tt .k { font-size: 12px; color: #b8ab90; }
  .tt .v { font-size: 20px; font-weight: 800; margin-top: 2px; }
  .cta { display: block; text-decoration: none; margin: 14px; background: #c9a86a; color: #1d1912; text-align: center; font-weight: 800; font-size: 17px; border-radius: 14px; padding: 15px; }
  .foot { text-align: center; font-size: 12px; color: #8a7d63; padding: 4px 0 22px; }
  .departure { display: flex; align-items: baseline; gap: 10px; white-space: nowrap; }
  .next .time { font-size: clamp(32px, 11vw, 56px); font-weight: 800; line-height: 1; }
  .next .dest { min-width: 0; }
  .following-bus { min-width: 0; }
  .row { gap: 8px; }
  .row .cnt { flex-shrink: 0; }
  .card h3 { font-size: 14px; margin-top: 12px; }
  .card ul { padding-inline-start: 1.25em; margin-top: 4px; }
  .description { margin: 12px 20px 0; }
  nav.card li a { display: flex; align-items: center; min-height: 44px; }
  a { color: #c9a86a; }
  .foot a { display: inline-block; margin-top: 4px; }
</style>`;

function stopPage(target) {
  const { name, slug, yomi, stops, lat, lon } = target;
  const groups = {};
  const departures = {};
  const stopIds = stops.map(stop => stop.id);
  const heads = new Map();
  const feedTrips = {};
  for (const [stop, id] of stopIds.entries()) {
    for (const [index, rows] of Object.entries(data.times[id])) {
      if (!rows.length) continue;
      groups[index] = data.groups[index];
      const schedule = departures[index] ??= [];
      for (const [minute, route, head, tripIdx] of rows) {
        const destination = data.heads[head] || data.routes[route] || "行き先未定";
        if (!heads.has(destination)) heads.set(destination, heads.size);
        feedTrips[tripIdx] ??= (tripMap.entries[tripIdx] ?? []).map(([feedTripId]) => feedTripId);
        schedule.push([minute, heads.get(destination), stop, tripIdx]);
      }
    }
  }
  const byType = representativeGroups(groups);
  const headNames = [...heads.keys()];
  const summaries = byType.map(indices => summarize(indices.flatMap(index =>
    departures[index].map(([minute, head]) => [minute, headNames[head]]))));
  const weekday = summaries[0];
  const weekdayDestinations = weekday.heads.filter(([head]) => head !== name).slice(0, 3).map(([head]) => head).join("、");
  const description = `${name}のバスがあと何分で来るかを表示。主な行き先は${weekdayDestinations}。平日の始発は${weekday.first}、終バスは${weekday.last}です。`;
  const landmarks = [...new Set(Object.values(poi).flat()
    .map(([label, lat, lon]) => [label, distance(target, lat, lon)])
    .sort((a, b) => a[1] - b[1]).map(([label]) => label))].slice(0, 5);
  const weekdaySentence = weekdayDestinations
    ? `平日は${weekdayDestinations}などへ向かうバスがあり、始発は${weekday.first}、終バスは${weekday.last}です。`
    : "平日の運行はありません。";
  const landmarkSentence = landmarks.length ? `停留所の近くには${landmarks.slice(0, 3).join("、")}があります。` : "";
  const nearby = (originalTargets.includes(target) ? originalTargets : targets)
    .filter(stop => stop !== target)
    .map(stop => ({ ...stop, distance: distance(target, stop.lat, stop.lon) }))
    .sort((a, b) => a.distance - b.distance).slice(0, 3);
  const title = `${name}のバス あと何分・時刻表 | Kumamoto BusDoko`;
  const url = `${origin}/stop/${slug}/`;
  const structuredData = {
    "@context": "https://schema.org",
    "@type": "BusStop",
    name,
    url,
    geo: { "@type": "GeoCoordinates", latitude: lat, longitude: lon },
  };
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="busdoko-data-version" content="${escapeHtml(data.version)}">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${url}">
<script type="application/ld+json">${jsonForHtml(structuredData)}</script>
${stopStyles}
<script src="/stop/stop-board.js" defer></script>
</head>
<body>
<main>
<header class="band">
<img src="/castle-moon-v1.png" alt="" width="560" height="442">
<div class="brand">KUMAMOTO BUSDOKO</div>
<h1 class="stopname">${escapeHtml(name)}</h1>
<p class="yomi">${escapeHtml(yomi)}</p>
${landmarks.length ? `<div class="fac" aria-label="近くの施設">${landmarks.map(label => `<span>${escapeHtml(label)}</span>`).join("")}</div>` : ""}
</header>
<section class="hero" aria-labelledby="live-heading">
<h2 class="lbl" id="live-heading">つぎのバスは</h2>
<div id="stop-board">この下の時刻表をご覧ください。</div>
</section>
${summaries.map(({ first, last, heads }, index) => `<section class="card">
<h2>時刻表（${["平日", "土曜", "日曜・祝日"][index]}）</h2>
<div class="tt">
<div><div class="k">始発</div><div class="v">${first}</div></div>
<div><div class="k">終バス</div><div class="v">${last}</div></div>
</div>
${index === 0 ? "" : `<h3>主な行き先</h3>
<ul>${heads.map(([head, count]) => `<li>${escapeHtml(head)}　${count}本</li>`).join("")}</ul>`}
</section>`).join("\n")}
<section class="card">
<h2>主な行き先</h2>
<div>
${weekday.heads.slice(0, 5).map(([head, count]) => `<div class="row"><span>${escapeHtml(head)}</span><span class="cnt">${count}本</span></div>`).join("\n")}
</div>
</section>
<p class="description">${escapeHtml(weekdaySentence + landmarkSentence)}</p>
<nav class="card" aria-labelledby="near-heading">
<h2 id="near-heading">近くの停留所</h2>
<ul>${nearby.map(stop => `<li><a href="/stop/${stop.slug}/">${escapeHtml(stop.name)}</a></li>`).join("")}</ul>
</nav>
<a class="cta" href="${origin}/?name=${encodeURIComponent(name)}">アプリで開く（あと何分が自動で更新）</a>
</main>
<footer class="foot">Kumamoto BusDoko ・ のるくま<br><a href="/">トップページ</a></footer>
<script type="application/json" id="stop-data">${jsonForHtml({ groups, departures, byType, heads: headNames, stopIds, feedTrips })}</script>
</body>
</html>
`;
}

function stopIndex() {
  const groups = [
    ["あ行", "あいうえおぁぃぅぇぉ", []],
    ["か行", "かきくけこゕゖ", []],
    ["さ行", "さしすせそ", []],
    ["た行", "たちつてとっ", []],
    ["な行", "なにぬねの", []],
    ["は行", "はひふへほ", []],
    ["ま行", "まみむめも", []],
    ["や行", "やゆよゃゅょ", []],
    ["ら行", "らりるれろ", []],
    ["わ行", "わゐゑをんゎ", []],
  ];
  const byReading = new Intl.Collator("ja");
  for (const { name, slug, yomi } of targets) {
    const reading = baseReading(yomi);
    const initial = reading.normalize("NFD")[0];
    const group = initial && groups.find(([, initials]) => initials.includes(initial));
    if (!group) throw new Error(`五十音の行を判定できません: ${name} (${yomi})`);
    group[2].push({ name, slug, reading });
  }
  const sections = groups.filter(([, , stops]) => stops.length).map(([label, , stops]) => {
    const rows = stops.sort((a, b) => byReading.compare(a.reading, b.reading))
      .map(({ name, slug, reading }) =>
        `<li><a class="row" href="/stop/${slug}/"><div>${escapeHtml(name)}<br><span class="cnt">${escapeHtml(reading)}</span></div></a></li>`);
    return `<section class="card">
<h2>${label}</h2>
<ul>
${rows.join("\n")}
</ul>
</section>`;
  });
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="busdoko-data-version" content="${escapeHtml(data.version)}">
<title>熊本のバス停一覧 | くまもとバスどこ？</title>
<meta name="description" content="熊本のバス停を読み方から探して、各停留所の時刻表やバスがあと何分で来るかを確認できます。">
<link rel="canonical" href="${origin}/stop/">
${stopStyles}
</head>
<body>
<main>
<header class="band">
<img src="/castle-moon-v1.png" alt="" width="560" height="442">
<div class="brand">KUMAMOTO BUSDOKO</div>
<h1 class="stopname">停留所一覧</h1>
</header>
<a class="cta" href="/">トップページ</a>
${sections.join("\n")}
</main>
</body>
</html>
`;
}

const pages = targets.map(target => [target.slug, stopPage(target)]);
for (const [slug, html] of pages) {
  const dir = new URL(`stop/${slug}/`, publicDir);
  await mkdir(dir, { recursive: true });
  await writeFile(new URL("index.html", dir), html);
}
await writeFile(new URL("stop/index.html", publicDir), stopIndex());
await writeFile(new URL("stop/stop-board.js", publicDir), [
  '"use strict";', runsOn, serviceDate, timeLabel, `(${liveBoard})();\n`,
].join("\n\n"));
await writeFile(new URL("sitemap.xml", publicDir), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${origin}/</loc>
    <changefreq>daily</changefreq>
    <priority>1.0</priority>
  </url>
  <url><loc>${origin}/stop/</loc></url>
${targets.map(({ slug }) => `  <url><loc>${origin}/stop/${slug}/</loc></url>`).join("\n")}
</urlset>
`);
console.log(`停留所ページ ${pages.length} 件と一覧 1 件を生成しました。`);
