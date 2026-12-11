import { mkdir, readFile, writeFile } from "node:fs/promises";

const publicDir = new URL("../public/", import.meta.url);
const origin = "https://norukuma.com";
const slugs = {
  "通町筋": "tsumachi-suji",
  "桜町バスターミナル": "sakuramachi-bus-terminal",
  "市役所前（熊本）": "shiyakusho-mae",
  "水道町": "suidocho",
  "熊本駅前": "kumamoto-eki-mae",
  "水前寺駅通り": "suizenji-eki-dori",
  "九品寺交差点": "kuhonji-kosaten",
  "味噌天神（電車通り）": "miso-tenjin",
  "交通局前": "kotsukyoku-mae",
  "水前寺公園前（電車通り）": "suizenji-koen-mae",
};

// 対象の読みに現れる仮名だけを変換し、未知の読みはエラーにする。
const kana = {
  あ: "a", い: "i", う: "u", え: "e", お: "o", か: "ka", く: "ku", こ: "ko",
  さ: "sa", し: "shi", す: "su", せ: "se", そ: "so", た: "ta", ち: "chi", つ: "tsu",
  て: "te", と: "to", な: "na", ほ: "ho", ま: "ma", み: "mi", も: "mo",
  や: "ya", ら: "ra", り: "ri", る: "ru", ん: "n", き: "ki", きょ: "kyo",
  じ: "ji", ぜ: "ze", ど: "do", ば: "ba", しょ: "sho", ちょ: "cho", ー: "",
};
const compact = text => text.replaceAll("-", "").replace(/ou|oo/g, "o").replaceAll("uu", "u");
const readingAliases = {
  "tsumachi-suji": "toori-cho-suji",
  "sakuramachi-bus-terminal": "sakuramachi-basu-taminaru",
  "suizenji-eki-dori": "suizenji-eki-tori",
};

