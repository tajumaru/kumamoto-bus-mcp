import { readFile, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const origin = "https://roasso-k.com";
const venue = "えがお健康スタジアム";
const dayMs = 86_400_000;
const slugs = new Map([
  ["ツエーゲン金沢", "kanazawa"], ["FC琉球", "ryukyu"],
  ["ギラヴァンツ北九州", "kitakyushu"], ["レノファ山口FC", "yamaguchi"],
  ["FC大阪", "osaka"], ["レイラック滋賀", "shiga"],
]);
const dateKey = date => date.toISOString().slice(0, 10);
const time = value => value.replace(/^0(?=\d:)/, "");
const MAX_PAGES = 8;
const nochange = { outcome: "nochange" };

function decodeEntities(text) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, code) => {
    if (!code.startsWith("#")) return named[code] ?? entity;
    const point = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return point <= 0x10ffff ? String.fromCodePoint(point) : entity;
  });
}

export function htmlText(html) {
  return decodeEntities(html
    .replace(/<!--[\s\S]*?-->|<(script|style|nav|footer)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(?:br\b[^>]*|\/?(?:p|div|li|h[1-6]|tr|td)\b[^>]*)>/gi, "\n")
    .replace(/<[^>]*>/g, ""))
    .replace(/\r/g, "")
    .replace(/[^\S\n]+/g, " ")
    .trim();
}

function articlePath(href) {
  return href.match(/^(?:https:\/\/roasso-k\.com)?(\/news\/\d+)$/)?.[1];
}

function links(html) {
  return Array.from(html.matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi),
    ([, double, single, bare, body]) => ({
      path: articlePath(decodeEntities(double ?? single ?? bare).replace(/^[“”]|[“”]$/g, "")),
      label: htmlText(body).replace(/\s+/g, " "),
    })).filter(link => link.path);
}

function matchDate(posted, month, day) {
  const year = Number(posted.slice(0, 4));
  const postMonth = Number(posted.slice(5, 7));
  // Notices near New Year can refer to the next season year. Keep recent past
  // matches in their original year so they cannot reappear as new fixtures.
  const delta = month - postMonth;
  const matchYear = year + (delta < -6 ? 1 : delta > 6 ? -1 : 0);
  const date = new Date(Date.UTC(matchYear, month - 1, day));
  if (date.getUTCMonth() + 1 === month && date.getUTCDate() === day) return dateKey(date);
}

function articleKind(title) {
  if (/試合情報\s*[①②12１２]?$/.test(title)) return "match";
  if (/光の森駅.*シャトルバス.*運行/.test(title)) return "shuttle";
  if (/パーク[＆&]バスライド.*熊本県庁シャトルバス/.test(title)) return "parking";
  if (/アクセスについて/.test(title)) return "access";
}

export function extractListing(html) {
  return links(html).flatMap(({ path, label }) => {
    const entry = label.match(/^(\d{4}\.\d{2}\.\d{2})\s*(?:試合情報\s*)?(.*)$/);
    if (!entry) return [];
    const [, posted, title] = entry;
    const kind = articleKind(title);
    const fixture = title.match(/(\d{1,2})\s*[\/月]\s*(\d{1,2})日?\s*(?:[（(][^）)]*[）)])?\s*([^】\]\n]*?)戦(?=[）)】\]\s]|$)/);
    if (!fixture || /アウェイ/.test(fixture[3])) return [];
    const opponent = fixture[3]
      .replace(/^.*ホームゲーム[・\s：:]*/, "")
      .replace(/^.*(?:節|対戦)[\s（(・：:]*/, "")
      .trim();
    const match = matchDate(posted, Number(fixture[1]), Number(fixture[2]));
    if (!match || !opponent) return [];
    return [{ path, title, posted, kind: kind ?? "unknown", match, opponent, home: title.includes("ホームゲーム") }];
  });
}

const clock = "((?:[01]?\\d|2[0-3]):[0-5]\\d)";
const range = "(?:から|[〜～~–-])";
const outbound = new RegExp(`往路[】\\s：:]*${clock}\\s*${range}\\s*${clock}\\s*(?:まで)?\\s*(?:[、・]\\s*)?約(\\d+)分間隔`);
const returnStart = new RegExp(`復路[】\\s：:]*(?:試合終了後[の、\\s]*)?${clock}\\s*から`);
const restriction = new RegExp(`通行禁止時間[^\\n]*?${clock}\\s*${range}\\s*${clock}`);
const deadline = new RegExp(`事前予約受付期間[^\\n]*?${range}\\s*(?:\\d{4}年)?(\\d{1,2})月(\\d{1,2})日\\s*(?:\\([^)]*\\))?\\s*${clock}`);

export function extractArticle(html) {
  const text = htmlText(html).normalize("NFKC");
  const kickoff = text.match(/(\d{1,2})月(\d{1,2})日\s*(?:\([^)]*\))?\s*([01]?\d|2[0-3])\s*(?:時\s*(?:([0-5]?\d)分)?|:([0-5]\d))\s*キックオフ/);
  // Related notices can fall off the first page. Only follow links in the
  // corresponding section, and check the destination's article title.
  const related = {};
  for (const section of html.split(/<h2\b[^>]*>/i).slice(1)) {
    const heading = htmlText(section.split(/<\/h2>/i)[0]);
    const kind = articleKind(heading);
    if (kind === "shuttle" || kind === "parking") {
      related[kind] ??= links(section)[0]?.path;
    }
  }
  const title = htmlText(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? "");
  return {
    kind: articleKind(title),
    atVenue: /(?:^|\n)(?:【会場】\s*|会場\s*[:：]\s*)?えがお健康スタジアム(?=\s|$)/.test(text),
    otherVenue: /(?:^|\n)(?:【会場】|会場\s*[:：])/.test(text),
    kickoff: kickoff && {
      day: [Number(kickoff[1]), Number(kickoff[2])],
      time: `${Number(kickoff[3])}:${(kickoff[4] ?? kickoff[5] ?? "0").padStart(2, "0")}`,
    },
    outbound: text.match(outbound),
    returnStart: text.match(returnStart),
    restriction: text.match(restriction),
    deadline: text.match(deadline),
    mentionsDeadline: /予約[^\n]*(?:受付期間|受付締切|締切)/.test(text),
    mentionsRestriction: /通行禁止時間/.test(text),
    related,
  };
}

function makeCandidate(info, previous, details, shuttle, parking) {
  const { match, opponent, path } = info;
  const date = new Date(match);
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const start = shuttle.outbound ?? details.outbound;
  const back = shuttle.returnStart ?? details.returnStart;
  if (!details.atVenue || !details.kickoff || details.kickoff.day[0] !== month ||
      details.kickoff.day[1] !== day || !start || !back) {
    throw new Error(`${match} ${opponent}：会場・キックオフ・光の森シャトルの必要情報を確認できません（${origin}${path}）`);
  }

  const weekday = date.getUTCDay();
  const monday = new Date(date.getTime() - ((weekday + 6) % 7) * dayMs);
  const slug = slugs.get(opponent);
  const title = `ロアッソ熊本 vs ${opponent}`;
  const previousNotes = previous?.notes ?? [];
  if (!parking.deadline && (parking.available || parking.mentionsDeadline || previousNotes.some(note => note.includes("事前予約制")))) {
    throw new Error(`${match}：駐車・シャトルの事前予約締切を確認できません`);
  }
  if (!details.restriction && (details.mentionsRestriction || previousNotes.some(note => note.includes("通行禁止")))) {
    throw new Error(`${match}：通行禁止時間を確認できません`);
  }
  const notes = [];
  if (parking.deadline) {
    const [, m, d, until] = parking.deadline;
    notes.push(`パーク＆バスライド・熊本県庁シャトルは無料・事前予約制（${Number(m)}月${Number(d)}日${time(until)}まで）`);
  }
  if (details.restriction) {
    const [, from, to] = details.restriction;
    notes.push(`当日は周辺が渋滞します。${time(from)}〜${time(to)}は通行禁止区間あり`);
  }

  return {
    destination: { lat: 32.83685, lon: 130.80014, name: venue },
    entryLabel: `ロアッソ熊本｜${month}月${day}日`,
    expiresOn: match,
    from: previous?.from ?? dateKey(monday),
    heading: title,
    icon: "⚽",
    id: previous?.id ?? `roasso-${slug ? slug + "-" : ""}${match.replaceAll("-", "")}`,
    kickoffAt: `${match}T${details.kickoff.time.padStart(5, "0")}:00+09:00`,
    accent: "#d6001c",
    kind: "notice",
    style: "matchday",
    lines: [
      { text: `${date.getUTCFullYear()}年${month}月${day}日（${"日月火水木金土"[weekday]}）${details.kickoff.time}キックオフ｜${venue}` },
      { strong: true, text: "JR光の森駅 北口から無料シャトル（予約不要）" },
      { text: `往路 ${time(start[1])}〜${time(start[2])}・約${Number(start[3])}分間隔、帰りは${time(back[1])}から` },
    ],
    notes,
    officialUrl: origin + path,
    showFromMin: 180,
    showToMin: 1620,
    simpleLead: "ロアッソ熊本の試合への行き方",
    source: "ロアッソ熊本公式サイト・JR九州の案内",
    title,
    to: match,
    weekdays: [0, 1, 2, 3, 4, 5, 6],
  };
}