function readingMatches(reading, slug) {
  const base = reading.normalize("NFKC").split("(")[0];
  // 指定 URL と読みが異なる表記は、対応する読みを明示して照合する。
  const expected = readingAliases[slug] ?? slug;
  const roman = (base.match(/.[ょ]|./gu) ?? []).map(part => kana[part] ?? "?").join("");
  return compact(roman) === compact(expected);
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
    const list = document.createElement("ul");
    for (const bus of rows.slice(0, 8)) {
      const item = document.createElement("li");
      item.textContent = `${bus.head}方面 · 定刻 ${timeLabel(bus.minute)}`;
      if (bus.predicted !== null) {
        const delay = bus.predicted - bus.scheduled;
        const wait = Math.max(0, Math.ceil((bus.predicted - now) / 60));
        const status = Math.abs(delay) < 60 ? "定刻通り"
          : `約${Math.round(Math.abs(delay) / 60)}分${delay > 0 ? "遅れ" : "早い"}`;
        item.textContent += ` · あと${wait}分 · ${status}`;
      }
      list.append(item);
    }
    board.replaceChildren(list);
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

const targets = Object.entries(slugs).map(([name, slug]) => {
  const stops = data.stops.filter(stop => stop.name === name);
  if (!stops.length) throw new Error(`停留所が見つかりません: ${name}`);
  for (const { yomi } of stops) {
    if (!yomi || !readingMatches(yomi, slug)) {
      throw new Error(`停留所の読みが URL と一致しません: ${name} (${yomi}, ${slug})`);
    }
  }
  return { name, slug, stops, ...stops[0] };
});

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
  const weekdayDestinations = weekday.heads.slice(0, 3).map(([head]) => head).join("、");
  const description = `${name}のバスがあと何分で来るかを表示。主な行き先は${weekdayDestinations}。平日の始発は${weekday.first}、終バスは${weekday.last}です。`;
  const landmarks = [...new Set(Object.values(poi).flat()
    .map(([label, lat, lon]) => [label, distance(target, lat, lon)])
    .sort((a, b) => a[1] - b[1]).map(([label]) => label))].slice(0, 5);
  const weekdaySentence = weekdayDestinations
    ? `平日は${weekdayDestinations}などへ向かうバスがあり、始発は${weekday.first}、終バスは${weekday.last}です。`
    : "平日の運行はありません。";
  const landmarkSentence = landmarks.length ? `停留所の近くには${landmarks.slice(0, 3).join("、")}があります。` : "";
  const nearby = targets.filter(stop => stop !== target)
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
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${url}">
<script type="application/ld+json">${jsonForHtml(structuredData)}</script>
<style>
:root { color-scheme: dark; background: #111; color: #faf7ef; font: 112.5%/1.6 system-ui, sans-serif; }
body { margin: 0 auto; max-width: 42rem; padding: clamp(1rem, 4vw, 1.5rem); overflow-wrap: anywhere; }
.castle-band { background: #090909; border-bottom: 1px solid #514d45; padding: .25rem .75rem; margin-bottom: 1rem; }
.castle-band img { display: block; width: auto; height: 4.5rem; }
h1 { font-size: clamp(1.8rem, 6vw, 2.8rem); line-height: 1.25; margin: 0; }
.reading { color: #ffdc88; font-size: 1.1rem; margin: .3rem 0 1rem; }
.landmarks { color: #c8c2b6; font-size: .85rem; }
h2 { font-size: 1.2rem; margin: 0 0 .6rem; }
h3 { margin: 0; }
h4 { margin: .7rem 0 .25rem; }
section, nav { margin-block: 1.8rem; }
article { background: #1b1a18; border: 1px solid #514d45; border-radius: .65rem; padding: .75rem .9rem; margin-block: .65rem; font-size: .9rem; }
article p, article ul { margin-block: .35rem 0; }
ul { padding-inline-start: 1.35rem; }
li { margin-block: .35rem; }
#live-heading { color: #ffdc88; font-size: 1.5rem; }
#stop-board { background: #211d15; border: 1px solid #ffdc88; border-radius: .75rem; padding: 1rem; font-size: 1.1rem; }
#stop-board ul { margin: 0; padding: 0; list-style: none; }
#stop-board li { margin: 0; padding-block: .45rem; }
#stop-board li + li { border-top: 1px solid #514d45; }
nav, footer { border-top: 1px solid #514d45; padding-top: .85rem; font-size: .9rem; }
a { color: #ffdc88; }
.app { display: inline-block; color: #1b1711; background: #ffdc88; padding: .65rem 1rem; border-radius: .55rem; font-weight: bold; }
</style>
<script src="/stop/stop-board.js" defer></script>
</head>
<body>
<main>
<header>
<div class="castle-band"><img src="/castle-moon-v1.png" alt="" width="560" height="442"></div>
<h1>${escapeHtml(name)}</h1>
<p class="reading">${escapeHtml(yomi)}</p>
<p>${escapeHtml(weekdaySentence + landmarkSentence)}</p>
<p class="landmarks">近くの施設　${landmarks.map(escapeHtml).join("、")}</p>
</header>
<section aria-labelledby="live-heading">
<h2 id="live-heading">バスはあと何分</h2>
<div id="stop-board">この下の時刻表をご覧ください。</div>
</section>
<section>
<h2>時刻表</h2>
${summaries.map(({ first, last, heads }, index) => `<article>
<h3>${["平日", "土曜", "日曜・祝日"][index]}</h3>
<p>始発 ${first} ／ 終バス ${last}</p>
<h4>主な行き先</h4>
<ul>${heads.map(([head, count]) => `<li>${escapeHtml(head)}　${count}本</li>`).join("")}</ul>
</article>`).join("\n")}
</section>
<nav aria-labelledby="near-heading">
<h2 id="near-heading">近くの停留所</h2>
<ul>${nearby.map(stop => `<li><a href="/stop/${stop.slug}/">${escapeHtml(stop.name)}</a></li>`).join("")}</ul>
</nav>
<p><a class="app" href="${origin}/?name=${encodeURIComponent(name)}">アプリでこの停留所を開く</a></p>
</main>
<footer><a href="/">トップページ</a></footer>
<script type="application/json" id="stop-data">${jsonForHtml({ groups, departures, byType, heads: headNames, stopIds, feedTrips })}</script>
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
${targets.map(({ slug }) => `  <url><loc>${origin}/stop/${slug}/</loc></url>`).join("\n")}
</urlset>
`);
console.log(`停留所ページ ${pages.length} 件を生成しました。`);