export async function fetchHtml(url) {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: {
      "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

function nextMatches(articles, today) {
  return articles.filter(article => article.match >= today &&
    (article.kind === "match" || (article.home && ["access", "unknown"].includes(article.kind))))
    .sort((a, b) => a.match.localeCompare(b.match) || newestFirst(a, b));
}

function newestFirst(a, b) {
  return b.posted.localeCompare(a.posted) || Number(b.path.slice(6)) - Number(a.path.slice(6));
}

export async function checkRoasso(definitions, { getHtml = fetchHtml, now = Date.now(), readOpenBranch = async () => undefined } = {}) {
  const today = dateKey(new Date(new Date(now).getTime() + 9 * 3_600_000));
  const pages = new Map();
  async function get(path) {
    if (!pages.has(path)) {
      if (pages.size >= MAX_PAGES) throw new Error("公式サイトの取得上限（5件）に達しました");
      try {
        const html = await getHtml(origin + path);
        pages.set(path, html);
      } catch (error) {
        throw new Error(`${origin}${path}：${error.message}`);
      }
    }
    return pages.get(path);
  }

  try {
    let articles = await list("/news");
    let usedCategory = false;
    async function list(path) {
      const html = await get(path);
      if (!links(html).some(({ label }) => /^\d{4}\.\d{2}\.\d{2}/.test(label))) {
        throw new Error(`${origin}${path}：ニュース一覧を確認できません`);
      }
      return extractListing(html);
    }
    async function loadCategory() {
      const category = await list("/news?category_id=1");
      articles = [...new Map([...articles, ...category].map(article => [article.path, article])).values()];
      usedCategory = true;
    }

    const attempted = new Set();
    while (true) {
      const candidates = nextMatches(articles, today).filter(article => !attempted.has(article.match));
      if (!usedCategory && (!candidates.length || !candidates.some(article => article.kind === "match" && article.match === candidates[0].match))) {
        await loadCategory();
        continue;
      }
      const first = candidates[0];
      if (!first) return { result: nochange, definitions };
      const info = candidates.find(article => article.match === first.match &&
        article.opponent === first.opponent && article.kind === "match");
      if (!info) {
        if (candidates.some(article => article.match === first.match && article.kind === "unknown")) {
          throw new Error(`${first.match}：ホームゲームの記事見出しを認識できません（${origin}${first.path}）`);
        }
        attempted.add(first.match);
        continue;
      }

      const details = extractArticle(await get(info.path));
      if (!info.home && !details.atVenue && details.otherVenue) {
        attempted.add(info.match);
        continue;
      }

      const notice = kind => articles.filter(article => article.match === info.match &&
        article.opponent === info.opponent && article.kind === kind).sort(newestFirst)[0];
      if (!usedCategory && (!notice("parking") || (!notice("shuttle") && !details.related.shuttle))) {
        await loadCategory();
        // Consider any earlier fixture or newer summary surfaced by the category.
        continue;
      }

      async function companion(kind) {
        const listed = notice(kind);
        const path = listed?.path ?? details.related[kind];
        if (!path) return {};
        const article = extractArticle(await get(path));
        if (!listed && article.kind !== kind) {
          throw new Error(`${origin}${path}：関連する案内の見出しを認識できません`);
        }
        return { ...article, available: true };
      }
      const shuttle = await companion("shuttle");
      const parking = await companion("parking");
      const index = definitions.events.findIndex(event => event.to === info.match && event.id.startsWith("roasso-"));
      const previous = definitions.events[index];
      const event = makeCandidate(info, previous, details, shuttle, parking);
      const fields = ["heading", "title", "lines", "officialUrl", "to", "expiresOn", "entryLabel", "accent", "destination", "style"];
      const unchanged = previous && fields.every(field => isDeepStrictEqual(previous[field], event[field])) &&
        isDeepStrictEqual(previous.notes ?? [], event.notes);
      const events = [...definitions.events];
      events[index === -1 ? events.length : index] = event;
      const latest = unchanged ? definitions : { ...definitions, events };
      const openBranch = await readOpenBranch(info.match);
      if (openBranch ? isDeepStrictEqual(openBranch, latest) : unchanged) {
        attempted.add(info.match);
        continue;
      }
      return {
        result: { outcome: "update", match: info.match, opponent: info.opponent },
        definitions: latest,
      };
    }
  } catch (error) {
    return { result: { outcome: "unreadable", reason: error.message }, definitions };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = new URL("../public/events.json", import.meta.url);
  const args = process.argv.slice(2);
  const nowIndex = args.indexOf("--now");
  const now = nowIndex === -1 ? Date.now() : Date.parse(args[nowIndex + 1]);
  if (!Number.isFinite(now)) throw new Error("--now には ISO 日時を指定してください");
  const definitions = JSON.parse(await readFile(path, "utf8"));
  const checked = await checkRoasso(definitions, {
    now,
    async readOpenBranch(match) {
      const directory = process.env.BUSDOKO_ROASSO_OPEN_BRANCHES;
      if (!directory) return undefined;
      try {
        return JSON.parse(await readFile(join(directory, `${match}.json`), "utf8"));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      }
    },
  });
  if (checked.result.outcome === "update" && !args.includes("--dry-run")) {
    await writeFile(path, JSON.stringify(checked.definitions) + "\n");
  }
  console.log(JSON.stringify(checked.result));
}
